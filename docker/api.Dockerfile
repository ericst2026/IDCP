# Control plane: Node.js (Express + Mongoose) + scheduler. Includes Python for the runtime's helper: it reads step-logic
# class declarations (ast only; designer code never runs here) and tests/browses/previews data sources.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip \
 && rm -rf /var/lib/apt/lists/* \
 && pip3 install --no-cache-dir --break-system-packages "fsspec>=2024.6" "pyyaml>=6"

# data source drivers: Test, Browse and Preview run here
# (on a slow connection pip waits up to two minutes for data and tries more often; these two are used only while building)
ARG PIP_DEFAULT_TIMEOUT=120
ARG PIP_RETRIES=10
# the company pip server to build from (empty: pypi.org)
ARG PIP_INDEX_URL=
ARG PIP_TRUSTED_HOST=
ARG EXTRA_CONNECTORS=1
COPY runtime/requirements-connectors.txt runtime/requirements-connectors-extra.txt /tmp/req/
# pip's downloads are kept in a build cache, not in the image: a build that stopped on a slow connection goes on where it was
RUN --mount=type=cache,target=/root/.cache/pip \
    pip3 install --break-system-packages -r /tmp/req/requirements-connectors.txt \
 && if [ "$EXTRA_CONNECTORS" = "1" ]; then       for pkg in $(grep -vE '^[[:space:]]*(#|$)' /tmp/req/requirements-connectors-extra.txt); do         pip3 install --break-system-packages "$pkg" || echo "WARNING: $pkg not installed (version conflict)"; done; fi

WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY runtime /app/runtime
COPY examples /app/examples
ENV PORT=8000 \
    IDFP_PYTHON=python3 \
    IDFP_RUNTIME_DIR=/app/runtime \
    IDFP_EXAMPLES_DIR=/app/examples
EXPOSE 8000
CMD ["node", "src/index.js"]
