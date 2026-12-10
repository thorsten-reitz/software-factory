# Gemeinsame Funktionen für Veröffentlichungen der Factory (#69). Wird von setup.sh und ops/rollout.sh eingebunden.
# Erwartet FACTORY_DIR (Ordner der Factory) und CONFIG (Pfad der config.json).
#
# Eine Veröffentlichung ist ein Tag vX.Y.Z auf origin. Den Tag legt nur der Workflow "release" an, und erst nachdem
# die Tests grün sind und das Job-Image als <registry-image>:vX.Y.Z veröffentlicht ist. Die neueste Veröffentlichung
# ist der höchste solche Tag.
#
# Stand auf dem Server: Branch factory-release auf dem Tag. Sein Upstream ist der Tag selbst, damit die Prüfung
# "hinter dem Upstream" des Runners 0 ergibt statt eines Fehlers bei losgelöstem HEAD. Das Image aus der Registry
# bekommt zusätzlich den Namen aus config.json → image (Standard software-factory-job:latest); den nutzt der Runner.
# Projekt-Images (.factory/Dockerfile) tragen die ID dieses Images im Tag und werden darum nach einem Wechsel neu gebaut.

RELEASE_TAG_RE='^v[0-9]+\.[0-9]+\.[0-9]+$'
RELEASE_BRANCH=factory-release

conf_value() { jq -r "$1 // empty" "$CONFIG" 2>/dev/null || true; }
data_dir() { local d; d=$(conf_value '.dataDir'); echo "${d:-/var/lib/software-factory}"; }
# Name des Job-Images, mit dem der Runner arbeitet
local_image() { local i; i=$(conf_value '.image'); echo "${i:-software-factory-job:latest}"; }
# Datei mit dem installierten Stand: {mode, version, previous, commit, at}. Liest die Admin-Seite.
release_state() { echo "$(data_dir)/release.json"; }

# GitHub-Repo der Factory (owner/repo) aus der URL von origin; Fehler, wenn origin nicht auf GitHub liegt
origin_repo() {
  local url repo
  url=$(git -C "$FACTORY_DIR" remote get-url origin 2>/dev/null || true)
  repo=$(printf '%s' "$url" | sed -E 's#^(https?://|ssh://)?([^@/]+@)?github\.com[:/]##; s#\.git$##; s#/+$##')
  [[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || return 1
  echo "$repo"
}

# Image in der Registry ohne Tag: config.json → releaseImage, sonst ghcr.io/<owner>/<repo>/job (wie im Workflow release)
registry_image() {
  local i repo
  i=$(conf_value '.releaseImage')
  if [ -n "$i" ]; then echo "$i"; return; fi
  repo=$(origin_repo) || return 1
  echo "ghcr.io/$(printf '%s' "$repo" | tr '[:upper:]' '[:lower:]')/job"
}

is_release_tag() { [[ "${1:-}" =~ $RELEASE_TAG_RE ]]; }

# Tags von origin holen. Ohne Netz bleibt es bei den bekannten.
fetch_releases() { git -C "$FACTORY_DIR" fetch --quiet --tags origin 2>/dev/null; }

# Höchster Tag vX.Y.Z, leer wenn es keinen gibt
newest_release() { git -C "$FACTORY_DIR" tag -l 'v*' | grep -E "$RELEASE_TAG_RE" | sort -V | tail -1 || true; }

# Veröffentlichung, auf der der ausgecheckte Stand steht (leer, wenn keine)
release_at_head() { git -C "$FACTORY_DIR" tag --points-at HEAD -l 'v*' | grep -E "$RELEASE_TAG_RE" | sort -V | tail -1 || true; }

release_exists() { git -C "$FACTORY_DIR" rev-parse -q --verify "refs/tags/$1^{commit}" >/dev/null; }

# Code der Veröffentlichung auschecken (Branch factory-release, Upstream = Tag)
checkout_release() {
  git -C "$FACTORY_DIR" checkout -q -B "$RELEASE_BRANCH" "refs/tags/$1"
  git -C "$FACTORY_DIR" config "branch.$RELEASE_BRANCH.remote" .
  git -C "$FACTORY_DIR" config "branch.$RELEASE_BRANCH.merge" "refs/tags/$1"
}

# Image der Veröffentlichung bereitstellen: liegt es schon da (Weg zurück), wird nichts geladen
fetch_image() {
  local img; img="$(registry_image):$1"
  if docker image inspect "$img" >/dev/null 2>&1; then echo "  ✓ $img liegt schon auf dem Server"; return 0; fi
  docker pull -q "$img" >/dev/null && echo "  ✓ $img geladen"
}

# Das Image der Veröffentlichung unter dem Namen aus der Config bereitstellen
use_image() {
  docker tag "$(registry_image):$1" "$(local_image)"
  echo "  ✓ $(local_image) = $(registry_image):$1"
}

build_image() {
  docker build -q -t "$(local_image)" -f "$FACTORY_DIR/image/Dockerfile" "$FACTORY_DIR" >/dev/null
  echo "  ✓ $(local_image) auf dem Server gebaut"
}

# Images der Registry auf dem Server: nur die laufende und die vorige Version bleiben (für den Weg zurück)
prune_release_images() { # BEHALTEN...
  local reg tag keep
  reg=$(registry_image) || return 0
  for tag in $(docker image ls "$reg" --format '{{.Tag}}' 2>/dev/null); do
    keep=""
    for k in "$@"; do [ "$tag" = "$k" ] && keep=1; done
    [ -n "$keep" ] && continue
    if docker image rm "$reg:$tag" >/dev/null 2>&1; then echo "  Altes Image entfernt: $reg:$tag"; fi
  done
}

state_value() { jq -r "$1 // empty" "$(release_state)" 2>/dev/null || true; }

# Vorige Version nach einem Wechsel auf NEW: die Veröffentlichung, die bisher lief. Lief zuletzt main, bleibt die
# bisher gemerkte. Läuft NEW schon (Rollout derselben Version), bleibt die bisher gemerkte ebenfalls.
previous_after() { # NEW
  local mode version prev cand
  mode=$(state_value '.mode'); version=$(state_value '.version'); prev=$(state_value '.previous')
  cand=$prev
  if [ "$mode" = release ] && is_release_tag "$version"; then cand=$version; fi
  if [ "$cand" = "${1:-}" ]; then cand=$prev; fi
  if [ "$cand" = "${1:-}" ] || ! is_release_tag "$cand"; then cand=""; fi
  echo "$cand"
}

write_state() { # MODE VERSION PREVIOUS
  local file tmp
  file=$(release_state)
  install -d "$(dirname "$file")"
  tmp=$(mktemp "$file.XXXXXX")
  jq -n --arg mode "$1" --arg version "$2" --arg previous "$3" \
    --arg commit "$(git -C "$FACTORY_DIR" rev-parse --short HEAD)" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{mode: $mode, version: (if $version == "" then null else $version end),
      previous: (if $previous == "" then null else $previous end), commit: $commit, at: $at}' > "$tmp"
  chmod 644 "$tmp" && mv "$tmp" "$file"
}

# Befehl factory-rollout (zeigt immer auf das Skript des ausgecheckten Stands)
install_rollout_command() {
  printf '#!/bin/sh\nexec %s/ops/rollout.sh "$@"\n' "$FACTORY_DIR" > /usr/local/bin/factory-rollout
  chmod +x /usr/local/bin/factory-rollout
}
