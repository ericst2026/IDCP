#!/bin/bash
# IDCP on CentOS 8 WITHOUT Docker, in one command: every step of install/centos.md, part B.
# Works without internet: everything comes from the release kit (idcp-onprem-<version>).
#
#   sudo bash install-centos-native.sh [kit folder] [install folder]
#
#   kit folder       default: the kit this script is in, else /opt/idcp-kit
#   install folder   default: /opt/idcp   (programs in <install>/programs, the project in <install>/IDCP)
#
# Data goes to /var/lib/idcp, settings and keys to /etc/idcp/idcp.env. The script can be run again: a step that is
# already done is skipped, and keys that exist are kept.
# The search node gets 1 GB of Java memory; for another size set IDCP_SEARCH_HEAP, for example:
#   sudo IDCP_SEARCH_HEAP=2g bash install-centos-native.sh
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/lib.sh"
need_root
KIT=${1:-$(default_kit)}
INSTALL=${2:-/opt/idcp}
P=$INSTALL/programs
APP=$INSTALL/IDCP
DATA=/var/lib/idcp
L=$KIT/installers/linux

say "1/10 Check the machine and the kit"
[ -d /run/systemd/system ] || fail "this machine does not use systemd: the IDCP services cannot be installed here"
grep -qE 'release 8|VERSION_ID="8' /etc/os-release /etc/redhat-release 2>/dev/null \
  || note "this is not CentOS 8 (or RHEL 8, Rocky Linux 8, AlmaLinux 8): the kit's packages may not fit"
need_in_kit 'installers/linux/el8/rpms/repodata' 'installers/linux/node-v*-linux-x64.tar.xz' \
  'installers/linux/cpython-3.12.*-install_only.tar.gz' 'installers/linux/mongodb-linux-*.tgz' \
  'installers/linux/mongosh-*-linux-x64.tgz' 'installers/linux/elasticsearch-*-linux-x86_64.tar.gz' \
  'installers/linux/analysis-icu-*.zip' 'installers/linux/minio' 'installers/linux/mc' \
  'wheels/linux' 'wheels/requirements-base.txt' 'npm-cache' 'app/server'
ok "kit: $KIT (IDCP $(tr -d ' \r\n' < "$KIT/VERSION"))    install folder: $INSTALL"

say "2/10 System packages, the user idcp, the folders"
need_packages nginx tar xz unzip policycoreutils-python-utils
id idcp >/dev/null 2>&1 || useradd --system --home-dir $DATA --shell /sbin/nologin idcp
mkdir -p "$P" /etc/idcp $DATA/{mongo,cold,warm,hot,search,ray}

