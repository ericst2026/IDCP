#!/bin/bash
# IDCP on Kubernetes, in one command: every step of install/kubernetes.md.
# Works without internet: everything comes from the release kit (idcp-onprem-<version>).
#
#   sudo bash install-k8s.sh [kit folder] [install folder]
#
#   kit folder       default: the kit this script is in, else /opt/idcp-kit
#   install folder   default: /opt/idcp   (the project, with deploy/k8s, goes to <install>/IDCP)
#
# If "kubectl" already reaches a cluster, IDCP is installed into that cluster. If not, the script first installs
# k3s (a small complete Kubernetes) from the kit on this machine (CentOS 8).
# The script can be run again: a step that is already done is skipped, and keys that exist are kept.
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/lib.sh"
need_root
KIT=${1:-$(default_kit)}
INSTALL=${2:-/opt/idcp}
APP=$INSTALL/IDCP
NS=idcp
export PATH=$PATH:/usr/local/bin        # where k3s puts kubectl; sudo leaves it out of the PATH
K3S=$KIT/installers/k3s

say "1/7 Check the kit"
need_in_kit 'VERSION' 'IMAGES.txt' 'app/deploy/k8s/kustomization.yaml'
ok "kit: $KIT (IDCP $(tr -d ' \r\n' < "$KIT/VERSION"))    install folder: $INSTALL"

say "2/7 The cluster"
[ -f /etc/rancher/k3s/k3s.yaml ] && export KUBECONFIG=${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}
if command -v kubectl >/dev/null 2>&1 && kubectl get nodes >/dev/null 2>&1; then
  ok "kubectl reaches a cluster already"
else
  need_in_kit 'installers/k3s/k3s' 'installers/k3s/k3s-airgap-images-amd64.tar.zst' 'installers/k3s/install.sh' 'installers/linux/el8/rpms/repodata'
  echo "  no cluster found: installing k3s from the kit"
  need_packages container-selinux policycoreutils-python-utils
  if compgen -G "$K3S/k3s-selinux-*.rpm" >/dev/null; then
    rpm -q k3s-selinux >/dev/null 2>&1 || kit_dnf install -y "$K3S"/k3s-selinux-*.rpm
  else
    note "the kit has no k3s-selinux package: with SELinux in enforcing mode k3s may not start"
  fi
  set_map_count
  if systemctl is-active --quiet firewalld 2>/dev/null; then
    firewall-cmd --quiet --permanent --add-port=6443/tcp
    firewall-cmd --quiet --permanent --zone=trusted --add-source=10.42.0.0/16     # the pods' own network
    firewall-cmd --quiet --permanent --zone=trusted --add-source=10.43.0.0/16     # the services' own network
    firewall-cmd --quiet --permanent --add-port=30080/tcp --add-port=30266/tcp
    firewall-cmd --quiet --reload
    ok "firewall: opened 6443, 30080, 30266 and the cluster's own networks"
  fi
  install -m 755 "$K3S/k3s" /usr/local/bin/k3s
  mkdir -p /var/lib/rancher/k3s/agent/images
  cp "$K3S/k3s-airgap-images-amd64.tar.zst" /var/lib/rancher/k3s/agent/images/
  # the two settings stop k3s's install script from downloading
  INSTALL_K3S_SKIP_DOWNLOAD=true INSTALL_K3S_SKIP_SELINUX_RPM=true sh "$K3S/install.sh"
  export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
  wait_for 180 "the k3s cluster (see: journalctl -u k3s -n 50)" kubectl get nodes
  kubectl wait --for=condition=Ready node --all --timeout=300s
  if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ]; then
    home=$(getent passwd "$SUDO_USER" | cut -d: -f6)
    mkdir -p "$home/.kube" && cp /etc/rancher/k3s/k3s.yaml "$home/.kube/config" && chown -R "$SUDO_USER": "$home/.kube"
    grep -q 'KUBECONFIG=' "$home/.bashrc" 2>/dev/null || echo 'export KUBECONFIG=~/.kube/config' >> "$home/.bashrc"
    ok "user $SUDO_USER can use kubectl (in a new terminal)"
  fi
