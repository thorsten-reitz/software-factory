#!/usr/bin/env bash
# Triage-Lauf (#79): schätzt Abhängigkeits-Updates ein (Dependabot, Renovate) und schreibt nur /work/verdict.json.
# Erwartet: REPO, MODEL, optional EFFORT und FACTORY_LANGUAGE, CLAUDE_CODE_OAUTH_TOKEN (oder ANTHROPIC_API_KEY).
# Der Runner gibt keinen GitHub-Token und kein anderes Geheimnis mit. /input (nur lesend) enthält prompt.md und je PR
# pr.json, diff.patch, checks.json, ggf. failing-checks.log und repo/ (Stand des PRs, ohne .git).
# Claude Code läuft hier ohne Bash und ohne Bearbeiten: Der Agent kann nichts installieren, bauen, testen oder ausführen,
# nur lesen, im Web nachlesen und die Urteilsdatei schreiben. Den Kommentar im PR schreibt der Runner nach der Prüfung.
set -euo pipefail
exec 2>&1

log() { echo "[triage] $*"; }

: "${REPO:?}"
MODEL="${MODEL:-opus}"
EFFORT="${EFFORT:-}"
case "$EFFORT" in ""|low|medium|high|xhigh|max) ;; *) log "Ungültiger Aufwand EFFORT=$EFFORT"; exit 1 ;; esac
EFFORT_ARGS=()
if [ -n "$EFFORT" ]; then EFFORT_ARGS=(--effort "$EFFORT"); fi
unset CLAUDE_CODE_EFFORT_LEVEL GH_TOKEN GITHUB_TOKEN
export FACTORY_LANGUAGE="${FACTORY_LANGUAGE:-de}"
[ -f /input/prompt.md ] || { log "/input/prompt.md fehlt"; exit 1; }

# Nur diese Werkzeuge. Bash, Bearbeiten und Unteragenten sind zusätzlich ausdrücklich verboten.
TOOLS_ALLOWED="Read,Glob,Grep,WebFetch,WebSearch,Write"
TOOLS_DENIED="Bash,Edit,NotebookEdit,Task"

cd /work
rm -f /work/verdict.json
log "Starte Claude Code ($MODEL${EFFORT:+, Aufwand $EFFORT}) für die Triage in $REPO"
set +e
claude -p "$(cat /input/prompt.md)" \
  --append-system-prompt-file /factory/triage.md \
  --add-dir /input \
  --model "$MODEL" "${EFFORT_ARGS[@]}" \
  --allowedTools "$TOOLS_ALLOWED" \
  --disallowedTools "$TOOLS_DENIED" \
  --output-format stream-json --verbose \
  > /work/claude.jsonl 2> /work/claude.err
CODE=$?
set -e
log "Claude Code beendet mit Exit-Code $CODE"
tail -n 1 /work/claude.jsonl | jq -r '"Ergebnis: " + ((.result // "-") | tostring | .[0:500])' 2>/dev/null || true
exit $CODE
