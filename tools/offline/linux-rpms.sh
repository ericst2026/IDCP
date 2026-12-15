#!/bin/bash
# Run by pack.ps1 inside a CentOS 8 compatible container (AlmaLinux 8): downloads Docker and the other RPM packages
# IDCP's guides install, with everything they depend on, and makes a small package repository of them (/out/rpms)
# that dnf can use without internet:
#   dnf --repofrompath=idcp,file:///path/to/linux/rpms --repo=idcp --nogpgcheck install docker-ce ...
# Docker's last packages for CentOS 8 are version 26.1 (Docker no longer builds new ones for it).
set -e
dnf -y -q install dnf-plugins-core createrepo_c >/dev/null
dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo >/dev/null
cd /out/rpms
dnf -y -q download --resolve --alldeps --arch x86_64,noarch \
  docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin \
  nginx container-selinux policycoreutils-python-utils \
  tar xz zstd unzip git file-libs openssl
createrepo_c -q .
echo "rpms: $(ls *.rpm | wc -l) packages"