say "3/10 Unpack the programs into $P"
unpack() {   # unpack <name> <archive pattern> <pattern of the folder the archive makes>
  local name=$1 archive made
  if [ -d "$P/$name" ]; then ok "$name is there already"; return; fi
  archive=$(ls $L/$2 | tail -1)
  tar -xf "$archive" -C "$P"
  made=$(ls -d $P/$3 | tail -1)
  [ "$made" = "$P/$name" ] || mv "$made" "$P/$name"
  ok "$name"
}
unpack node          'node-v*-linux-x64.tar.xz'              'node-v*-linux-x64'
unpack python        'cpython-3.12.*-install_only.tar.gz'    'python'
unpack mongodb       'mongodb-linux-*.tgz'                   'mongodb-linux-*'
unpack mongosh       'mongosh-*-linux-x64.tgz'               'mongosh-*-linux-x64'
unpack elasticsearch 'elasticsearch-*-linux-x86_64.tar.gz'   'elasticsearch-[0-9]*'
if [ ! -x "$P/minio/bin/minio" ]; then
  mkdir -p "$P/minio/bin" && cp "$L/minio" "$L/mc" "$P/minio/bin/" && chmod +x "$P"/minio/bin/*
fi
export PATH=$P/node/bin:$PATH
"$P/node/bin/node" --version >/dev/null
"$P/python/bin/python3" --version >/dev/null
"$P/mongodb/bin/mongod" --version >/dev/null || fail "MongoDB does not start on this machine (see install/centos.md, B11)"
ok "Node.js $(node --version), $("$P/python/bin/python3" --version), MongoDB, MinIO, Elasticsearch"

say "4/10 Set up the search node"
ES=$P/elasticsearch
if [ -d "$ES/plugins/analysis-icu" ]; then ok "the ICU plugin is installed already"
else "$ES/bin/elasticsearch-plugin" install --batch "file://$(ls $L/analysis-icu-*.zip | tail -1)"
fi
if grep -q '^# IDCP$' "$ES/config/elasticsearch.yml"; then ok "elasticsearch.yml has the IDCP settings already"
else cat >> "$ES/config/elasticsearch.yml" <<EOF

# IDCP
discovery.type: single-node
xpack.security.enabled: false
xpack.ml.enabled: false
network.host: 127.0.0.1
http.port: 9201
path.data: $DATA/search
EOF
fi
# the search node's Java memory: 1g is enough to try IDCP; use 2g to 4g on a real server (edit this file later)
HEAP=${IDCP_SEARCH_HEAP:-1g}
[ -f "$ES/config/jvm.options.d/heap.options" ] || printf -- "-Xms$HEAP\n-Xmx$HEAP\n" > "$ES/config/jvm.options.d/heap.options"
set_map_count

say "5/10 Copy the project and install its libraries (several minutes)"
copy_app "$APP"
cd "$APP"
W=$KIT/wheels
# a Python environment points at the Python that made it (runtime/.venv/pyvenv.cfg): one copied from another machine
# or user does not start here, so it is made again
if [ -e runtime/.venv ] && ! runtime/.venv/bin/python -c 'import sys' >/dev/null 2>&1; then
  note "runtime/.venv was made on another machine or by another user: making it again"; rm -rf runtime/.venv
fi
[ -x runtime/.venv/bin/python ] || "$P/python/bin/python3" -m venv runtime/.venv
runtime/.venv/bin/pip install --quiet --disable-pip-version-check --no-index --find-links "$W/linux" \
  -r "$W/requirements-base.txt" "ray[default]==2.49.2"
ok "Python packages, $(runtime/.venv/bin/ray --version)"
if [ ! -f runtime/.venv/.idcp-optional ]; then
  # more data sources and the text operators; one that cannot be installed is skipped
  while read -r pkg; do
    [ -z "$pkg" ] && continue
    runtime/.venv/bin/pip install --quiet --disable-pip-version-check --no-index --find-links "$W/linux" "$pkg" \
      >/dev/null 2>&1 || note "optional Python package skipped: $pkg"
  done < "$W/requirements-optional.txt"
  touch runtime/.venv/.idcp-optional
fi
# npm keeps its own files out of the kit (it may be on a drive that cannot be written)
NPM="npm ci --offline --cache $KIT/npm-cache --no-audit --no-fund --no-update-notifier --logs-max=0"
[ -d server/node_modules ]   || (cd server   && $NPM --omit=dev)
[ -d frontend/node_modules ] || (cd frontend && $NPM)
[ -f frontend/dist/index.html ] || (cd frontend && npm run build)
ok "npm packages; the web app is built"

say "6/10 Put the web app behind nginx"
mkdir -p /usr/share/nginx/idcp
cp -r frontend/dist/. /usr/share/nginx/idcp/
[ -f /etc/nginx/nginx.conf.original ] || cp /etc/nginx/nginx.conf /etc/nginx/nginx.conf.original
cp deploy/systemd/nginx.conf /etc/nginx/nginx.conf
if selinuxenabled 2>/dev/null; then
  restorecon -R /usr/share/nginx /etc/nginx
  setsebool -P httpd_can_network_connect 1        # lets nginx pass /api on to the API
fi
nginx -t
systemctl enable --quiet nginx
systemctl restart nginx
open_ports 80 8265

say "7/10 Write the settings and the keys (/etc/idcp/idcp.env)"
ENVF=/etc/idcp/idcp.env
if [ -f "$ENVF" ]; then ok "$ENVF is there already (kept)"
else sed "s|/opt/idcp/|$INSTALL/|g" deploy/systemd/idcp.env.example > "$ENVF"
fi
set_keys "$ENVF"
if grep -q '^IDFP_RAY_DASHBOARD_PUBLIC=http://localhost:8265$' "$ENVF"; then
  sed -i "s|^IDFP_RAY_DASHBOARD_PUBLIC=.*|IDFP_RAY_DASHBOARD_PUBLIC=http://$(host_name):8265|" "$ENVF"
fi
chown idcp: "$ENVF" && chmod 600 "$ENVF"

say "8/10 Start the services"
chown -R idcp: "$INSTALL" $DATA
if selinuxenabled 2>/dev/null; then restorecon -R "$INSTALL" $DATA; fi
for unit in deploy/systemd/idcp-*.service; do
  sed "s|/opt/idcp/|$INSTALL/|g" "$unit" > "/etc/systemd/system/$(basename "$unit")"
done
systemctl daemon-reload
systemctl enable --quiet --now idcp-mongo idcp-minio-cold idcp-minio-warm idcp-search idcp-ray
wait_for 120 "MongoDB (port 27027; see: journalctl -u idcp-mongo -n 50)" port_open 27027
wait_for 120 "MinIO cold (port 9300; see: journalctl -u idcp-minio-cold -n 50)" port_open 9300
wait_for 120 "MinIO warm (port 9310; see: journalctl -u idcp-minio-warm -n 50)" port_open 9310
wait_for 180 "Ray (port 8265; see: journalctl -u idcp-ray -n 50)" port_open 8265
MC=$P/minio/bin/mc
export MC_CONFIG_DIR=/root/.mc
$MC --quiet alias set cold http://127.0.0.1:9300 idfp-cold idfp-cold-secret >/dev/null && $MC --quiet mb --ignore-existing cold/cold >/dev/null
$MC --quiet alias set warm http://127.0.0.1:9310 idfp-warm idfp-warm-secret >/dev/null && $MC --quiet mb --ignore-existing warm/warm >/dev/null
ok "MongoDB, MinIO cold and warm (with their buckets), Ray"
systemctl enable --quiet --now idcp-api
wait_for 120 "the API (port 8000; see: journalctl -u idcp-api -n 50)" curl -sf http://127.0.0.1:8000/api/health
ok "the API"

say "9/10 Run the seed (operators, flows, demo data, accounts)"
if [ -f $DATA/.seeded ]; then ok "the seed ran before (to run it again: delete $DATA/.seeded)"
else
  (cd "$APP/server" && runuser -u idcp -- bash -c "set -a; . $ENVF; set +a; exec $P/node/bin/node src/scripts/seed.js") | tail -5
  touch $DATA/.seeded
fi
wait_for 300 "the search node (port 9201; see: journalctl -u idcp-search -n 50)" curl -sf http://127.0.0.1:9201

say "10/10 Check"
systemctl is-active --quiet idcp-mongo idcp-minio-cold idcp-minio-warm idcp-search idcp-ray idcp-api nginx \
  || fail "a service is not running:  systemctl --no-pager --type=service | grep -E 'idcp|nginx'"
ok "the six IDCP services and nginx are running"
curl -sf -o /dev/null http://127.0.0.1/ || fail "nginx does not serve the web app on port 80 (see: journalctl -u nginx -n 50)"
ok "the web app answers on port 80"
node "$HERE/check.mjs" http://127.0.0.1:8000

cat <<EOF

IDCP is installed and running.

  Open            http://$(host_name)
  Sign in         admin / admin1234

Next:
  1. Change the admin password: the round initial at the top right, then Account, then Password.
  2. Keep a copy of the master key somewhere safe, apart from backups:  sudo grep IDFP_SECRET_KEY $ENVF
  3. Everyday commands and problems: install/centos.md, steps B10 and B11.
EOF
