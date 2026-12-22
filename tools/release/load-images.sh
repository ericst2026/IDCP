#!/bin/bash
# Loads the images of a kit on a machine without internet access.
#
#   scripts/load-images.sh                         into Docker on this machine
#   scripts/load-images.sh --containerd            into k3s's containerd on this machine (run it on every node)
#   scripts/load-images.sh <registry>[/<path>]     into Docker, then pushed to your registry
#                                                  (for example registry.example.internal/idcp; log in first)
#   ... [file]                                     the image file, if it is not in ../images
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/release-lib.sh"
TARGET=${1:-}
FILE=${2:-}
if [ -z "$FILE" ]; then
  FILE=$( { ls "$HERE"/../images/idcp-*images-*.tar.gz 2>/dev/null || true; } | tail -1 )
fi
[ -f "$FILE" ] || fail "no image file found: give it as the last argument (looked for $HERE/../images/idcp-*images-*.tar.gz)"
LIST=${FILE%.tar.gz}.txt

if [ -f "$FILE.sha256" ]; then
  say "Check the file"
  ( cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256" --quiet ) || fail "$FILE is damaged: copy it again"
  ok "the checksum is right"
fi

if [ "$TARGET" = "--containerd" ]; then
  say "Import into k3s's containerd (5 to 15 minutes)"
  export PATH=$PATH:/usr/local/bin
  command -v k3s >/dev/null 2>&1 || fail "k3s is not installed on this machine. With another Kubernetes use: ctr -n k8s.io images import <file>, or push the images to your registry"
  gunzip -c "$FILE" | k3s ctr images import -
  k3s ctr images ls -q | grep -E 'idcp-|mongo|minio' | sort
  exit 0
fi

say "Load into Docker (5 to 15 minutes)"
docker info >/dev/null 2>&1 || fail "Docker is not running"
docker load < "$FILE"          # (read through bash, so that it also works in Git Bash on Windows)
if [ -n "$TARGET" ]; then
  say "Push to $TARGET"
  [ -f "$LIST" ] || fail "the list of the images ($LIST) is missing"
  while read -r image; do
    [ -z "$image" ] && continue
    remote=$TARGET/${image##*/}          # the last part of the name: bitnamilegacy/minio:<tag> becomes <registry>/minio:<tag>
    docker tag "$image" "$remote"
    docker push "$remote"
  done < "$LIST"
  ok "pushed. Set these names in k8s/kustomization.yaml (newName) or in your compose file"
fi
say "Done"
[ -f "$LIST" ] && cat "$LIST" | sed 's/^/  /'
