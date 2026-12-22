#!/bin/bash
# Run by pack.ps1 inside a CentOS 8 compatible container (AlmaLinux 8): downloads Docker and the other RPM packages
# IDCP's guides install, with everything they depend on, and makes a small package repository of them (/out/rpms)
# that dnf can use without internet:
#   dnf --repofrompath=idcp,file:///path/to/linux/rpms --repo=idcp --nogpgcheck install docker-ce ...
# Docker's last packages for CentOS 8 are version 26.1 (Docker no longer builds new ones for it).
set -e
# a slow connection is not an error: dnf's own limits give up below 1 kB/s for 30 seconds, and start the list again
printf 'timeout=300\nminrate=1\nretries=30\n' >> /etc/dnf/dnf.conf
dnf -y -q install dnf-plugins-core createrepo_c >/dev/null
dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo >/dev/null
cd /out/rpms
# a package that is already here is not downloaded again
dnf -y -q download --resolve --alldeps --arch x86_64,noarch \
  docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin \
  nginx container-selinux policycoreutils-python-utils \
  tar xz zstd unzip git file-libs openssl
createrepo_c -q .
# nginx and container-selinux are parts of "modules" on CentOS 8. dnf takes such packages from a repository only if
# the description of the modules is in it too, so it is copied from the AppStream repository they came from.
modules=$(ls /var/cache/dnf/appstream-*/repodata/*modules.yaml* 2>/dev/null | head -1)
if [ -n "$modules" ]; then
  case "$modules" in
    *.xz) xz -dc "$modules" ;; *.gz) gzip -dc "$modules" ;; *.zst) zstd -dc "$modules" ;; *) cat "$modules" ;;
  esac > /tmp/modules.yaml
  modifyrepo_c --mdtype=modules /tmp/modules.yaml repodata/ >/dev/null
else
  echo "WARNING: no module description found: dnf may refuse nginx (use --setopt=idcp.module_hotfixes=true)"
fi
echo "rpms: $(ls *.rpm | wc -l) packages"
