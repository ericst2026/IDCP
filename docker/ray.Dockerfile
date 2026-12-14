# Ray head and worker image. The runtime (idfp + flowsdk) is mounted at /app/runtime in development
# and copied in for a self-contained image. Operator packages are NOT baked in: workers download the exact
# version a run pinned from the control plane.
FROM rayproject/ray:2.49.2-py312

RUN pip install --no-cache-dir \
      "fsspec>=2024.6" "s3fs>=2024.6" "httpx>=0.27" "pyyaml>=6" "pymongo>=4.8" \
      # common libraries preinstalled so example operators need no per-package environment
      "pypdf>=4"

# data source drivers, keeping the versions Ray itself depends on
ARG EXTRA_CONNECTORS=1
COPY runtime/requirements-connectors.txt runtime/requirements-connectors-extra.txt /tmp/req/
RUN pip freeze | grep -iE '^(grpcio|protobuf|pyarrow|numpy|pydantic|pydantic-core)==' > /tmp/ray-pins.txt \
 && pip install --no-cache-dir -c /tmp/ray-pins.txt -r /tmp/req/requirements-connectors.txt \
 && if [ "$EXTRA_CONNECTORS" = "1" ]; then       for pkg in $(grep -vE '^[[:space:]]*(#|$)' /tmp/req/requirements-connectors-extra.txt); do         pip install --no-cache-dir -c /tmp/ray-pins.txt "$pkg" || echo "WARNING: $pkg not installed (version conflict)"; done; fi

# libraries the text operators ported from NeMo Curator need (curator_text_*): regex, ftfy; fastText; code filters (comment_parser needs libmagic);
# bump them here and rebuild to update (publish new operator versions at the same time: see their description)
RUN sudo apt-get update && sudo apt-get install -y --no-install-recommends libmagic1 && sudo rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir -c /tmp/ray-pins.txt "regex>=2024.4" "ftfy>=6.2" "fasttext-wheel" "beautifulsoup4" "comment_parser" "python-magic" "sentencepiece"

# content search (idfp/content.py): the language of each row or passage is detected offline; py3langid ships its model
# inside the package, so nothing is downloaded later (build this image before an offline install). pypdf (above) reads
# the text of PDFs. 0.2.2: later versions need numpy 2, and Ray's numpy is pinned (ray-pins.txt).
RUN pip install --no-cache-dir -c /tmp/ray-pins.txt "py3langid==0.2.2" \
 && python -c "import py3langid; assert py3langid.classify('the invoices of these orders were paid')[0] == 'en'"

COPY --chown=ray:users runtime /app/runtime
ENV PYTHONPATH=/app/runtime \
    IDFP_PACKAGE_CACHE=/tmp/idfp/packages \
    IDFP_CACHE_DIR=/tmp/idfp/inputs
WORKDIR /app/runtime
