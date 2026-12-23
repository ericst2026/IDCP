#!/bin/bash
# Helpers shared by the install scripts in this folder (they load this file; it is not run by itself).

say()  { printf '\n=== %s\n' "$*"; }
ok()   { printf '  ok: %s\n' "$*"; }
note() { printf '  note: %s\n' "$*"; }
fail() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
# any command that fails stops the script and says where
set -eE -o pipefail
trap 'fail "line $LINENO of $(basename "$0") failed: $BASH_COMMAND"' ERR

need_root() {
  [ "$(id -u)" = "0" ] || fail "run this script with sudo:   sudo bash $0"
}

# The kit: the unpacked release kit (idcp-onprem-<version>) or development kit (idcp-devkit-<version>).
# Its folder is the one this script is in (<kit>/scripts, or <kit>/app/tools/install), else /opt/idcp-kit.
default_kit() {
  local d
  for d in "$HERE/.." "$HERE/../../.."; do
    d=$(cd "$d" 2>/dev/null && pwd) || continue
    if [ -f "$d/VERSION" ] && [ -f "$d/IMAGES.txt" ]; then echo "$d"; return; fi
  done
  echo /opt/idcp-kit
}
need_in_kit() {   # need_in_kit <path inside the kit>...
  local p
  [ -d "$KIT" ] || fail "the kit folder $KIT does not exist. Unpack the kit on this machine first (docs/install/centos.md), or give its place:  sudo bash $0 /path/to/the/kit"
  for p in "$@"; do
    compgen -G "$KIT/$p" >/dev/null || fail "the kit has no $p (looked in $KIT). The kit's README.md lists what it holds and what was left out"
  done
}
# kit_find <pattern>...: the first file or folder of the kit that fits one of the patterns (the newest by name)
kit_find() {
  local p f
  for p in "$@"; do
    f=$( { compgen -G "$KIT/$p" || true; } | sort -V | tail -1 )
    if [ -n "$f" ]; then echo "$f"; return 0; fi
  done
  return 1
}
# The kit's images are files of their own, one per image (<name>-<tag>.tar.gz, each with a .sha256), NOT in the kit:
# the kit's IMAGES.txt names them, one line per file: "<file> <image> [<image>...]". They are looked for in the
# folder images/ in the kit and in the folder images/ next to the kit (where the image files were copied).
image_dirs() { echo "$KIT/images"; echo "$(dirname "$KIT")/images"; }
# kit_image_files: the lines of IMAGES.txt ("<file> <image>...")
kit_image_files() { grep -vE '^[[:space:]]*(#|$)' "$KIT/IMAGES.txt" | tr -d '\r'; }
# kit_image_list: every image the kit needs, one per line
kit_image_list() { kit_image_files | while read -r _ images; do printf '%s\n' $images; done; }
# image_file <file name>: where that image file is (nothing: not found)
image_file() {
  local d
  while IFS= read -r d; do
    if [ -f "$d/$1" ]; then echo "$d/$1"; return 0; fi
  done < <(image_dirs)
  return 1
}
# the tag of the kit's IDCP images: its version in a release kit, "dev" in a development kit
kit_tag() { if kit_image_list | grep -qx 'idcp-api:dev'; then echo dev; else tr -d ' \r\n' < "$KIT/VERSION"; echo; fi; }
# need_images: every image file the kit names is there (before anything is changed on the machine)
need_images() {
  local file images lacking=""
  while read -r file images; do
    local all=1 i
    for i in $images; do docker image inspect "$i" >/dev/null 2>&1 || all=0; done 2>/dev/null
    [ $all = 1 ] || image_file "$file" >/dev/null || lacking="$lacking $file"
  done < <(kit_image_files)
  [ -z "$lacking" ] || fail "these image files are missing:$lacking. Copy them (with their .sha256 files) into $(dirname "$KIT")/images or $KIT/images (the kit's README.md: \"The images\")"
}
# load_images: load each image file whose images are not in Docker yet, after checking its checksum
load_images() {
  local file images f i all
  while read -r file images; do
    all=1
    for i in $images; do docker image inspect "$i" >/dev/null 2>&1 || all=0; done
    if [ $all = 1 ]; then ok "$file: loaded already"; continue; fi
    f=$(image_file "$file") || fail "the image file $file is missing: copy it into $(dirname "$KIT")/images (the kit's README.md)"
    if [ -f "$f.sha256" ]; then ( cd "$(dirname "$f")" && sha256sum -c "$file.sha256" --quiet ) || fail "$f is damaged: copy it again"; fi
    echo "  loading $file ..."
    docker load < "$f" >/dev/null
    ok "$file: $images"
  done < <(kit_image_files)
}
# copy_app <folder>: the project, from the release kit's app folder or from the development kit's git bundle
copy_app() {
  local app=$1
  if [ -d "$app" ]; then ok "the project is in $app already (left as it is)"; return; fi
  mkdir -p "$(dirname "$app")"
  if [ -d "$KIT/app" ]; then cp -r "$KIT/app" "$app"; ok "the project is in $app"
  elif [ -f "$KIT/source/idcp.git.bundle" ]; then
    command -v git >/dev/null 2>&1 || need_packages git
    git clone --quiet "$KIT/source/idcp.git.bundle" "$app"
    ok "the project with its history (git) is in $app"
  else fail "the kit has no app folder and no source/idcp.git.bundle (looked in $KIT)"
  fi
}

