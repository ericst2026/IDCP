#!/bin/bash
# Makes the development kit: everything needed to develop IDCP on machines without internet access, as ONE file:
# the source with its history, every npm and Python package, Node.js, Python, Docker, Git and an editor. The images
# (the development images and the images they are built from) are files of their own, one per image, in
# <out>/images: the kit's IMAGES.txt names them.
#
#   tools/release/make-devkit.sh [--images] [--cache <folder>] [--out <folder>]
#
#   -> <out>/idcp-devkit-<version>.tar  and  idcp-devkit-<version>.tar.sha256     (version: the file VERSION)
#
#   --images          save the images again even if <out>/images already has their files
#   --cache <folder>  the download folder, filled by tools\offline\pack.ps1 (default: ../idcp-offline next to the
#                     repository). What is not there is left out of the kit and listed in its README.md.
#   --out <folder>    where the kit goes (default: ../idcp-release next to the repository)
#
# The images must be on this machine (tools/release/build-images.sh builds them). The source goes in as git knows
# it: commit your changes first, a change that is not committed is NOT in the kit.
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/release-lib.sh"
need_root_folder
[ -d "$ROOT/.git" ] || fail "make the kits from the repository (the development kit has it: git clone source/idcp.git.bundle)"
RESAVE=0
CACHE=$(dirname "$ROOT")/idcp-offline
OUT=$(dirname "$ROOT")/idcp-release
while [ $# -gt 0 ]; do
  case "$1" in
    --images) RESAVE=1 ;;
    --cache) CACHE=$2; shift ;;
    --out) OUT=$2; shift ;;
    *) fail "unknown option $1 (see the top of $0)" ;;
  esac
  shift
done
[ -d "$CACHE" ] || fail "the download folder $CACHE does not exist: run tools\\offline\\pack.ps1 first, or give it with --cache"
mkdir -p "$OUT" && OUT=$(cd "$OUT" && pwd)
NAME=idcp-devkit-$VERSION
KIT=$OUT/$NAME
need_docker

say "1/6 The development images"
IMAGE_ARGS=(); [ $RESAVE = 1 ] && IMAGE_ARGS=(--images)
bash "$HERE/package-images.sh" devkit "$OUT/images" "${IMAGE_ARGS[@]}"

say "2/6 The kit folder $KIT"
rm -rf "$KIT"
mkdir -p "$KIT/source" "$KIT/scripts" "$KIT/docs"
printf '%s\n' "$VERSION" > "$KIT/VERSION"
write_image_list devkit "$KIT/IMAGES.txt"
ok "IMAGES.txt: $(grep -vc '^#' "$KIT/IMAGES.txt") image files (in $OUT/images, not in the kit)"

say "3/6 The source with its history (git bundle), the scripts, the guides"
DIRTY=$(cd "$ROOT" && git status --porcelain | wc -l)
if [ "$DIRTY" -gt 0 ]; then
  note "$DIRTY changed or new files are not committed: they are NOT in source/idcp.git.bundle. Commit, then make the kit again"
  MISSING+=("$DIRTY files were changed but not committed when the kit was made: the source in the kit is the last commit, $(cd "$ROOT" && git rev-parse --short HEAD), without them|source/idcp.git.bundle")
fi
# (git on Windows needs the Windows form of the path; "pwd -W" gives it in Git Bash)
# HEAD (so that git clone checks the source out), branches and tags: not refs/original/* (the history before papers were removed from it)
BUNDLE_DIR=$(cd "$KIT/source" && (pwd -W 2>/dev/null || pwd))
( cd "$ROOT" && git bundle create "$BUNDLE_DIR/idcp.git.bundle" HEAD --branches --tags ) > "$KIT/source/bundle.log" 2>&1 \
  || fail "git bundle create failed: $(tail -2 "$KIT/source/bundle.log" | tr '\n' ' ')"
( cd "$ROOT" && git bundle verify "$BUNDLE_DIR/idcp.git.bundle" ) > "$KIT/source/bundle.log" 2>&1 \
  || fail "the git bundle is not valid: $(tail -2 "$KIT/source/bundle.log" | tr '\n' ' ')"
rm -f "$KIT/source/bundle.log"
( cd "$ROOT" && git log -1 --format='%H %ad %s' --date=short ) > "$KIT/source/COMMIT.txt"
cp "$ROOT"/tools/install/* "$KIT/scripts/"
cp "$HERE"/*.sh "$HERE"/*.ps1 "$KIT/scripts/"
cp "$ROOT/tools/native/start-windows.ps1" "$KIT/scripts/"
cp "$ROOT/install-guide.md" "$KIT/docs/" && cp -r "$ROOT/install" "$KIT/docs/install"
cp "$ROOT/install/offline-development.md" "$KIT/docs/"
ok "source/idcp.git.bundle ($(size_of "$KIT/source/idcp.git.bundle"), commit $(cut -c1-7 "$KIT/source/COMMIT.txt")), scripts/, docs/"

say "4/6 Packages, Node.js, Python, installers and tools from $CACHE"
take_packages
take "Node.js for Windows (installer)"       node 'windows/node-v*-x64.msi'
take "Node.js for Linux"                     node 'linux/node-v*-linux-x64.tar.xz'
take "Python 3.12 for Windows (installer)"   python 'windows/python-3.12.*-amd64.exe'
take "Python 3.12 for Linux (one folder)"    python 'linux/cpython-3.12.*-install_only.tar.gz'
take_docker_installers
take_native_programs
take "Git for Windows"                       tools/windows 'tools/Git-*-64-bit.exe|windows/Git-*-64-bit.exe'
take "Visual Studio Code for Windows"        tools/windows 'tools/VSCodeSetup-x64-*.exe'
take "Visual Studio Code for CentOS 8 (RPM)" tools/linux 'tools/code-*.el8.x86_64.rpm'
write_versions "$KIT/installers/VERSIONS.txt"
if [ ${#MISSING[@]} -gt 0 ]; then
  note "${#MISSING[@]} items are left out:"
  for m in "${MISSING[@]}"; do echo "        ${m#*|}   (${m%%|*})"; done
else ok "nothing is missing"
fi

say "5/6 README.md, SHA256SUMS"
fill_readme "$HERE/README-devkit.md" "$KIT/README.md"
write_sums
ok "$(wc -l < "$KIT/SHA256SUMS") files"

say "6/6 One file"
make_tar
[ ${#MISSING[@]} -eq 0 ] || note "the kit is NOT complete: see \"Not in this kit\" in $KIT/README.md"
echo
echo "Carry both files to the other machine:  $OUT/$NAME.tar  and  $NAME.tar.sha256"
echo "and the image files its IMAGES.txt names (each with its .sha256), from $OUT/images, into a folder images next to the kit"
echo "Then: the kit's docs/offline-development.md"
