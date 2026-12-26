#!/usr/bin/env bash
# Bindet ein GitHub-Repo an die Factory an: legt Labels und im Legacy-Modus die GitHub-Umgebungen an,
# trägt das Repo in die Config ein und verknüpft es mit dem GitHub-Board, wenn eins eingetragen ist.
#   ./scripts/add-repo.sh besitzer/repo [--new-board | --environments-only]
# Das Board ist optional (#77): Ohne steht der Status in den Labels und auf der Admin-Seite. --new-board legt eins an
# (braucht den Scope project: gh auth refresh -s project), wenn noch keins eingetragen ist.
# Für jedes weitere Repo einfach erneut ausführen; alle Repos teilen sich ein Board.
#
# Dieselben Schritte startet die Admin-Seite beim Anbinden und bei "Reparieren" (#49), als eigene systemd-Unit.
# Mehrfach ausführen ist sicher: Was schon da ist, bleibt. Ein pausiertes Repo bleibt pausiert.
# Schritte: 1. Labels  2. GitHub-Umgebungen (im App-Modus separat durch einen Menschen)
#           3. Eintrag in der Config  4. Board (optional)
set -euo pipefail
. "$(dirname "$0")/lib/config.sh"
REPO=""; NEW_BOARD_WANTED=0; ENVIRONMENTS_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --new-board) NEW_BOARD_WANTED=1 ;;
    --environments-only) ENVIRONMENTS_ONLY=1 ;;
    -*) echo "Unbekannte Option: $arg"; exit 2 ;;
    *) [ -z "$REPO" ] || { echo "Nur ein Repo angeben."; exit 2; }; REPO="$arg" ;;
  esac
done
[ -n "$REPO" ] || { echo "Aufruf: ./scripts/add-repo.sh besitzer/repo [--new-board | --environments-only]"; exit 2; }
CONF="${FACTORY_CONFIG:-/etc/software-factory/config.json}"
valid_repo "$REPO" || { echo "Ungültiger Repo-Name: $REPO (erwartet: besitzer/repo)"; exit 2; }

# Auch bei manueller Einrichtung keine Richtlinienquelle als Arbeitsrepo verwenden.
if [ -f "$CONF" ] && ! jq -e --arg repo "$REPO" '
  (if has("policySources") then .policySources else {} end)
  | type == "object" and all(.[]; (.repo | ascii_downcase) != ($repo | ascii_downcase))
' "$CONF" >/dev/null 2>&1; then
  echo "Anbindung nicht zulässig. Richtlinienquellen in der Konfiguration prüfen." >&2
  exit 2
fi

APP_MODE=false
if [ "$ENVIRONMENTS_ONLY" = 1 ] && [ "$NEW_BOARD_WANTED" = 1 ]; then
  echo "--environments-only und --new-board können nicht kombiniert werden."; exit 2
fi
if [ "$ENVIRONMENTS_ONLY" = 0 ] && [ -f "$CONF" ]; then
  APP_MODE=$(jq -r --arg owner "${REPO%%/*}" '(.githubApps // {}) | keys | any(ascii_downcase == ($owner | ascii_downcase))' "$CONF")
fi
if [ "$APP_MODE" = true ] && [ "$NEW_BOARD_WANTED" = 1 ]; then
  echo "Das GitHub-Board für eine App-Installation in GitHub anlegen und in config.json eintragen."; exit 2