# dnf that installs only from the kit, never from the internet
kit_dnf() {
  dnf --repofrompath="idcp,file://$KIT/installers/linux/el8/rpms" --repo=idcp --nogpgcheck --setopt=idcp.module_hotfixes=true "$@"
}
# install RPM packages from the kit unless they are all there already
need_packages() {
  if rpm -q "$@" >/dev/null 2>&1; then ok "installed already: $*"; return; fi
  need_in_kit 'installers/linux/el8/rpms/repodata'
  kit_dnf install -y "$@"
}

new_secret() { openssl rand -base64 32 2>/dev/null || head -c 32 /dev/urandom | base64; }
# set_key <file> <KEY> <value>: writes KEY=value only if the file has no value for KEY yet (an existing value stays)
set_key() {
  local file=$1 key=$2 value=$3
  touch "$file"
  if grep -qE "^$key=.+" "$file"; then return 0; fi
  if grep -qE "^$key=" "$file"; then
    local tmp; tmp=$(mktemp)
    awk -v k="$key" -v v="$value" 'index($0, k "=") == 1 { print k "=" v; next } { print }' "$file" > "$tmp"
    cat "$tmp" > "$file"; rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >> "$file"
  fi
}
# put_key <file> <KEY> <value>: writes KEY=value, also over an older value (for settings that are not secrets)
put_key() {
  local file=$1 key=$2 value=$3
  touch "$file"
  if grep -qE "^$key=" "$file"; then
    local tmp; tmp=$(mktemp)
    awk -v k="$key" -v v="$value" 'index($0, k "=") == 1 { print k "=" v; next } { print }' "$file" > "$tmp"
    cat "$tmp" > "$file"; rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >> "$file"
  fi
}
# the three keys every installation needs: made once, never shown, never replaced
set_keys() {
  local file=$1 k
  for k in IDFP_SECRET_KEY IDFP_JWT_SECRET IDFP_WORKER_TOKEN; do
    if grep -qE "^$k=.+" "$file" 2>/dev/null; then ok "$k is set already (kept)"; else set_key "$file" "$k" "$(new_secret)"; ok "$k made"; fi
  done
}

# this machine's name as other computers reach it
host_name() { hostname -f 2>/dev/null || hostname; }

wait_for() {   # wait_for <seconds> <what it is> <command...>: until the command succeeds
  local seconds=$1 what=$2 i; shift 2
  for ((i = 0; i < seconds; i += 2)); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  fail "$what did not come up within $seconds seconds"
}
port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

open_ports() {   # open_ports <port>...: in firewalld, when it is running
  if ! systemctl is-active --quiet firewalld 2>/dev/null; then note "firewalld is not running: no ports to open"; return 0; fi
  local p
  for p in "$@"; do firewall-cmd --quiet --permanent --add-port="$p/tcp"; done
  firewall-cmd --quiet --reload
  ok "firewall: opened $*"
}
set_map_count() {   # the search node (Elasticsearch) needs a higher limit of memory areas
  echo "vm.max_map_count=262144" > /etc/sysctl.d/99-idcp.conf
  sysctl -q -w vm.max_map_count=262144 2>/dev/null || note "could not set vm.max_map_count now (it is set at the next boot)"
}
