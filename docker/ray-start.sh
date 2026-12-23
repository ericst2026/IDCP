#!/bin/bash
# Starts Ray in an IDCP Ray image (docker/ray.Dockerfile): one image for the head and the workers.
#
#   RAY_ROLE      head or worker. Empty: worker when RAY_ADDRESS is set, else head.
#   worker:  RAY_ADDRESS   the head, host:port (default ray-head:6379)
#            NUM_CPUS      how many steps this worker runs at once (default 4)
#            NUM_GPUS      GPUs offered to Ray (default: the GPUs the container sees)
#   head:    NUM_CPUS / NUM_GPUS  what it offers for work (default 0: it only coordinates; run drivers live here)
#            6379: the port workers join on, 8265: dashboard and Jobs API
#   both:    NODE_IP       this machine's own address, when Ray cannot find it itself (several network cards,
#                          Kubernetes: the pod's)
# Anything given after the image name replaces this script (docker run ... idcp-ray:<version> <command>).
set -e
role=${RAY_ROLE:-}
if [ -z "$role" ]; then
  if [ -n "${RAY_ADDRESS:-}" ]; then role=worker; else role=head; fi
fi
case "$role" in
  head)
    # (RAY_ADDRESS would make "ray start --head" look for another head: not for the head itself)
    unset RAY_ADDRESS
    exec ray start --head --num-cpus="${NUM_CPUS:-0}" --num-gpus="${NUM_GPUS:-0}" --port=6379 \
      --dashboard-host=0.0.0.0 --dashboard-port=8265 ${NODE_IP:+--node-ip-address=$NODE_IP} --block ;;
  worker)
    exec ray start --address="${RAY_ADDRESS:-ray-head:6379}" --num-cpus="${NUM_CPUS:-4}" \
      ${NUM_GPUS:+--num-gpus=$NUM_GPUS} ${NODE_IP:+--node-ip-address=$NODE_IP} --block ;;
  *)
    echo "RAY_ROLE must be head or worker (it is: $role)" >&2; exit 2 ;;
esac