fi
repo_gh() {
  if [ "$APP_MODE" = true ]; then
    bun run "$(dirname "$0")/../runner/github-cli.ts" "$REPO" "$@"
  else
    gh "$@"
  fi
}
if [ "$ENVIRONMENTS_ONLY" = 0 ]; then
  if [ "$APP_MODE" = true ]; then
    repo_gh >/dev/null
  else
    gh repo view "$REPO" --json name >/dev/null
  fi

  # ---------- 1. Labels ----------

  label() { repo_gh label create "$1" -R "$REPO" --color "$2" --description "$3" --force >/dev/null; echo "  ✓ $1"; }
  echo "Labels in $REPO:"
  label "factory"                "5319E7" "Die Software Factory soll dieses Issue bearbeiten"
  label "factory:new"            "D4C5F9" "Factory: Neu, noch nicht geprüft"
  label "factory:checking"       "BFD4F2" "Factory: prüft Spec bzw. Bug-Beschreibung"
  label "factory:question"       "FBCA04" "Factory: Rückfrage, braucht eine Antwort von dir"
  label "factory:rejected"       "B60205" "Factory: so nicht baubar, Spec überarbeiten"
  label "factory:waiting"        "C5DEF5" "Factory: geprüft, wartet auf noch nicht gemergte Abhängigkeiten"
  label "factory:approved"       "8250DF" "Factory: freigegeben, wartet auf freien Platz"
  label "factory:working"        "F9A03F" "Factory: in Arbeit (Architektur, Umsetzung, Tests)"
  label "factory:accepting"      "1D76DB" "Factory: unabhängige Abnahme läuft"
  label "factory:review"         "E99695" "Factory: PR bereit, du bist dran"
  label "factory:done"           "0E8A16" "Factory: gemergt"
  label "factory:failed"         "D93F0B" "Factory: technisch hängen geblieben"
  label "factory:paused"         "EDEDED" "Factory: Nutzungslimit erreicht, setzt nach dem Reset fort"
  # Betrieb: Alarme (Runner) und Deploy-Fehler (Pipeline). Sie bekommen nie automatisch das Label factory, übergeben wird von Hand.
  label "incident"               "E11D21" "Alarm aus Monitoring oder Watchdog, nie automatisch Aufgabe der Factory"
  label "deploy-failed"          "B60205" "Deploy fehlgeschlagen, von der Pipeline gemeldet"
  # Labels aus der ersten Version entfernen (factory:waiting ist seit dem Status "Wartet" wieder in Gebrauch)
  for old in queued triage investigating implementing verifying pr; do repo_gh label delete "factory:$old" -R "$REPO" --yes >/dev/null 2>&1 || true; done
fi

# ---------- 2. GitHub-Umgebungen ----------
# Für die Pipeline (Betriebskonventionen, Abschnitt 13): Secrets für staging und production gibt es nur in Läufen auf
# dem Standard-Branch, production braucht zusätzlich eine Freigabe. Im App-Modus mit menschlichem Login ausführen.
setup_environments() {
ERR=$(mktemp)
BRANCH=$(gh api "repos/$REPO" --jq .default_branch 2>/dev/null || echo main)
[[ "$BRANCH" =~ ^[A-Za-z0-9._/-]{1,200}$ ]] || BRANCH=main
only_main() { # UMGEBUNG
  local have
  have=$(gh api "repos/$REPO/environments/$1/deployment-branch-policies" --jq '.branch_policies[] | select(.type != "tag") | .name' 2>/dev/null || true)
  grep -qxF "$BRANCH" <<<"$have" || gh api -X POST "repos/$REPO/environments/$1/deployment-branch-policies" -f "name=$BRANCH" -f type=branch >/dev/null
}
environment() { # UMGEBUNG JSON [JSON-ohne-Freigabe] [Hinweis]
  local note="${4:-}"
  if printf '%s' "$2" | gh api -X PUT "repos/$REPO/environments/$1" --input - >/dev/null 2>"$ERR"; then :
  elif [ -n "${3:-}" ] && printf '%s' "$3" | gh api -X PUT "repos/$REPO/environments/$1" --input - >/dev/null 2>>"$ERR"; then
    note=""
    echo "  ! $1 ohne Pflicht-Freigabe angelegt. GitHub erlaubt Freigaben in privaten Repos erst ab GitHub Pro/Team."
    echo "    Bis dahin: production-Deploys nur von Hand starten, Freigabe später unter Settings → Environments setzen."
  else
    echo "  ! Umgebung $1 nicht angelegt: $(tr '\n' ' ' < "$ERR")"; return 0
  fi
  if only_main "$1" 2>>"$ERR"; then echo "  ✓ $1 (nur Branch $BRANCH$note)"
  else echo "  ! $1 angelegt, Branch-Regel $BRANCH fehlt: $(tr '\n' ' ' < "$ERR")"; fi
}
echo "Umgebungen in $REPO:"
BRANCHES='"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}'
environment staging "{$BRANCHES}"
OWNER_TYPE=$(gh api "repos/$REPO" --jq .owner.type)
OWNER_ID=$(gh api "repos/$REPO" --jq .owner.id)
if [ "$OWNER_TYPE" = "User" ]; then
  environment production "{\"reviewers\": [{\"type\": \"User\", \"id\": $OWNER_ID}], \"prevent_self_review\": false, $BRANCHES}" "{$BRANCHES}" ", Freigabe durch ${REPO%%/*}"
else
  environment production "{$BRANCHES}" "" ""
  echo "  ! ${REPO%%/*} ist eine Organisation: Pflicht-Freigabe für production unter Settings → Environments selbst eintragen."
fi
rm -f "$ERR"
}
if [ "$APP_MODE" = false ]; then
  setup_environments
