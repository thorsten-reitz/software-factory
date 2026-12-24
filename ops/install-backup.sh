#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(pwd)
cat > /usr/local/bin/factory-backup <<EOF
#!/bin/sh
umask 077
export FACTORY_ARCHIVE_RECIPIENT=/etc/software-factory/credentials/recipient.pem
export FACTORY_ARCHIVE_SIGNING_KEY=/etc/software-factory/credentials/signing.pem
if [ "\$1" = run ]; then
  exec flock -n /run/software-factory-backup.lock /root/.bun/bin/bun "$root/scripts/factory-backup.ts" "\$@"
fi
# Do not race a running pass during a release or cutover.
if [ "\$1" = release ] || [ "\$1" = restore ] || [ "\$1" = rollback ]; then
  exec flock -w 3600 /run/software-factory-backup.lock /root/.bun/bin/bun "$root/scripts/factory-backup.ts" "\$@"
fi
exec /root/.bun/bin/bun "$root/scripts/factory-backup.ts" "\$@"
EOF
chmod 700 /usr/local/bin/factory-backup
# Installed on both hosts, including via factory-rollout. Handover takes its own backup lock for the final pass.
cat > /usr/local/bin/factory-migrate <<EOF
#!/bin/sh
umask 077
export FACTORY_ARCHIVE_RECIPIENT=/etc/software-factory/credentials/recipient.pem
export FACTORY_ARCHIVE_SIGNING_KEY=/etc/software-factory/credentials/signing.pem
exec flock -n /run/software-factory-migrate.lock /root/.bun/bin/bun "$root/scripts/factory-migrate.ts" "\$@"
EOF
chmod 700 /usr/local/bin/factory-migrate
for ext in service timer; do
  sed "s#/opt/software-factory#$root#g" "deploy/software-factory-backup.$ext" > "/etc/systemd/system/software-factory-backup.$ext"
done
systemctl daemon-reload
if [ "${1:-}" = --recovery ]; then
  systemctl disable software-factory-backup.timer
elif jq -e '.backup.enabled == true' /etc/software-factory/config.json >/dev/null; then
  systemctl enable --now software-factory-backup.timer
else
  systemctl disable --now software-factory-backup.timer
fi
