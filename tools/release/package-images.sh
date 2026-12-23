#!/bin/bash
# Saves the images of a kit into one compressed file, with its checksum and the list of the images in it.
#
#   tools/release/package-images.sh onprem|devkit <folder>
#
#   onprem   <folder>/idcp-images-<version>.tar.gz          IDCP's images with the version as tag, MongoDB, MinIO
#   devkit   <folder>/idcp-devkit-images-<version>.tar.gz   the development images (tag dev), MongoDB, MinIO, and the
#                                                           base images, so that every image can be built again offline
#   gpu      <folder>/idcp-ray-gpu-images-<version>.tar.gz  the GPU Ray images (idcp-ray-head-gpu, idcp-ray-worker-gpu)
#                                                           with the version as tag: one file, they share most layers
# Next to it: <name>.tar.gz.sha256 and <name>.txt (the images, one per line).
# Only the linux/amd64 form of each image is saved. An image that is not on this machine yet is pulled (internet).
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/release-lib.sh"
need_root_folder
need_docker
KIND=${1:-}
DEST=${2:-}
case "$KIND" in
  onprem) NAME=idcp-images-$VERSION;        IMAGES=$(onprem_images) ;;
  devkit) NAME=idcp-devkit-images-$VERSION; IMAGES=$(devkit_images) ;;
  gpu)    NAME=idcp-ray-gpu-images-$VERSION; IMAGES="idcp-ray-head-gpu:$VERSION idcp-ray-worker-gpu:$VERSION" ;;
  *) fail "say which kit: package-images.sh onprem|devkit|gpu <folder>" ;;
esac
[ -n "$DEST" ] || fail "say where to: package-images.sh $KIND <folder>"
mkdir -p "$DEST"

say "Check the images"
for image in $IMAGES; do
  if docker image inspect "$image" >/dev/null 2>&1; then continue; fi
  case "$image" in
    idcp-*) fail "the image $image is not on this machine: build it first (tools/release/build-images.sh)" ;;
    *) echo "  pulling $image"; docker pull --platform linux/amd64 "$image" ;;
  esac
done
ok "$(echo "$IMAGES" | wc -w) images"

say "Save and compress (several minutes)"
# docker save --platform exists since Docker 28; an older Docker saves what it has
PLATFORM=()
if docker save --help 2>/dev/null | grep -q -- '--platform'; then PLATFORM=(--platform linux/amd64); fi
docker save "${PLATFORM[@]}" $IMAGES | gzip > "$DEST/$NAME.tar.gz.part"
mv "$DEST/$NAME.tar.gz.part" "$DEST/$NAME.tar.gz"
printf '%s\n' $IMAGES > "$DEST/$NAME.txt"
( cd "$DEST" && sha256 "$NAME.tar.gz" > "$NAME.tar.gz.sha256" )
ok "$DEST/$NAME.tar.gz ($(size_of "$DEST/$NAME.tar.gz"))"