else
  echo "Umgebungen mit einem administrativen GitHub-Login unter Settings → Environments einrichten."
fi
if [ "$ENVIRONMENTS_ONLY" = 1 ]; then exit 0; fi

# ---------- 3. Eintrag in der Config ----------
if [ -f "$CONF" ]; then
  if jq -e --arg r "$REPO" '(.repos // []) | index($r) != null' "$CONF" >/dev/null 2>&1; then
    echo "Steht schon in $CONF."
  else
    config_edit "$CONF" '.repos = ((.repos // []) | map(select(. != "DEIN-GITHUB-NAME/dein-repo")) + [$r] | unique)' --arg r "$REPO"
    echo "In $CONF eingetragen."
  fi
  if jq -e --arg r "$REPO" '(.paused // {}) | has($r)' "$CONF" >/dev/null 2>&1; then
    echo "  ! $REPO ist pausiert: Die Factory startet dort nichts, bis es fortgesetzt wird (Admin-Seite oder ./scripts/repo-control.sh resume $REPO)."
  fi
fi

# Factory-Repo für den Verbesserungs-Lauf: deine eigene Kopie (Fork), aus der dieser Server installiert wurde
if [ "$APP_MODE" = false ] && [ -f "$CONF" ] && jq -e '.factoryRepo == "AUTO"' "$CONF" >/dev/null 2>&1; then
  ORIGIN=$(git -C "$(dirname "$0")/.." remote get-url origin 2>/dev/null | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')
  ME=$(gh api user --jq .login)
  if [ -n "$ORIGIN" ] && [ "${ORIGIN%%/*}" = "$ME" ]; then FR="$ORIGIN"; else FR=""; fi
  config_edit "$CONF" '.factoryRepo = $r' --arg r "$FR"
  if [ -n "$FR" ]; then echo "Verbesserungs-Vorschläge landen in $FR."
  else echo "Hinweis: Für Verbesserungs-Vorschläge brauchst du eine eigene Kopie der Factory (Fork), siehe Anleitung."; fi
fi

# ---------- 4. Board (optional, #77) ----------: Legacy-Anbindung; App-Boards werden vom Runner synchronisiert.
if [ "$APP_MODE" = false ] && [ -f "$CONF" ]; then
  if ! jq -e '(.project.number | type) == "number" and .project.owner != "DEIN-GITHUB-NAME"' "$CONF" >/dev/null 2>&1; then
    if [ "$NEW_BOARD_WANTED" = 1 ]; then
      OWNER="${REPO%%/*}"
      echo "Lege ein Board an ($OWNER):"
      NR=$(gh project create --owner "$OWNER" --title "Software Factory" --format json --jq .number) \
        || { echo "Board konnte nicht angelegt werden. Fehlt die Berechtigung? → gh auth refresh -s project"; exit 1; }
      config_edit "$CONF" '.project = {owner: $o, number: $n}' --arg o "$OWNER" --argjson n "$NR"
      echo "  ✓ Board $NR angelegt und in $CONF eingetragen (der Runner richtet die Spalten beim nächsten Durchlauf ein)"
    else
      echo "Kein GitHub-Board eingetragen: Der Status steht in den Labels und auf der Admin-Seite (Board anlegen: --new-board)."
    fi
  fi
  if jq -e '(.project.number | type) == "number" and .project.owner != "DEIN-GITHUB-NAME"' "$CONF" >/dev/null 2>&1; then
    OWNER=$(jq -r '.project.owner' "$CONF"); NR=$(jq -r '.project.number' "$CONF")
    if gh project link "$NR" --owner "$OWNER" --repo "$REPO" >/dev/null 2>&1; then echo "Mit Board $OWNER/$NR verknüpft."
    else echo "  ! Board $OWNER/$NR nicht erreichbar oder nicht verknüpfbar (Scope project?). Die Factory arbeitet ohne Board weiter."; fi
    URL=$(gh project view "$NR" --owner "$OWNER" --format json --jq .url 2>/dev/null || true)
    [ -n "$URL" ] && echo "Board: $URL"
  fi
fi

echo "Fertig. Die Factory übernimmt Issues mit Label 'factory' in $REPO ab der nächsten Minute."
