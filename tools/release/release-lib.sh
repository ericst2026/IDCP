#!/bin/bash
# Helpers shared by the release scripts in this folder (they load this file; it is not run by itself).
#
# The scripts run in bash: on Linux, and on Windows in Git Bash (it comes with Git for Windows). They work from the
# repository (tools/release) and from an unpacked release kit (scripts/, with the source in ../app).

say()  { printf '\n=== %s\n' "$*"; }
ok()   { printf '  ok: %s\n' "$*"; }
note() { printf '  note: %s\n' "$*"; }
fail() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
set -eE -o pipefail
trap 'fail "line $LINENO of $(basename "$0") failed: $BASH_COMMAND"' ERR
# Git Bash would rewrite arguments that look like Linux paths (for example /app) before docker sees them
export MSYS_NO_PATHCONV=1

# the project folder: the repository this script is in, or the app folder of a kit
if   [ -f "$HERE/../../docker-compose.yml" ]; then ROOT=$(cd "$HERE/../.." && pwd)
elif [ -f "$HERE/../app/docker-compose.yml" ]; then ROOT=$(cd "$HERE/../app" && pwd)
else ROOT=
fi
need_root_folder() { [ -n "$ROOT" ] || fail "the IDCP source was not found (looked in $HERE/../.. and $HERE/../app)"; }
if [ -n "$ROOT" ]; then VERSION=$(tr -d ' \r\n' < "$ROOT/VERSION"); fi

# ---- the images
# Every image is a file of its own, NOT in a kit: <name>-<tag>.tar.gz with its .sha256, in the folder images/ next
# to the kits (one file serves both kits: an IDCP image's file holds its version tag and "dev"). A kit's IMAGES.txt
# names the files it needs, one line per file: "<file> <image> [<image>...]".
# IDCP's own images: built from docker/*.Dockerfile, named idcp-<part>:<tag>. idcp-ray: the head AND the workers.
IDCP_IMAGES="idcp-api idcp-web idcp-ray idcp-search"
# the GPU Ray image (head and workers of a GPU cluster; build-images.sh --gpu): a file of its own, for GPU machines
GPU_IMAGE=idcp-ray-gpu
# images IDCP runs as they are
OTHER_IMAGES="mongo:7 bitnamilegacy/minio:2025.4.22"
# the images the Dockerfiles start from: with them every IDCP image can be built again without internet access
BASE_IMAGES="node:22-bookworm-slim nginx:1.27-alpine rayproject/ray:2.49.2-py312 docker.elastic.co/elasticsearch/elasticsearch:8.15.3"

# image_file <image>: the file name of an image: the last part of its name and its tag (bitnamilegacy/minio:2025.4.22
# -> minio-2025.4.22.tar.gz)
image_file() { local n=${1##*/}; echo "${n/:/-}.tar.gz"; }
# the lines of IMAGES.txt ("<file> <image>") of the release kit: IDCP's images with the version as tag, and the others
onprem_lines() { local i; for i in $IDCP_IMAGES; do echo "$i-$VERSION.tar.gz $i:$VERSION"; done; for i in $OTHER_IMAGES; do echo "$(image_file "$i") $i"; done; }
# ... of the development kit: the development images (tag dev, in the same files), the others and the base images
devkit_lines() {
  local i
  for i in idcp-api idcp-ray idcp-search; do echo "$i-$VERSION.tar.gz $i:dev"; done
  echo "idcp-web-dev-$VERSION.tar.gz idcp-web-dev:dev"
  for i in $OTHER_IMAGES $BASE_IMAGES; do echo "$(image_file "$i") $i"; done
}
# save_image <folder> <file> <image>...: the images into <folder>/<file> (gzip) and <file>.sha256. A file that is
# there already stays as it is, unless RESAVE=1. An image that is not on this machine is pulled (internet), unless
# it is IDCP's own (build it first).
RESAVE=${RESAVE:-0}
save_image() {
  local dir=$1 file=$2 image; shift 2
  if [ -f "$dir/$file" ] && [ -f "$dir/$file.sha256" ] && [ "$RESAVE" = 0 ]; then ok "$file is there already (--images saves it again)"; return; fi
  for image in "$@"; do
    docker image inspect "$image" >/dev/null 2>&1 && continue
    case "$image" in
      idcp-*) fail "the image $image is not on this machine: build it first (tools/release/build-images.sh)" ;;
      *) echo "  pulling $image"; docker pull --platform linux/amd64 "$image" ;;
    esac
  done
  mkdir -p "$dir"
  echo "  saving $file ($*) ..."
  # docker save --platform exists since Docker 28; an older Docker saves what it has
  local platform=()
  if docker save --help 2>/dev/null | grep -q -- '--platform'; then platform=(--platform linux/amd64); fi
  docker save "${platform[@]}" "$@" | gzip > "$dir/$file.part"
  mv "$dir/$file.part" "$dir/$file"
  ( cd "$dir" && sha256 "$file" > "$file.sha256" )
  ok "$file ($(size_of "$dir/$file"))"
}
# write_image_list <kind> <file>: IMAGES.txt of a kit (onprem or devkit)
write_image_list() {
  { echo "# The images this kit needs: one file per line, \"<file> <image>...\". The files are NOT in the kit: copy them"
    echo "# (each with its .sha256 file) into the folder images/ next to the kit folder, or into images/ inside it."
    "$1_lines"; } > "$2"
}

