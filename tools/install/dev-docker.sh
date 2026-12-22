#!/bin/bash
# The IDCP development environment in Docker, in one command (Linux; on Windows use dev-docker.ps1).
# It ends with IDCP running from the code in <install>/IDCP and the web app's dev server on port 5280:
# change a file in frontend/src and the page reloads.
#
#   sudo bash dev-docker.sh [kit folder] [install folder]
#
# It needs the development kit (idcp-devkit-<version>): the source with its history and the development images.
# This is install-centos-docker.sh in development mode: on CentOS 8 it also installs Docker from the kit; on
# another Linux, Docker (with "docker compose") must be installed already. Works without internet.
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
exec bash "$HERE/install-centos-docker.sh" --dev "$@"
