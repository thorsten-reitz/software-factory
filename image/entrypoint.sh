#!/usr/bin/env bash
# Startet einen Factory-Job: Repo holen, Branch auschecken, Claude Code mit Playbook laufen lassen.
# Erwartet: REPO, ISSUE, BRANCH, MODEL, WORKFLOW, GH_TOKEN, CLAUDE_CODE_OAUTH_TOKEN (oder ANTHROPIC_API_KEY),
# optional EFFORT (Aufwand für claude --effort: low, medium, high, xhigh, max; leer: Standard von Claude Code),
# FACTORY_LANGUAGE (Projektsprache, BCP 47, Standard de) und /work/prompt.md (vom Runner geschrieben). RESUME=1: Fortsetzung nach dem Nutzungslimit mit demselben
# Arbeitsstand und derselben Claude-Session.
set -euo pipefail
# Fehlermeldungen (git, gh …) ins selbe Log wie die übrigen Ausgaben: Der Runner zeigt dessen Ende,
# wenn der Job abbricht, bevor Claude startet. Claude selbst schreibt weiter nach /work/claude.err.
exec 2>&1

log() { echo "[factory] $*"; }

: "${REPO:?}" "${ISSUE:?}" "${BRANCH:?}"
MODEL="${MODEL:-opus}"
EFFORT="${EFFORT:-}"
# Der Runner prüft den Wert beim Start; hier nur Werte durchlassen, die die CLI kennt
case "$EFFORT" in ""|low|medium|high|xhigh|max) ;; *) log "Ungültiger Aufwand EFFORT=$EFFORT"; exit 1 ;; esac
EFFORT_ARGS=()
if [ -n "$EFFORT" ]; then EFFORT_ARGS=(--effort "$EFFORT"); fi
# Eine Umgebungsvariable hätte bei Claude Code Vorrang vor --effort: nur der Runner bestimmt den Aufwand
unset CLAUDE_CODE_EFFORT_LEVEL
export PHASE="${PHASE:-build}"   # check = prüfen, build = entwickeln, accept = unabhängige Abnahme
WORKFLOW="${WORKFLOW:-starter-kit}"
RESUME="${RESUME:-}"
export FACTORY_LANGUAGE="${FACTORY_LANGUAGE:-de}"   # für factory-report, factory-verify und die Skills
# Version von factory-pipelines für Projekte ohne eigenen Aufruf (Playbook, „Use the templates“). Einzige Quelle:
# conventions/pipelines-version. Fehlt die Datei oder passt sie nicht, bricht der Job hier ab.
FACTORY_PIPELINES_VERSION=$(tr -d '[:space:]' < /factory/conventions/pipelines-version)
[[ "$FACTORY_PIPELINES_VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { log "Ungültige /factory/conventions/pipelines-version: $FACTORY_PIPELINES_VERSION"; exit 1; }
export FACTORY_PIPELINES_VERSION

# Workflow-Skills als Nutzer-Skills bereitstellen (landen nicht im Ziel-Repo)
mkdir -p "$HOME/.claude/skills"
if [ -d "/factory/workflows/$WORKFLOW/skills" ]; then
  cp -r "/factory/workflows/$WORKFLOW/skills/." "$HOME/.claude/skills/"
fi
# The host mounts only this session's native history and checkout.
if [ -n "${FACTORY_SESSION:-}" ]; then
  claude --version | awk 'NR==1 { print $1 }' > /work/cli-version
  trap 'node /usr/local/bin/factory-checkpoint.mjs --observe || true' EXIT
fi
mkdir -p /work/claude-sessions
rm -rf "$HOME/.claude/projects"
ln -s /work/claude-sessions "$HOME/.claude/projects"

factory-git-auth
if [ -n "${FACTORY_GIT_NAME:-}" ] && [ -n "${FACTORY_GIT_EMAIL:-}" ]; then
  git config --global user.name "$FACTORY_GIT_NAME"
  git config --global user.email "$FACTORY_GIT_EMAIL"
else
  GH_LOGIN=$(gh api user --jq .login)
  GH_ID=$(gh api user --jq .id)
  git config --global user.name "$GH_LOGIN (Software Factory)"
  git config --global user.email "${GH_ID}+${GH_LOGIN}@users.noreply.github.com"
fi
git config --global init.defaultBranch main

cd /work
if [ ! -d repo/.git ]; then
  [ "$RESUME" != 1 ] || { log "Missing checkout for resume"; exit 1; }
  log "Klone $REPO"
  gh repo clone "$REPO" repo -- --quiet
fi
cd repo
if [ -n "${FACTORY_GIT_NAME:-}" ]; then
  git remote set-url origin "https://github.com/$REPO.git"
  git config --local user.name "$FACTORY_GIT_NAME"
  git config --local user.email "$FACTORY_GIT_EMAIL"
fi
git fetch --quiet origin
DEFAULT_BRANCH=$(gh repo view "$REPO" --json defaultBranchRef --jq .defaultBranchRef.name)
if [ "$RESUME" = "1" ]; then
  [ "$(git rev-parse --abbrev-ref HEAD)" = "$BRANCH" ] || { log "Wrong resume branch"; exit 1; }
  [ "$(cat /work/cli-version)" = "${RESUME_CLI:?}" ] || { log "Incompatible CLI version"; exit 1; }
  node /usr/local/bin/factory-checkpoint.mjs --verify
  log "Fortsetzung auf dem lokalen Stand von $BRANCH"
else
  if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
    git checkout --quiet -B "$BRANCH" "origin/$BRANCH"
    # Die Abnahme startet immer mit genau dem gepushten Stand, ohne Reste früherer Läufe
    if [ "$PHASE" = "accept" ]; then git reset --quiet --hard "origin/$BRANCH" && git clean -ffdxq; fi
  else
    git checkout --quiet -B "$BRANCH" "origin/$DEFAULT_BRANCH"
  fi
fi

if [ "$PHASE" = accept ] && [ -n "${ACCEPT_HEAD:-}" ]; then
  [ "$(git rev-parse HEAD)" = "$ACCEPT_HEAD" ] && [ "$(git rev-parse "origin/$BRANCH")" = "$ACCEPT_HEAD" ] ||
    { log "Acceptance head changed"; exit 1; }
fi

# Abhängigkeiten installieren (zum Entwickeln und für die Abnahme nötig)
# Re-running repository setup could overwrite the verified interrupted work.
if [ "$RESUME" != "1" ] && [ "$PHASE" != "check" ] && [ -f .factory/setup.json ]; then
  INSTALL=$(jq -r '.install // empty' .factory/setup.json)
  if [ -n "$INSTALL" ]; then
    log "Setup: $INSTALL"
    bash -lc "$INSTALL" > /work/setup.log 2>&1 || log "Setup fehlgeschlagen (siehe /work/setup.log), der Agent kümmert sich"
  fi
fi

export FACTORY_DEFAULT_BRANCH="$DEFAULT_BRANCH"

SESSION_FILE=/work/claude-sessions/.factory-current
RESUME_ARGS=()
PROMPT="$(cat /work/prompt.md)"
if [ "$RESUME" = "1" ]; then
  SID=$(head -c 100 "$SESSION_FILE")
  if [[ "$SID" != "${RESUME_NATIVE:?}" ]] || [[ ! "$SID" =~ ^[a-zA-Z0-9-]+$ ]] || ! compgen -G "/work/claude-sessions/*/$SID.jsonl" >/dev/null; then
    log "Missing native session. Explicit retry required."
    exit 1
  fi
  RESUME_ARGS=(--resume "$SID")
fi

# Git-Hooks der Factory für alle Git-Aufrufe des Agents (Leitplanken beim Commit und Push, /factory/hooks/factory-hook).
# Über die Umgebung statt mit git config: Das gilt vor der Konfiguration des Repos, die z. B. husky bei jedem npm install
# neu setzt. Die eigenen Hooks des Repos ruft factory-hook danach weiter auf. Erst hier, damit Klonen, Checkout und
# Installation oben wie bisher laufen.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/factory/hooks

log "Starte Claude Code ($MODEL${EFFORT:+, Aufwand $EFFORT}, Phase: $PHASE, Workflow: $WORKFLOW) für $REPO#$ISSUE auf $BRANCH"
set +e
claude -p "$PROMPT" "${RESUME_ARGS[@]}" \
  --append-system-prompt-file /factory/playbook.md \
  --add-dir "/factory/workflows/$WORKFLOW" \
  --model "$MODEL" "${EFFORT_ARGS[@]}" \
  --dangerously-skip-permissions \
  --output-format stream-json --verbose \
  > /work/claude.jsonl 2> /work/claude.err
CODE=$?
set -e
# Session-ID für eine mögliche Fortsetzung merken
SID=$(jq -Rr 'fromjson? | select(.type == "system" and .subtype == "init") | .session_id // empty' /work/claude.jsonl 2>/dev/null | head -n 1)
if [ -n "$SID" ]; then echo "$SID" > "$SESSION_FILE"; echo "$SID" > /work/native-id; fi
log "Claude Code beendet mit Exit-Code $CODE"
tail -n 1 /work/claude.jsonl | jq -r '"Ergebnis: " + ((.result // "-") | tostring | .[0:500])' 2>/dev/null || true
exit $CODE
