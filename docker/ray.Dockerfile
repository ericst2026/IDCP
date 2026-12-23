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
# GPU images: the same, plus PyTorch for CUDA 12.8 and model libraries (runtime/requirements-ray-gpu.txt). They run
# on machines with and without GPUs, so one cluster can mix both:
#
#   docker build -f docker/ray.Dockerfile --target idcp-ray-head-gpu   -t idcp-ray-head-gpu:dev   .
#   docker build -f docker/ray.Dockerfile --target idcp-ray-worker-gpu -t idcp-ray-worker-gpu:dev .
#   docker run -d --gpus all --shm-size=16g -e RAY_ADDRESS=<head>:6379 -e NUM_CPUS=24 idcp-ray-worker-gpu:<version>
#
# NUM_GPUS (both kinds): how many GPUs the node offers to Ray. On a worker, empty means: Ray counts the GPUs the
# container sees (docker run --gpus all). On the head, empty means 0: it only coordinates.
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

# The start commands of the two roles (the same in the CPU and the GPU images).
#   worker: RAY_ADDRESS   the head, host:port (default ray-head:6379)
#           NUM_CPUS      how many steps this worker runs at once (default 4)
#           NUM_GPUS      GPUs offered to Ray (default: the GPUs the container sees)
#           NODE_IP       this worker's own address, when Ray cannot find it itself (Kubernetes sets it to the pod's)
#   head:   it only coordinates (NUM_CPUS=0, NUM_GPUS=0); drivers run here as Ray jobs, the work runs on the workers.
#           Set NUM_CPUS / NUM_GPUS to let it work too. 6379: the port workers join on, 8265: dashboard and Jobs API

# ---- the worker: joins a head and runs the steps.
FROM base AS idcp-ray-worker
CMD ["/bin/bash", "-c", "exec ray start --address=${RAY_ADDRESS:-ray-head:6379} --num-cpus=${NUM_CPUS:-4} ${NUM_GPUS:+--num-gpus=$NUM_GPUS} ${NODE_IP:+--node-ip-address=$NODE_IP} --block"]

# ---- the head
FROM base AS idcp-ray-head
EXPOSE 6379 8265
CMD ["/bin/bash", "-c", "exec ray start --head --num-cpus=${NUM_CPUS:-0} --num-gpus=${NUM_GPUS:-0} --port=6379 --dashboard-host=0.0.0.0 --dashboard-port=8265 ${NODE_IP:+--node-ip-address=$NODE_IP} --block"]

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

FROM gpu AS idcp-ray-worker-gpu
CMD ["/bin/bash", "-c", "exec ray start --address=${RAY_ADDRESS:-ray-head:6379} --num-cpus=${NUM_CPUS:-4} ${NUM_GPUS:+--num-gpus=$NUM_GPUS} ${NODE_IP:+--node-ip-address=$NODE_IP} --block"]

FROM gpu AS idcp-ray-head-gpu
EXPOSE 6379 8265
CMD ["/bin/bash", "-c", "exec ray start --head --num-cpus=${NUM_CPUS:-0} --num-gpus=${NUM_GPUS:-0} --port=6379 --dashboard-host=0.0.0.0 --dashboard-port=8265 ${NODE_IP:+--node-ip-address=$NODE_IP} --block"]