need_docker() { docker info >/dev/null 2>&1 || fail "Docker is not running (on Windows: start Docker Desktop and wait for \"Engine running\")"; }
sha256() { sha256sum "$@" 2>/dev/null || shasum -a 256 "$@"; }
# size of a file or folder, for people
size_of() { du -sh "$1" 2>/dev/null | cut -f1; }

# put_copy <from> <to folder>: copy a file or folder into a folder of the kit. On the same drive the files are linked,
# not copied (no extra space, no waiting); where that is not possible they are copied.
put_copy() {
  mkdir -p "$2"
  cp -al "$1" "$2/" 2>/dev/null || cp -a "$1" "$2/"
}

# ---- what a kit holds, and what was left out
MISSING=()
# take <what it is> <to folder in the kit> <pattern in the download folder>...: the newest file that fits each pattern.
# In a pattern, "a|b" means "a, and if that is not there, b". A file that is not in the download folder is noted
# and left out of the kit: the kit is made anyway.
take() {
  local what=$1 to=$2 p alt f; shift 2
  for p in "$@"; do
    f=
    while IFS= read -r alt; do
      f=$( { compgen -G "$CACHE/$alt" || true; } | { grep -v '\.part$' || true; } | sort -V | tail -1 )
      [ -n "$f" ] && break
    done < <(printf '%s\n' "$p" | tr '|' '\n')
    if [ -n "$f" ]; then put_copy "$f" "$KIT/$to"; else MISSING+=("$what|$to/$(basename "${p%%|*}")"); fi
  done
}

# write_sums: SHA256SUMS of every file of the kit (check with: sha256sum -c SHA256SUMS --quiet)
write_sums() {
  ( cd "$KIT" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS )
}
# make_tar: <out>/<name>.tar and <name>.tar.sha256 from the folder <out>/<name>
make_tar() {
  local name; name=$(basename "$KIT")
  ( cd "$OUT" && tar -cf "$name.tar" "$name" && sha256 "$name.tar" > "$name.tar.sha256" )
  ok "$OUT/$name.tar ($(size_of "$OUT/$name.tar"))"
}

# put_as <from> <to>: like put_copy, but the copy gets the name <to>
put_as() {
  mkdir -p "$(dirname "$2")"
  cp -al "$1" "$2" 2>/dev/null || cp -a "$1" "$2"
}

# copy_source <folder>: the project's files as git knows them (with changes that are not committed yet), without
# this PC's keys (.env), the papers, the design notes and exports
copy_source() {
  mkdir -p "$1"
  ( cd "$ROOT" && git ls-files -co --exclude-standard -z \
      | grep -zvE '^(\.env$|IDCP Papers/|plans/|QUESTIONS\.md$|idfp-export-)' \
      | tar --null -T - -cf - ) | tar -xf - -C "$1"
}

