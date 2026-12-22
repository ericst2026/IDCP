# Ray images, two from this one file: the head and the worker. They hold the same software (stage "base") and differ
# only in the command they start with.
#
#   docker build -f docker/ray.Dockerfile --target idcp-ray-head   -t idcp-ray-head:dev   .
#   docker build -f docker/ray.Dockerfile --target idcp-ray-worker -t idcp-ray-worker:dev .
#
#   idcp-ray-head     scheduler, dashboard (port 8265) and Jobs API; run drivers live here; it does no work itself
#   idcp-ray-worker   joins the head at RAY_ADDRESS (default ray-head:6379) and does the work:
#                       docker run -d --shm-size=2g -e RAY_ADDRESS=<head>:6379 -e NUM_CPUS=8 idcp-ray-worker:<version>
#
# The runtime (idfp + flowsdk) is mounted at /app/runtime in development and copied in for a self-contained image.
# Operator packages are NOT baked in: workers download the exact version a run pinned from the control plane.
#
# The Python libraries are listed in runtime/requirements-ray.txt: edit that file and build again to change them.
#
# RAY_BASE is the image to start from. To build again without internet (only code or small changes), start from an
# image built earlier: --build-arg RAY_BASE=idcp-ray-worker:<version>; what is installed already is not downloaded.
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
ENV PYTHONPATH=/app/runtime \
    IDFP_PACKAGE_CACHE=/tmp/idfp/packages \
    IDFP_CACHE_DIR=/tmp/idfp/inputs
WORKDIR /app/runtime

# ---- the worker: joins a head and runs the steps.
#   RAY_ADDRESS   the head, host:port (default ray-head:6379)
#   NUM_CPUS      how many steps this worker runs at once (default 4)
#   NODE_IP       this worker's own address, when Ray cannot find it itself (Kubernetes sets it to the pod's address)
FROM base AS idcp-ray-worker
CMD ["/bin/bash", "-c", "exec ray start --address=${RAY_ADDRESS:-ray-head:6379} --num-cpus=${NUM_CPUS:-4} ${NODE_IP:+--node-ip-address=$NODE_IP} --block"]

# ---- the head: it only coordinates (NUM_CPUS=0); drivers run here as Ray jobs, the work runs on the workers.
#   6379 the port workers join on, 8265 the dashboard and Jobs API
FROM base AS idcp-ray-head
EXPOSE 6379 8265
CMD ["/bin/bash", "-c", "exec ray start --head --num-cpus=${NUM_CPUS:-0} --port=6379 --dashboard-host=0.0.0.0 --dashboard-port=8265 ${NODE_IP:+--node-ip-address=$NODE_IP} --block"]
