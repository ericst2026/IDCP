#!/bin/bash
# Loads a kit's images on a machine without internet access. The images are files of their own, one per image
# (<name>-<tag>.tar.gz with a .sha256): the kit's IMAGES.txt names them, and they are looked for in images/ next to
# the kit folder and in images/ inside it.
#
#   scripts/load-images.sh                         every image of the kit, into Docker on this machine
#   scripts/load-images.sh --containerd            into k3s's containerd on this machine (run it on every node)
#   scripts/load-images.sh <registry>[/<path>]     into Docker, then pushed to your registry
#                                                  (for example registry.example.internal/idcp; log in first)
#   ... <file>...                                  only these image files (e.g. idcp-ray-gpu-ocrfix-1.3.1.tar.gz on a GPU node)
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/release-lib.sh"
TARGET=${1:-}
[ $# -gt 0 ] && shift
KIT=$(cd "$HERE/.." && pwd)
DIRS=("$KIT/images" "$(dirname "$KIT")/images")
# the files to load: "<path> <image>..." per line
LINES=()
if [ $# -gt 0 ]; then
  for f in "$@"; do [ -f "$f" ] || fail "no file $f"; LINES+=("$f"); done
else
  [ -f "$KIT/IMAGES.txt" ] || fail "no IMAGES.txt in $KIT: give the image files as arguments"
  while read -r file images; do
    path=
    for d in "${DIRS[@]}"; do [ -f "$d/$file" ] && { path=$d/$file; break; }; done
    [ -n "$path" ] || fail "the image file $file is missing: copy it (with its .sha256 file) into ${DIRS[1]}"
    LINES+=("$path $images")
  done < <(grep -vE '^[[:space:]]*(#|$)' "$KIT/IMAGES.txt" | tr -d '\r')
fi

for line in "${LINES[@]}"; do
  f=${line%% *}
  say "$(basename "$f")"
  if [ -f "$f.sha256" ]; then
    ( cd "$(dirname "$f")" && sha256sum -c "$(basename "$f").sha256" --quiet ) || fail "$f is damaged: copy it again"
    ok "the checksum is right"
  fi
  if [ "$TARGET" = "--containerd" ]; then
    export PATH=$PATH:/usr/local/bin
    command -v k3s >/dev/null 2>&1 || fail "k3s is not installed on this machine. With another Kubernetes use: ctr -n k8s.io images import <file>, or push the images to your registry"
    gunzip -c "$f" | k3s ctr images import -
  else
    docker info >/dev/null 2>&1 || fail "Docker is not running"
    loaded=$(docker load < "$f")          # (read through bash, so that it also works in Git Bash on Windows)
    echo "$loaded" | sed 's/^/  /'
    if [ -n "$TARGET" ]; then
      for image in $(echo "$loaded" | sed -n 's/^Loaded image: //p'); do
        remote=$TARGET/${image##*/}          # the last part of the name: bitnamilegacy/minio:<tag> becomes <registry>/minio:<tag>
        docker tag "$image" "$remote"
        docker push "$remote"
      done
    fi
  fi
done
say "Done"
[ -n "$TARGET" ] && [ "$TARGET" != --containerd ] && echo "  pushed. Set these names in k8s/kustomization.yaml (newName) or in your compose file"
exit 0
