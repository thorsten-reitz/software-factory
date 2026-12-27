#!/usr/bin/env bash
# Pausiert, setzt fort oder hängt ein angebundenes Repo ab (#49). Startet die Admin-Seite als eigene systemd-Unit,
# geht aber auch von Hand auf dem Server:
#   ./scripts/repo-control.sh pause  besitzer/repo [login]
#   ./scripts/repo-control.sh resume besitzer/repo
#   ./scripts/repo-control.sh detach besitzer/repo
#
# pause:  Eintrag in config.json → paused (mit Login und Zeit). Der Runner liest die Config bei jedem Durchlauf: Laufende
#         Arbeit endet, Neues startet für das Repo nicht (keine Läufe, kein Rebase oder Update im Review, keine Triage).
# resume: Eintrag entfernen; die wartenden Issues starten beim nächsten Durchlauf.
# detach: Repo aus repos (und paused) entfernen. Abgewiesen, solange ein Lauf des Repos aktiv ist. Seine Vorschauen
#         beendet der Runner beim nächsten Durchlauf. Labels, Issues, Board-Einträge und GitHub-Umgebungen bleiben:
#         Erneutes Anbinden (add-repo.sh) macht dort weiter.
set -euo pipefail
. "$(dirname "$0")/lib/config.sh"
CONF="${FACTORY_CONFIG:-/etc/software-factory/config.json}"
ACTION="${1:-}"; REPO="${2:-}"; BY="${3:-}"
case "$ACTION" in pause|resume|detach) ;; *) echo "Aufruf: ./scripts/repo-control.sh pause|resume|detach besitzer/repo [login]"; exit 2 ;; esac
valid_repo "$REPO" || { echo "Ungültiger Repo-Name: $REPO (erwartet: besitzer/repo)"; exit 2; }
[ -z "$BY" ] || valid_login "$BY" || { echo "Ungültiger Login: $BY"; exit 2; }
[ -n "$BY" ] || BY="${SUDO_USER:-$(id -un)}"
[ -f "$CONF" ] || { echo "Konfiguration $CONF fehlt"; exit 1; }
jq -e --arg r "$REPO" '(.repos // []) | index($r) != null' "$CONF" >/dev/null || { echo "$REPO ist nicht angebunden (repos in $CONF)."; exit 1; }

case "$ACTION" in
  pause)
    if jq -e --arg r "$REPO" '(.paused // {}) | has($r)' "$CONF" >/dev/null; then
      echo "$REPO ist schon pausiert."; exit 0
    fi
    config_edit "$CONF" '.paused = ((.paused // {}) + {($r): {by: $by, at: $at}})' \
      --arg r "$REPO" --arg by "$BY" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "✓ $REPO pausiert. Laufende Arbeit endet normal; Neues startet erst nach dem Fortsetzen."
    ;;
  resume)
    if ! jq -e --arg r "$REPO" '(.paused // {}) | has($r)' "$CONF" >/dev/null; then
      echo "$REPO ist nicht pausiert."; exit 0
    fi
    config_edit "$CONF" '.paused = ((.paused // {}) | del(.[$r])) | if .paused == {} then del(.paused) else . end' --arg r "$REPO"
    echo "✓ $REPO fortgesetzt. Wartende Issues starten beim nächsten Durchlauf des Runners."
    ;;
  detach)
    # Läuft gerade ein Lauf dieses Repos (Issue oder Triage)? Dann nicht abhängen.
    if command -v docker >/dev/null 2>&1; then
      ACTIVE=$(docker ps --filter "label=sf.repo=$REPO" --format '{{.Names}} {{.Label "sf.preview"}}' | awk '$2 != "1" {print $1}')
      if [ -n "$ACTIVE" ]; then
        echo "Abgewiesen: Lauf aktiv in $REPO ($(echo "$ACTIVE" | tr '\n' ' ')). Erst pausieren und das Ende abwarten."
        exit 3
      fi
    fi
    config_edit "$CONF" '.repos = ((.repos // []) | map(select(. != $r)))
      | .paused = ((.paused // {}) | del(.[$r])) | if .paused == {} then del(.paused) else . end' --arg r "$REPO"
    echo "✓ $REPO abgehängt. Der Runner beendet seine Vorschauen beim nächsten Durchlauf."
    echo "  Labels, Issues, Board-Einträge und GitHub-Umgebungen bleiben; ./scripts/add-repo.sh $REPO bindet es wieder an."
    MAPPED=$(jq -r --arg r "$REPO" '(.incidents.projects // {}) | to_entries[] | select(.value == $r) | .key' "$CONF")
    if [ -n "$MAPPED" ]; then
      echo "  ! incidents.projects ordnet noch zu: $(echo "$MAPPED" | tr '\n' ' ')→ $REPO. Alarme dieser Projekte öffnen weiter Issues dort;"
      echo "    Zuordnung in $CONF entfernen, wenn das nicht mehr gewünscht ist."
    fi
    # Der Workspace zeigt nichts mehr an, solange seine Map ein abgehängtes Repo nennt (docs/workspace-map.md)
    MAP="$(jq -r '.dataDir // "/var/lib/software-factory"' "$CONF")/workspace-map/active.json"
    if [ -f "$MAP" ] && jq -e --arg r "$REPO" '[.map.projects[]?.repositories[]? | ascii_downcase] | index($r | ascii_downcase) != null' "$MAP" >/dev/null 2>&1; then
      echo "  ! Die Workspace-Map nennt $REPO noch. Der Workspace bleibt zu, bis eine Map ohne das Repo aktiviert ist"
      echo "    (factory-admin workspace inspect). Läufe der anderen Repos sind nicht betroffen."
    fi
    ;;
esac