# the installers, programs and packages both kits take from the download folder (tools/offline/pack.ps1 fills it)
take_docker_installers() {
  take "Docker Desktop for Windows"            installers/windows 'windows/Docker Desktop Installer.exe'
  take "WSL for Docker Desktop"                installers/windows 'windows/wsl.*x64.msi'
  if [ -d "$CACHE/linux/rpms/repodata" ]; then
    put_as "$CACHE/linux/rpms" "$KIT/installers/linux/el8/rpms"
    # the system packages the guides install next to Docker: name the ones this repository does not hold
    local p lacking=""
    for p in nginx git unzip policycoreutils-python-utils; do
      compgen -G "$CACHE/linux/rpms/$p-[0-9]*.rpm" >/dev/null || lacking="$lacking $p"
    done
    [ -z "$lacking" ] || MISSING+=("system packages for CentOS 8:$lacking (this repository holds Docker and what Docker needs only; take them from the CentOS 8 install disc or a local mirror)|installers/linux/el8/rpms")
  else MISSING+=("Docker and system packages for CentOS 8 (RPM repository)|installers/linux/el8/rpms"); fi
}
take_native_programs() {   # for IDCP without Docker
  take "Visual C++ runtime"                    installers/windows 'windows/vc_redist.x64.exe'
  take "MongoDB for Windows"                   installers/windows 'windows/mongodb-windows-x86_64-*.zip'
  take "MongoDB shell for Windows"             installers/windows 'windows/mongosh-*-win32-x64.zip'
  take "Elasticsearch for Windows"             installers/windows 'windows/elasticsearch-*-windows-x86_64.zip'
  take "Elasticsearch ICU plugin"              installers/windows 'windows/analysis-icu-*.zip|linux/analysis-icu-*.zip'
  take "MongoDB for CentOS 8"                  installers/linux 'linux/mongodb-linux-x86_64-*.tgz'
  take "MongoDB shell for Linux"               installers/linux 'linux/mongosh-*-linux-x64.tgz'
  take "Elasticsearch for Linux"               installers/linux 'linux/elasticsearch-*-linux-x86_64.tar.gz'
  take "Elasticsearch ICU plugin"              installers/linux 'linux/analysis-icu-*.zip|windows/analysis-icu-*.zip'
  take "MinIO server and client for Linux"     installers/linux 'linux/minio' 'linux/mc'
}
take_packages() {
  if [ -d "$CACHE/npm-cache/_cacache" ]; then put_as "$CACHE/npm-cache" "$KIT/npm-cache"
  else MISSING+=("npm packages of the web app and the server|npm-cache"); fi
  take "Python package lists"                  wheels 'python/requirements-base.txt' 'python/requirements-optional.txt'
  if compgen -G "$CACHE/python/wheels-windows/*.whl" >/dev/null; then put_as "$CACHE/python/wheels-windows" "$KIT/wheels/windows"
  else MISSING+=("Python packages for Windows|wheels/windows"); fi
  if compgen -G "$CACHE/python/wheels-linux/*.whl" >/dev/null; then put_as "$CACHE/python/wheels-linux" "$KIT/wheels/linux"
  else MISSING+=("Python packages for Linux (CentOS 8)|wheels/linux"); fi
}

# write_versions <file>: the installers in the kit, by folder
write_versions() {
  {
    echo "Installers and programs in this kit (made $(date -u +%Y-%m-%d))"
    local d files
    for d in $(cd "$KIT" && { find installers node python tools -type d 2>/dev/null || true; } | sort); do
      [ "$(basename "$d")" = repodata ] && continue
      files=$(cd "$KIT/$d" && find . -maxdepth 1 -type f ! -name VERSIONS.txt | sed 's|^\./||' | sort)
      [ -z "$files" ] && continue
      echo; echo "$d/"
      if [ "$(basename "$d")" = rpms ]; then
        echo "$files" | grep -E '^(docker-|containerd)' | sed 's/^/  /'
        echo "  + $(echo "$files" | grep -cvE '^(docker-|containerd)') more packages (what Docker needs, and the other system packages)"
      else echo "$files" | sed 's/^/  /'; fi
    done
  } > "$1"
}

# fill_readme <template> <to>: @VERSION@, @DATE@, and the lines @CONTENTS@ and @MISSING@ of a README template
fill_readme() {
  local contents missing m
  contents=$(cd "$KIT" && for d in */; do d=${d%/}; printf '| `%s/` | %s | %s |\n' "$d" "$(find "$d" -type f | wc -l)" "$(du -sh "$d" | cut -f1)"; done)
  if [ ${#MISSING[@]} -eq 0 ]; then missing="Nothing: the kit is complete."
  else
    missing="These files were not in the download folder when the kit was made, so they are **not in this kit**:"$'\n'
    for m in "${MISSING[@]}"; do missing+=$'\n'"- \`${m#*|}\`: ${m%%|*}"; done
    missing+=$'\n\n'"What needs each of them is in \`docs/install/offline-bundle.md\`. To add them: on the PC with internet access run"
    missing+=" \`tools\\offline\\pack.ps1\` again (it goes on where it stopped), then make the kit again."
  fi
  CONTENTS="$contents" MISSING_TEXT="$missing" awk -v version="$VERSION" -v date="$(date -u +%Y-%m-%d)" '
    $0 == "@CONTENTS@" { print ENVIRON["CONTENTS"]; next }
    $0 == "@MISSING@"  { print ENVIRON["MISSING_TEXT"]; next }
    { gsub(/@VERSION@/, version); gsub(/@DATE@/, date); print }' "$1" > "$2"
}
