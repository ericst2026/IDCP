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

# the bundle folder: the one this script is in (<bundle>/IDCP/tools/install), else /opt/idcp-offline
default_bundle() {
  local up; up=$(cd "$HERE/../../.." && pwd)
  if [ -d "$up/images" ] || [ -d "$up/linux" ]; then echo "$up"; else echo /opt/idcp-offline; fi
}
need_in_bundle() {   # need_in_bundle <path inside the bundle>...
  local p
  [ -d "$BUNDLE" ] || fail "the bundle folder $BUNDLE does not exist. Copy idcp-offline to this machine first (install/centos.md), or give its place:  sudo bash $0 /path/to/idcp-offline"
  for p in "$@"; do
    compgen -G "$BUNDLE/$p" >/dev/null || fail "the bundle has no $p (looked in $BUNDLE). Make the bundle again: install/offline-bundle.md"
  done
}

# dnf that installs only from the bundle, never from the internet
bundle_dnf() {
  dnf --repofrompath="idcp,file://$BUNDLE/linux/rpms" --repo=idcp --nogpgcheck --setopt=idcp.module_hotfixes=true "$@"
}
# install RPM packages from the bundle unless they are all there already
need_packages() {
  if rpm -q "$@" >/dev/null 2>&1; then ok "installed already: $*"; return; fi
  bundle_dnf install -y "$@"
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
