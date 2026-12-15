#!/bin/bash
# Run by pack.ps1 inside the manylinux_2_28 container (glibc 2.28, the same as CentOS 8): builds every Python package
# IDCP needs as a wheel, so that pip can install them without internet. Packages that come only as source are compiled
# here, so they run on CentOS 8 too. /out is the bundle's python folder.
set -u
PY=/opt/python/cp312-cp312/bin/python
[ -x "$PY" ] || { echo "no Python 3.12 in this container: use quay.io/pypa/manylinux_2_28_x86_64"; exit 1; }
cd /out
mkdir -p wheels-linux
# a package that cannot be made is noted in wheels-linux-missing.txt: pack.ps1 puts those lines into CONTENTS.txt
rm -f wheels-linux-missing.txt
warn() { echo "WARNING: $1"; echo "$1" >> wheels-linux-missing.txt; }
# wheels that are already in wheels-linux are used again (--find-links), so a second run downloads only what is new
WHEEL="$PY -m pip wheel --quiet --wheel-dir wheels-linux --find-links wheels-linux"
# Ray is built together with the rest, so that one set of versions fits all of them
$WHEEL -r requirements-base.txt "ray[default]==2.49.2" || {
  echo "not all at once: one by one"
  while read -r pkg; do
    [ -z "$pkg" ] && continue
    $WHEEL "$pkg" || warn "no Linux wheel for $pkg"
  done < requirements-base.txt
  $WHEEL "ray[default]==2.49.2" || warn "no Linux wheel for ray"
}
while read -r pkg; do
  [ -z "$pkg" ] && continue
  $WHEEL "$pkg" || warn "no Linux wheel for $pkg (optional)"
done < requirements-optional.txt
echo "wheels-linux: $(ls wheels-linux | wc -l) files"
