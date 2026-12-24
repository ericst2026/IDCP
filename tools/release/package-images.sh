#!/bin/bash
# Saves the images of a kit, one file per image, into a folder (a file that is there already stays, unless --images).
#
#   tools/release/package-images.sh onprem|devkit|gpu <folder> [--images]
#
#   onprem   IDCP's images (idcp-api, idcp-web, idcp-ray, idcp-search; their file holds the version tag and "dev"),
#            MongoDB, MinIO
#   devkit   the same IDCP files, idcp-web-dev, MongoDB, MinIO and the base images, so that every image can be built
#            again offline
#   gpu      idcp-ray-gpu-<version>.tar.gz: IDCP's GPU Ray image, only the base of the ocrfix GPU image (not shipped)
# Each file: <folder>/<name>-<tag>.tar.gz and <name>-<tag>.tar.gz.sha256. Only the linux/amd64 form is saved.
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/release-lib.sh"
need_root_folder
need_docker
KIND=${1:-}
DEST=${2:-}
[ "${3:-}" = --images ] && RESAVE=1
[ -n "$DEST" ] || fail "say where to: package-images.sh onprem|devkit|gpu <folder>"
case "$KIND" in
  onprem|devkit)
    say "The images of the $KIND kit, one file each, in $DEST"
    while read -r file images; do
      # an IDCP image's file holds both its tags, so that the same file serves both kits
      case "$file" in
        idcp-web-dev-*) save_image "$DEST" "$file" idcp-web-dev:dev ;;
        idcp-*) n=${images%%:*}
          # (the version tag, when only "dev" is there yet: the same image)
          docker image inspect "$n:$VERSION" >/dev/null 2>&1 || { docker image inspect "$n:dev" >/dev/null 2>&1 && docker tag "$n:dev" "$n:$VERSION"; }
          save_image "$DEST" "$file" "$n:$VERSION" "$n:dev" ;;
        *) save_image "$DEST" "$file" $images ;;
      esac
    done < <("${KIND}_lines") ;;
  gpu)
    say "The GPU Ray image in $DEST"
    save_image "$DEST" "$GPU_IMAGE-$VERSION.tar.gz" "$GPU_IMAGE:$VERSION" "$GPU_IMAGE:dev" ;;
  *) fail "say which kit: package-images.sh onprem|devkit|gpu <folder>" ;;
esac
