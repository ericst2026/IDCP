#!/bin/bash
# Makes the release kit: everything needed to install and run IDCP on machines without internet access, as ONE file.
#
#   tools/release/make-release.sh [--build] [--images] [--cache <folder>] [--out <folder>]
#
#   -> <out>/idcp-onprem-<version>.tar  and  idcp-onprem-<version>.tar.sha256     (version: the file VERSION)
#   -> <out>/images/<image>-<tag>.tar.gz and .sha256: the images, one file each, NOT in the kit (its IMAGES.txt names
#      the files it needs). GPU machines use the GPU Ray image of the ocrfix project instead (idcp-ray-gpu-ocrfix-<v>.tar.gz,
#      made there and put in the same folder): it is not made here.
#   -> <out>/models/<name>/: the models of the download folder, NOT in the kit: upload them to IDCP storage
#
#   --build           build IDCP's images first (tools/release/build-images.sh; needs internet access).
#                     Without it the images that are on this machine are used: idcp-<part>:dev gets the version as tag.
#   --images          save the images again even if <out>/images already has their files
#   --cache <folder>  the download folder, filled by tools\offline\pack.ps1 (default: ../idcp-offline next to the
#                     repository): installers, RPM packages, programs, npm and Python packages.
#                     What is not there is left out of the kit and listed in its README.md.
#   --out <folder>    where the kit goes (default: ../idcp-release next to the repository)
#
# What the kit holds: tools/release/README-onprem.md (it becomes the kit's README.md).
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/release-lib.sh"
need_root_folder
[ -d "$ROOT/.git" ] || fail "make the kits from the repository (the development kit has it: git clone source/idcp.git.bundle)"
BUILD=0; RESAVE=0
CACHE=$(dirname "$ROOT")/idcp-offline
OUT=$(dirname "$ROOT")/idcp-release
while [ $# -gt 0 ]; do
  case "$1" in
    --build) BUILD=1 ;;
    --images) RESAVE=1 ;;
    --cache) CACHE=$2; shift ;;
    --out) OUT=$2; shift ;;
    *) fail "unknown option $1 (see the top of $0)" ;;
  esac
  shift
done
[ -d "$CACHE" ] || fail "the download folder $CACHE does not exist: run tools\\offline\\pack.ps1 first, or give it with --cache"
mkdir -p "$OUT" && OUT=$(cd "$OUT" && pwd)
NAME=idcp-onprem-$VERSION
KIT=$OUT/$NAME
need_docker

say "1/6 The images of IDCP $VERSION"
if [ $BUILD = 1 ]; then bash "$HERE/build-images.sh"
else
  for i in $IDCP_IMAGES; do
    docker image inspect "$i:dev" >/dev/null 2>&1 || fail "the image $i:dev is not on this machine: run with --build"
    docker tag "$i:dev" "$i:$VERSION"
  done
  ok "the images on this machine are used (idcp-<part>:dev is now also idcp-<part>:$VERSION)"
fi
IMAGE_ARGS=(); [ $RESAVE = 1 ] && IMAGE_ARGS=(--images)
bash "$HERE/package-images.sh" onprem "$OUT/images" "${IMAGE_ARGS[@]}"
# GPU machines: the GPU Ray image of the ocrfix project (idcp-ray-gpu-ocrfix-<v>.tar.gz), made there on top of
# build-images.sh --gpu; it is not saved here
ls "$OUT/images"/idcp-ray-gpu-ocrfix-*.tar.gz >/dev/null 2>&1 \
  || note "no GPU Ray image in $OUT/images (idcp-ray-gpu-ocrfix-<v>.tar.gz, from the ocrfix project): only for GPU machines"

say "2/6 The kit folder $KIT"
rm -rf "$KIT"
mkdir -p "$KIT"
printf '%s\n' "$VERSION" > "$KIT/VERSION"
write_image_list onprem "$KIT/IMAGES.txt"
ok "IMAGES.txt: $(grep -vc '^#' "$KIT/IMAGES.txt") image files (in $OUT/images, not in the kit)"

