#!/usr/bin/env bash
# Alle Befehle factory-* nach /usr/local/bin schreiben. Als root, mehrfach ausführen ist ok.
#
# Aufgerufen von setup.sh und von "ops/admin/admin.sh refresh". Über refresh läuft es bei jedem Rollout, und zwar in der
# Fassung der neuen Version: Den Aufruf enthalten alle bisherigen Rollout-Skripte, auch das erste factory-rollout, das
# nur main holte und sich nie selbst ersetzt hat. ops/rollout.sh selbst ist da noch die Fassung der alten Version.
set -euo pipefail
FACTORY_DIR=$(cd "$(dirname "$0")/.." && pwd)
BIN=${FACTORY_BIN_DIR:-/usr/local/bin}
BUN=/root/.bun/bin/bun

TMP=""
trap 'rm -f "$TMP"' EXIT
# Ersetzt die Datei als Ganzes: Ein gerade laufendes Skript (das alte factory-rollout) liest seine bisherige Fassung zu Ende.
install_command() { # NAME MODUS INHALT
  TMP=$(mktemp "$BIN/.$1.XXXXXX")
  printf '%s\n' "$3" > "$TMP"
  chmod "$2" "$TMP"
  mv -f "$TMP" "$BIN/$1"
}
wrapper() { # NAME MODUS BEFEHL
  install_command "$1" "$2" "$(printf '#!/bin/sh\nexec %s "$@"' "$3")"
}

wrapper factory-stats 755 "$BUN $FACTORY_DIR/scripts/factory-stats.ts"
# Private Sitzungsdaten: nur root
wrapper factory-sessions 700 "$BUN $FACTORY_DIR/scripts/factory-sessions.ts"
# Umzug auf beiden Servern, auch nach einem Rollout. Der abschließende Backup-Lauf sperrt sich zusätzlich selbst.
install_command factory-migrate 700 "$(cat <<EOT
#!/bin/sh
umask 077
export FACTORY_ARCHIVE_RECIPIENT=/etc/software-factory/credentials/recipient.pem
export FACTORY_ARCHIVE_SIGNING_KEY=/etc/software-factory/credentials/signing.pem
exec flock -n /run/software-factory-migrate.lock $BUN "$FACTORY_DIR/scripts/factory-migrate.ts" "\$@"
EOT
)"
wrapper factory-obs 755 "$FACTORY_DIR/ops/observability/obs.sh"
wrapper factory-admin 755 "$FACTORY_DIR/ops/admin/admin.sh"
# Version wechseln: neueste Veröffentlichung, eine bestimmte, die vorige oder main. Immer das Skript des ausgecheckten Stands
wrapper factory-rollout 755 "$FACTORY_DIR/ops/rollout.sh"
install_command factory-improve 755 "$(cat <<'EOT'
#!/bin/sh
# Verbesserungs-Lauf anstoßen: Der Runner startet ihn beim nächsten Durchlauf (innerhalb einer Minute).
touch /var/lib/software-factory/improve-requested && echo "Verbesserungs-Lauf angefordert. Fortschritt: journalctl -u software-factory -f"
EOT
)"
echo "  ✓ Befehle factory-* in $BIN"

# factory-backup samt Dienst und Timer
if [ "${1:-}" = --recovery ]; then
  bash "$FACTORY_DIR/ops/install-backup.sh" --recovery
else
  bash "$FACTORY_DIR/ops/install-backup.sh" || echo "Check backup installation" >&2
fi