fi
kubectl get nodes

say "3/7 Give the cluster the images"
if command -v k3s >/dev/null 2>&1 && [ -S /run/k3s/containerd/containerd.sock ]; then
  have=$(k3s ctr images ls -q)
  while read -r file images; do
    all=1
    for image in $images; do echo "$have" | grep -qF "$image" || all=0; done
    if [ $all = 1 ]; then ok "$file: in k3s already"; continue; fi
    f=$(image_file "$file") || fail "the image file $file is missing: copy it (with its .sha256 file) into $(dirname "$KIT")/images (the kit's README.md)"
    if [ -f "$f.sha256" ]; then ( cd "$(dirname "$f")" && sha256sum -c "$file.sha256" --quiet ) || fail "$f is damaged: copy it again"; fi
    echo "  importing $file ..."
    gunzip -c "$f" | k3s ctr images import - >/dev/null
    ok "$file: $images"
  done < <(kit_image_files)
  nodes=$(kubectl get nodes --no-headers | wc -l)
  [ "$nodes" -le 1 ] || note "this cluster has $nodes nodes: import the images on EVERY node (install/kubernetes.md, step 2)"
else
  note "this is not k3s on this machine: the script cannot load the images into your cluster."
  note "Its nodes must hold the images already, or push them to your registry: install/kubernetes.md, step 2"
fi

say "4/7 Copy the project to $APP"
copy_app "$APP"
cd "$APP"

say "5/7 Create the keys (the Kubernetes secret idcp-secrets)"
kubectl get namespace $NS >/dev/null 2>&1 || kubectl create namespace $NS
if kubectl -n $NS get secret idcp-secrets >/dev/null 2>&1; then ok "the secret is there already (kept)"
else
  kubectl -n $NS create secret generic idcp-secrets \
    --from-literal=IDFP_SECRET_KEY="$(new_secret)" \
    --from-literal=IDFP_JWT_SECRET="$(new_secret)" \
    --from-literal=IDFP_WORKER_TOKEN="$(new_secret)" >/dev/null
  ok "three new keys made"
fi
# the Ray dashboard's address as browsers reach it
if grep -q 'IDFP_RAY_DASHBOARD_PUBLIC: http://localhost:30266' deploy/k8s/config.yaml; then
  sed -i "s|IDFP_RAY_DASHBOARD_PUBLIC: http://localhost:30266|IDFP_RAY_DASHBOARD_PUBLIC: http://$(host_name):30266|" deploy/k8s/config.yaml
fi

say "6/7 Start IDCP (the pods need 2 to 5 minutes)"
kubectl apply -k deploy/k8s
for s in mongo minio-cold minio-warm search; do kubectl -n $NS rollout status statefulset/$s --timeout=600s; done
for d in ray-head ray-worker api web; do kubectl -n $NS rollout status deployment/$d --timeout=600s; done
echo "  waiting for the seed (operators, flows, demo data, accounts)..."
kubectl -n $NS wait --for=condition=complete job/seed --timeout=900s \
  || fail "the seed did not finish:  kubectl -n $NS logs job/seed"
ok "seed complete"

say "7/7 Check"
kubectl -n $NS get pods
kubectl -n $NS exec -i deploy/api -- sh -c 'cat > /tmp/idcp-check.mjs' < "$HERE/check.mjs"
kubectl -n $NS exec deploy/api -- node /tmp/idcp-check.mjs http://localhost:8000
if curl -sf -o /dev/null http://127.0.0.1:30080/; then ok "the web app answers on port 30080"
else note "the web app did not answer on this machine's port 30080 (normal if this machine is not a node of the cluster)"
fi

cat <<EOT

IDCP is installed and running.

  Open            http://$(host_name):30080      (any node's address works)
  Sign in         admin / admin1234

Next:
  1. Change the admin password: the round initial at the top right, then Account, then Password.
  2. Keep a copy of the master key somewhere safe, apart from backups:
       kubectl -n $NS get secret idcp-secrets -o jsonpath='{.data.IDFP_SECRET_KEY}' | base64 -d; echo
  3. Everyday commands and problems: install/kubernetes.md, from step 8.
EOT
