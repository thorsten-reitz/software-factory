#!/bin/sh
# Install as a fixed, root-owned sudo command. Never grant sudo for Bun.
set -eu
cd /opt/software-factory
exec /usr/bin/env -i HOME=/root PATH=/usr/bin:/bin SUDO_USER="${SUDO_USER:?}" SUDO_UID="${SUDO_UID:?}" \
  /root/.bun/bin/bun run --no-env-file /opt/software-factory/scripts/workbench-owner.ts "$@"