say "3/6 The project, the deployment files, the scripts, the guides"
copy_source "$KIT/app"
# the Kubernetes files name this version's images
sed -i "s/newTag: dev$/newTag: $VERSION/" "$KIT/app/deploy/k8s/kustomization.yaml" "$KIT/app/deploy/k8s-kuberay/kustomization.yaml"
mkdir -p "$KIT/compose" "$KIT/k8s" "$KIT/systemd" "$KIT/scripts" "$KIT/docs"
cp "$ROOT/docker-compose.yml" "$ROOT/docker-compose.prod.yml" "$KIT/compose/"
sed "s/@VERSION@/$VERSION/g" "$HERE/env.example" > "$KIT/compose/env.example"
cp -r "$KIT/app/deploy/k8s/." "$KIT/k8s/"
mkdir -p "$KIT/k8s-kuberay" && cp -r "$KIT/app/deploy/k8s-kuberay/." "$KIT/k8s-kuberay/"
cp -r "$ROOT/deploy/systemd/." "$KIT/systemd/"
cp "$ROOT"/tools/install/* "$KIT/scripts/"
cp "$HERE"/*.sh "$HERE"/*.ps1 "$KIT/scripts/"
cp "$ROOT/tools/native/start-windows.ps1" "$KIT/scripts/"
cp "$ROOT/install-guide.md" "$KIT/docs/" && cp -r "$ROOT/install" "$KIT/docs/install"
ok "app/ ($(find "$KIT/app" -type f | wc -l) files), compose/, k8s/, systemd/, scripts/, docs/"

say "4/6 Installers, programs and packages from $CACHE"
take_docker_installers
take_native_programs
take "Node.js for Windows"                   installers/windows 'windows/node-v*-x64.msi'
take "Python 3.12 for Windows"               installers/windows 'windows/python-3.12.*-amd64.exe'
take "Node.js for Linux"                     installers/linux 'linux/node-v*-linux-x64.tar.xz'
take "Python 3.12 for Linux (one folder)"    installers/linux 'linux/cpython-3.12.*-install_only.tar.gz'
take "k3s (a small Kubernetes)"              installers/k3s 'k8s/k3s' 'k8s/k3s-airgap-images-amd64.tar.zst' 'k8s/install.sh' 'k8s/k3s-selinux-*.rpm'
take_packages
# Docker and the NVIDIA Container Toolkit for Ray machines with Ubuntu and no internet (install/ray-cluster.md)
take "Docker for Ubuntu (Ray machines)"      installers/ubuntu/docker 'ubuntu/docker/containerd.io_*.deb' 'ubuntu/docker/docker-ce_*.deb' 'ubuntu/docker/docker-ce-cli_*.deb' 'ubuntu/docker/docker-buildx-plugin_*.deb' 'ubuntu/docker/docker-compose-plugin_*.deb'
take "NVIDIA Container Toolkit for Ubuntu"   installers/ubuntu/nvidia 'ubuntu/nvidia/libnvidia-container1_*.deb' 'ubuntu/nvidia/libnvidia-container-tools_*.deb' 'ubuntu/nvidia/nvidia-container-toolkit-base_*.deb' 'ubuntu/nvidia/nvidia-container-toolkit_*.deb'
# models for the GPU operators: <cache>/models/<name>/ as downloaded, copied to <out>/models next to the kit (NOT
# into it: models are large and change on their own); upload them to IDCP storage (cold:/models/<name>) after the
# install (install/ray-cluster.md, "Models for the GPU operators")
if [ -d "$CACHE/models" ] && [ -n "$(ls -A "$CACHE/models" 2>/dev/null)" ]; then
  mkdir -p "$OUT/models"
  for m in "$CACHE/models"/*/; do
    n=$(basename "$m"); [ -d "$OUT/models/$n" ] || cp -r "$m" "$OUT/models/$n"
  done
  ok "models next to the kit, in $OUT/models: $(ls "$OUT/models" | tr '\n' ' ')"
else note "no models in $CACHE/models (tools/offline/pack.ps1 -Only Models): only needed for GPU operators"
fi
[ -d "$KIT/installers" ] && write_versions "$KIT/installers/VERSIONS.txt"
if [ ${#MISSING[@]} -gt 0 ]; then
  note "${#MISSING[@]} files are not in the download folder and are left out:"
  for m in "${MISSING[@]}"; do echo "        ${m#*|}   (${m%%|*})"; done
else ok "nothing is missing"
fi

say "5/6 README.md, INSTALL.md, SHA256SUMS"
cp "$HERE/INSTALL-onprem.md" "$KIT/INSTALL.md"
fill_readme "$HERE/README-onprem.md" "$KIT/README.md"
write_sums
ok "$(wc -l < "$KIT/SHA256SUMS") files"

say "6/6 One file"
make_tar
[ ${#MISSING[@]} -eq 0 ] || note "the kit is NOT complete: see \"Not in this kit\" in $KIT/README.md"
echo
echo "Carry both files to the other machine:  $OUT/$NAME.tar  and  $NAME.tar.sha256"
echo "and the image files its IMAGES.txt names (each with its .sha256), from $OUT/images, into a folder images next to the kit"
[ -d "$OUT/models" ] && echo "for GPU operators also the folder $OUT/models (upload each model folder to IDCP storage after the install)"
echo "Then: the kit's INSTALL.md"
