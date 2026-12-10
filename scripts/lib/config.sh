# Software Factory – gemeinsamer Schreibweg für config.json (#49). Wird mit `source` geladen, nicht ausgeführt.
#
# Alle Skripte, die /etc/software-factory/config.json ändern (add-repo.sh, repo-control.sh, enable-operations.sh,
# setup.sh), schreiben nur über config_edit:
#   - ein jq-Filter ändert gezielt Felder; alle anderen Schlüssel bleiben, auch unbekannte;
#   - das Ergebnis wird geprüft (gültiges JSON-Objekt) und als Datei im selben Ordner geschrieben, mit den Rechten
#     der alten Datei, und dann per mv ersetzt: Leser (Runner, Admin-Seite) sehen immer die alte oder die neue Datei;
#   - ein Lock (flock auf <config>.lock) verhindert, dass zwei Skripte gleichzeitig schreiben und eins das andere
#     überschreibt (Admin-Seite und SSH zur selben Zeit).
#
#   config_edit DATEI JQ-FILTER [jq-Argumente …]     z. B. config_edit "$CONF" '.repos += [$r]' --arg r "$REPO"

# Name eines Repos: besitzer/name, nur diese Zeichen (wie REPO_NAME in runner/config.ts)
REPO_PATTERN='^[A-Za-z0-9][A-Za-z0-9_-]{0,38}/[A-Za-z0-9._-]{1,100}$'
valid_repo() {
  [[ "$1" =~ $REPO_PATTERN ]] && [ "${1#*/}" != "." ] && [ "${1#*/}" != ".." ]
}
# GitHub-Login (für "pausiert von")
valid_login() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$ ]]
}

config_edit() {
  local file="$1" filter="$2"; shift 2
  [ -f "$file" ] || { echo "Konfiguration $file fehlt" >&2; return 1; }
  local dir tmp rc=0
  dir=$(dirname "$file")
  (
    if command -v flock >/dev/null 2>&1; then
      exec 9>"$file.lock"
      flock -w 60 9 || { echo "Konfiguration $file ist gesperrt (anderes Skript schreibt gerade)" >&2; exit 1; }
    fi
    tmp=$(mktemp "$dir/.config.json.XXXXXX") || exit 1
    trap 'rm -f "$tmp"' EXIT
    jq "$@" "$filter" "$file" > "$tmp" || { echo "jq: Änderung an $file nicht möglich" >&2; exit 1; }
    jq -e 'type == "object"' "$tmp" >/dev/null || { echo "Ergebnis ist kein JSON-Objekt, $file bleibt unverändert" >&2; exit 1; }
    chmod --reference="$file" "$tmp" 2>/dev/null || chmod 600 "$tmp"
    chown --reference="$file" "$tmp" 2>/dev/null || true
    mv -f "$tmp" "$file"
    trap - EXIT
  ) || rc=$?
  return $rc
}
