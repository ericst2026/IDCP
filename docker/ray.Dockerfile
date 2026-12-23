# The Ray image: ONE image for the head and the workers. Its start script (docker/ray-start.sh) picks the role:
# RAY_ROLE=head or worker; without it, a container with RAY_ADDRESS set is a worker, one without it the head.
#
#   docker build -f docker/ray.Dockerfile --target idcp-ray -t idcp-ray:dev .
#
#   head     scheduler, dashboard (port 8265) and Jobs API; run drivers live here; it does no work itself:
#              docker run -d --network host --shm-size=2g idcp-ray:<version>
#   worker   joins the head at RAY_ADDRESS and does the work:
#              docker run -d --network host --shm-size=2g -e RAY_ADDRESS=<head>:6379 -e NUM_CPUS=8 idcp-ray:<version>
#
# GPU image: the same, plus PyTorch for CUDA 12.8 and model libraries (runtime/requirements-ray-gpu.txt). It runs on
# machines with and without GPUs, so one cluster can mix both:
#
#   docker build -f docker/ray.Dockerfile --target idcp-ray-gpu -t idcp-ray-gpu:dev .
#   docker run -d --gpus all --shm-size=16g -e RAY_ADDRESS=<head>:6379 -e NUM_CPUS=24 idcp-ray-gpu:<version>
#
# NUM_GPUS: how many GPUs the node offers to Ray. On a worker, empty means: Ray counts the GPUs the container sees
# (docker run --gpus all). On the head, empty means 0: it only coordinates.
#
# The runtime (idfp + flowsdk) is mounted at /app/runtime in development and copied in for a self-contained image.
# Operator packages are NOT baked in: workers download the exact version a run pinned from the control plane.
#
# The Python libraries are listed in runtime/requirements-ray.txt: edit that file and build again to change them.
#
# RAY_BASE is the image to start from. To build again without internet (only code or small changes), start from an
# image built earlier: --build-arg RAY_BASE=idcp-ray:<version> (idcp-ray-gpu:<version> for the GPU image); what is
# installed already is not downloaded.
ARG RAY_BASE=rayproject/ray:2.49.2-py312
FROM ${RAY_BASE} AS base

# comment_parser needs libmagic
RUN dpkg -s libmagic1 >/dev/null 2>&1 \
 || (sudo apt-get update && sudo apt-get install -y --no-install-recommends libmagic1 && sudo rm -rf /var/lib/apt/lists/*)

# on a slow connection pip waits up to two minutes for data and tries more often; these two are used only while building
ARG PIP_DEFAULT_TIMEOUT=120
ARG PIP_RETRIES=10
# the company pip server to build from (empty: pypi.org); build only: at run time the containers' PIP_INDEX_URL is used
ARG PIP_INDEX_URL=
ARG PIP_TRUSTED_HOST=
# the libraries (requirements-ray.txt) and the data source drivers, keeping the versions Ray itself depends on.
# pip's downloads are kept in a build cache, not in the image: a build that stopped on a slow connection goes on where it was
ARG EXTRA_CONNECTORS=1
COPY runtime/requirements-ray.txt runtime/requirements-connectors.txt runtime/requirements-connectors-extra.txt /tmp/req/
RUN --mount=type=cache,target=/home/ray/.cache/pip,uid=1000,gid=100 \
    pip freeze | grep -iE '^(grpcio|protobuf|pyarrow|numpy|pydantic|pydantic[-_]core)==' > /tmp/ray-pins.txt \
 && pip install -c /tmp/ray-pins.txt -r /tmp/req/requirements-ray.txt -r /tmp/req/requirements-connectors.txt \
 && if [ "$EXTRA_CONNECTORS" = "1" ]; then \
      for pkg in $(grep -vE '^[[:space:]]*(#|$)' /tmp/req/requirements-connectors-extra.txt); do \
        pip install -c /tmp/ray-pins.txt "$pkg" || echo "WARNING: $pkg not installed (version conflict)"; done; fi

# content search (idfp/content.py): pypdf reads the text of PDFs; nothing else is needed on the workers.

# (when RAY_BASE is an earlier IDCP image, its old code is taken out first: a deleted file must not stay)
RUN sudo rm -rf /app/runtime
COPY --chown=ray:users runtime /app/runtime
# TZ: times in UTC (the Ray base image sets a region's time zone)
ENV PYTHONPATH=/app/runtime \
    IDFP_PACKAGE_CACHE=/tmp/idfp/packages \
    IDFP_CACHE_DIR=/tmp/idfp/inputs \
    TZ=UTC
WORKDIR /app/runtime

# the start script: head or worker (see its top, and the top of this file)
COPY --chmod=755 docker/ray-start.sh /usr/local/bin/idcp-ray-start
EXPOSE 6379 8265
CMD ["/usr/local/bin/idcp-ray-start"]

# ---- the image without GPU libraries
FROM base AS idcp-ray

# ---- GPU: PyTorch (CUDA 12.8) and model libraries on top of the base (runtime/requirements-ray-gpu.txt).
# PyTorch comes from TORCH_INDEX_URL (PyTorch's index; with a company pip server, its mirror of it), the rest from
# PIP_INDEX_URL. Ray's pinned versions (numpy, pyarrow, ...) are kept, as in the base.
FROM base AS gpu
ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cu128
# a C compiler: Triton builds a small launcher with it the first time a GPU kernel runs (torch.compile, vLLM)
RUN command -v gcc >/dev/null \
 || (sudo apt-get update && sudo apt-get install -y --no-install-recommends gcc libc6-dev && sudo rm -rf /var/lib/apt/lists/*)
COPY runtime/requirements-ray-gpu.txt /tmp/req/
RUN --mount=type=cache,target=/home/ray/.cache/pip,uid=1000,gid=100 \
    pip install -c /tmp/ray-pins.txt --index-url "$TORCH_INDEX_URL" "$(grep -E '^torch[^a-z_-]' /tmp/req/requirements-ray-gpu.txt | sed 's/[[:space:]]*#.*//')" \
      $(grep -E '^mslk[^a-z_-]' /tmp/req/requirements-ray-gpu.txt | sed 's/[[:space:]]*#.*//') \
 && grep -vE '^[[:space:]]*(#|$)|^(torch|mslk)[^a-z_-]' /tmp/req/requirements-ray-gpu.txt | sed 's/[[:space:]]*#.*//' > /tmp/gpu-rest.txt \
 && pip install -c /tmp/ray-pins.txt -r /tmp/gpu-rest.txt \
 && python -c "import torch, sentence_transformers, xformers.ops; print('torch', torch.__version__, 'cuda', torch.version.cuda)"

FROM gpu AS idcp-ray-gpu
