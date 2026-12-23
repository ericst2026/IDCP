#!/bin/bash
# Builds IDCP's images from the source.
#
#   tools/release/build-images.sh                    from the base images; needs internet access (libraries are downloaded)
#   tools/release/build-images.sh --from-previous    on top of the IDCP images that are on this machine; no internet needed
#   tools/release/build-images.sh --gpu              only the GPU Ray images, on top of idcp-ray-worker:dev (PyTorch for
#                                                    CUDA 12.8 is downloaded: about 4 GB, internet needed)
#
# Every image gets two tags: "dev" (what docker-compose.yml uses by default) and the version in the file VERSION
# (what a release kit uses), for example idcp-api:dev and idcp-api:1.0.0.
#
#   idcp-api          docker/api.Dockerfile       the control plane
#   idcp-web          docker/web.Dockerfile       the web app behind nginx (production)
#   idcp-web-dev      docker/web.Dockerfile       the web app's dev server (development only; tag dev)
#   idcp-ray-head     docker/ray.Dockerfile       Ray head
#   idcp-ray-worker   docker/ray.Dockerfile       Ray worker
#   idcp-search       docker/search.Dockerfile    the search node (Elasticsearch with the ICU plugin)
#   idcp-ray-head-gpu, idcp-ray-worker-gpu   docker/ray.Dockerfile   the Ray images + PyTorch (CUDA 12.8): for GPU
#                     clusters, also fine on machines without GPU (only with --gpu)
#
# --from-previous puts the code of this folder into the images you already have (idcp-<part>:dev):
#   idcp-api, idcp-web     the code is copied in (docker/offline-update.Dockerfile); the web app's pages are built
#                          first, in the idcp-web-dev image
#   idcp-ray-*             built on top of idcp-ray-worker:dev: a library of runtime/requirements-ray.txt that is
#                          installed already is not downloaded again (a NEW library still needs internet access)
#   idcp-web-dev, idcp-search   stay as they are
# Use it without internet access, or on a slow connection, when the code changed but the libraries did not.
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/release-lib.sh"
need_root_folder
need_docker
PREVIOUS=0
case "${1:-}" in
  --from-previous) PREVIOUS=1 ;;
  --gpu) GPU=1 ;;
  "") ;;
  *) fail "unknown option $1 (see the top of $0)" ;;
esac
cd "$ROOT"

build() {   # build <image name> <tags: "dev <version>" or "dev"> <docker build arguments...>
  local name=$1 tags=$2 t args=(); shift 2
  for t in $tags; do args+=(-t "$name:$t"); done
  say "$name"
  # PIP_INDEX_URL / PIP_TRUSTED_HOST, when set in this shell, make pip download from the company pip server
  docker build "${args[@]}" --build-arg PIP_INDEX_URL --build-arg PIP_TRUSTED_HOST "$@"
}

if [ "${GPU:-0}" = 1 ]; then
  docker image inspect idcp-ray-worker:dev >/dev/null 2>&1 || fail "--gpu builds on idcp-ray-worker:dev: build the images first"
  build idcp-ray-worker-gpu "dev $VERSION" -f docker/ray.Dockerfile --build-arg RAY_BASE=idcp-ray-worker:dev --target idcp-ray-worker-gpu .
  build idcp-ray-head-gpu   "dev $VERSION" -f docker/ray.Dockerfile --build-arg RAY_BASE=idcp-ray-worker:dev --target idcp-ray-head-gpu .
  ok "idcp-ray-head-gpu and idcp-ray-worker-gpu (tags dev and $VERSION)"
  exit 0
fi

if [ $PREVIOUS = 0 ]; then
  build idcp-api        "dev $VERSION" -f docker/api.Dockerfile .
  build idcp-web        "dev $VERSION" -f docker/web.Dockerfile --target web .
  build idcp-web-dev    "dev"          -f docker/web.Dockerfile --target dev .
  build idcp-ray-worker "dev $VERSION" -f docker/ray.Dockerfile --target idcp-ray-worker .
  build idcp-ray-head   "dev $VERSION" -f docker/ray.Dockerfile --target idcp-ray-head .
  build idcp-search     "dev $VERSION" -f docker/search.Dockerfile docker
else
  for i in idcp-api idcp-web idcp-web-dev idcp-ray-worker idcp-search; do
    docker image inspect "$i:dev" >/dev/null 2>&1 || fail "--from-previous needs the image $i:dev on this machine (load the development kit's images, or build once with internet access)"
  done
  build idcp-api "dev $VERSION" -f docker/offline-update.Dockerfile --build-arg TAG=dev --target api .

  say "idcp-web: build the pages (in the idcp-web-dev image)"
  # the folder as Docker on Windows wants it (D:/...), also from Git Bash
  FRONT=$(cd frontend && (pwd -W 2>/dev/null || pwd))
  mkdir -p frontend/dist
  docker run --rm --network none -v "$FRONT/src:/app/frontend/src" -v "$FRONT/index.html:/app/frontend/index.html" \
    -v "$FRONT/vite.config.js:/app/frontend/vite.config.js" -v "$FRONT/dist:/app/frontend/dist" idcp-web-dev:dev npm run build
  build idcp-web "dev $VERSION" -f docker/offline-update.Dockerfile --build-arg TAG=dev --target web .

  # the worker image is copied under another name first: the build then gives its name to the new image
  docker tag idcp-ray-worker:dev idcp-ray-previous:dev
  build idcp-ray-worker "dev $VERSION" -f docker/ray.Dockerfile --target idcp-ray-worker --build-arg RAY_BASE=idcp-ray-previous:dev .
  build idcp-ray-head   "dev $VERSION" -f docker/ray.Dockerfile --target idcp-ray-head   --build-arg RAY_BASE=idcp-ray-previous:dev .
  # (the copy cannot be taken away while containers still run from the image it names: that is fine)
  docker rmi idcp-ray-previous:dev >/dev/null 2>&1 \
    || note "the old image stays as idcp-ray-previous:dev while containers run from it. After starting them again: docker rmi idcp-ray-previous:dev"
  say "idcp-search"
  docker tag idcp-search:dev "idcp-search:$VERSION"
  ok "as it is"
fi

say "Done"
docker image ls --format '{{.Repository}}:{{.Tag}}  {{.Size}}' | { grep -E "^idcp-[a-z-]+:(dev|$VERSION) " || true; } | sort | sed 's/^/  /'
