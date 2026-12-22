#!/bin/bash
# IDCP on CentOS 8 WITH Docker, in one command: every step of install/centos.md, part A.
# Works without internet: everything comes from the kit (idcp-onprem-<version>, or idcp-devkit-<version> for --dev).
#
#   sudo bash install-centos-docker.sh [--dev] [kit folder] [install folder]
#
#   --dev            development: the code is read from <install>/IDCP, and the web app's dev server runs on port 5280
#                    (without it: production, everything inside the containers, the web app on port 80).
#                    Needs the development kit: only it has the images and the source with its history.
#   kit folder       default: the kit this script is in, else /opt/idcp-kit
#   install folder   default: /opt/idcp   (the project goes to <install>/IDCP)
#
# The script can be run again: a step that is already done is skipped, and keys that exist are kept.
# On another Linux it works too if Docker (with "docker compose") is installed already.
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/lib.sh"
DEV=0
if [ "${1:-}" = "--dev" ]; then DEV=1; shift; fi
need_root
KIT=${1:-$(default_kit)}
INSTALL=${2:-/opt/idcp}
APP=$INSTALL/IDCP

say "1/8 Check the machine and the kit"
need_in_kit 'VERSION' 'images/idcp-*images-*.tar.gz' 'images/idcp-*images-*.txt'
TAG=$(kit_tag)
if [ $DEV = 1 ]; then
  [ "$TAG" = dev ] || fail "development needs the development kit (idcp-devkit-<version>); $KIT is a release kit. Leave out --dev, or give the development kit's folder"
  need_in_kit 'source/idcp.git.bundle'
else
  [ "$TAG" != dev ] || fail "$KIT is a development kit: run dev-docker.sh (or this script with --dev). A production install needs the release kit (idcp-onprem-<version>)"
  need_in_kit 'app/docker-compose.yml'
fi
mem_gb=$(awk '/MemTotal/ { printf "%d", $2 / 1024 / 1024 + 0.5 }' /proc/meminfo)
[ "$mem_gb" -ge 15 ] || note "this machine has $mem_gb GB of memory; IDCP in Docker wants 16 GB or more"
ok "kit: $KIT (IDCP $(tr -d ' \r\n' < "$KIT/VERSION"))    install folder: $INSTALL    mode: $([ $DEV = 1 ] && echo development || echo production)"

say "2/8 Docker"
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  ok "Docker is installed already: $(docker --version)"
else
  need_in_kit 'installers/linux/el8/rpms/repodata'
  # CentOS 8 may come with Podman, which cannot be installed together with Docker
  for pkg in podman buildah runc; do
    if rpm -q $pkg >/dev/null 2>&1; then note "removing $pkg (it cannot stay next to Docker)"; dnf remove -y -q $pkg; fi
  done
  kit_dnf install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --quiet --now docker || fail "Docker is installed but did not start. See why with:  systemctl status docker"
wait_for 60 "Docker" docker info
if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ]; then
  usermod -aG docker "$SUDO_USER"
  ok "user $SUDO_USER may use docker without sudo (after logging out and in again)"
fi

say "3/8 Prepare the system"
set_map_count
if [ $DEV = 1 ]; then open_ports 5280 8080 8266; else open_ports 80 8266; fi

say "4/8 Copy the project to $APP"
copy_app "$APP"
mkdir -p "$APP/data/hot" && chmod -R a+rwX "$APP/data/hot"           # the hot tier: the containers write here
if [ -n "${SUDO_USER:-}" ]; then chown -R "$SUDO_USER": "$INSTALL"; fi
cd "$APP"

say "5/8 Load the images (5 to 15 minutes the first time)"
load_images

say "6/8 Set the keys (.env)"
set_keys .env
# which images to run: the ones of this kit
if [ "$TAG" = dev ]; then sed -i '/^IDCP_VERSION=/d' .env; else put_key .env IDCP_VERSION "$TAG"; fi
set_key .env IDFP_TIMEZONE UTC
set_key .env IDFP_RAY_DASHBOARD_PUBLIC "http://$(host_name):8266"
chmod 600 .env
if [ -n "${SUDO_USER:-}" ]; then chown "$SUDO_USER": .env; fi

say "7/8 Start IDCP"
if [ $DEV = 1 ]; then
  # SELinux lets containers read the project folder only when it is marked for them
  if selinuxenabled 2>/dev/null; then chcon -R -t container_file_t "$APP"; fi
  docker compose up -d --no-build --scale ray-worker=2
  docker compose --profile ui up -d --no-build web-dev
else
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build --scale ray-worker=2
fi
echo "  waiting for the seed (operators, flows, demo data, accounts): 1 to 3 minutes..."
code=$(timeout 900 docker wait idcp-seed) || fail "the seed did not finish in 15 minutes:  docker compose logs seed"
[ "$code" = "0" ] || fail "the seed failed:  docker compose logs seed"
ok "seed complete"

say "8/8 Check"
docker cp -q "$HERE/check.mjs" idcp-api:/tmp/idcp-check.mjs
docker exec idcp-api node /tmp/idcp-check.mjs http://localhost:8000
workers=$(docker ps --filter name=idcp-ray-worker --filter status=running -q | wc -l)
[ "$workers" -ge 1 ] || fail "no Ray worker is running:  docker compose logs ray-worker"
ok "$workers Ray workers are running"
if [ $DEV = 1 ]; then WEB=http://localhost:5280; else WEB=http://localhost:$(grep -E '^IDFP_WEB_PORT=' .env | cut -d= -f2 | grep . || echo 80); fi
wait_for 120 "the web app at $WEB" curl -sf -o /dev/null "$WEB/"
ok "the web app answers at $WEB"

if [ $DEV = 1 ]; then
cat <<EOF

IDCP runs in development mode.

  Open            http://$(host_name):5280      (the API itself: http://$(host_name):8080)
  Sign in         admin / admin1234
  The code        $APP   (server/, runtime/, frontend/src/)

After a change:
  frontend/src/   nothing to do: the page reloads by itself
  server/         cd $APP && docker compose restart api
  runtime/        cd $APP && docker compose restart ray-head ray-worker api
More: install/centos.md, step A10, and install/docker.md.
EOF
else
cat <<EOF

IDCP is installed and running.

  Open            ${WEB/localhost/$(host_name)}
  Sign in         admin / admin1234

Next:
  1. Change the admin password: the round initial at the top right, then Account, then Password.
  2. Keep a copy of the master key somewhere safe, apart from backups:  sudo grep IDFP_SECRET_KEY $APP/.env
  3. Everyday commands and problems: install/centos.md, steps A11 and A12, and install/docker.md.
EOF
fi
