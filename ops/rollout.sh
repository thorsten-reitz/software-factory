#!/usr/bin/env bash
# factory-rollout: die Factory auf eine Version bringen (#69). Als root, auch über die Admin-Seite (eigene systemd-Unit).
#
#   factory-rollout              neueste Veröffentlichung (gibt es noch keine: main, wie mit --main)
#   factory-rollout vX.Y.Z       genau diese Version, auch eine ältere (Weg zurück)
#   factory-rollout --previous   die Version, die vor der jetzigen lief (Admin-Seite: "Zurück zur vorigen Version")
#   factory-rollout --main       wie früher: main holen und das Job-Image auf dem Server bauen
#                                (Entwicklung, Server ohne Zugang zur Registry)
#   factory-rollout --status     installierter Stand, vorige Version, neueste Veröffentlichung, Images
#   … --force                    auf eine ältere Version zurück, obwohl Läufe aktiv sind (ihre Meldungen können verloren gehen)
#
# Eine Version: erst das Job-Image laden (fehlt es, bleibt alles, wie es ist), dann den Code auschecken, das Image
# unter dem Namen aus der Config bereitstellen, Units aktualisieren, Runner und Admin-Seite neu starten. Gebaut wird
# dabei nichts; Projekt-Images (.factory/Dockerfile) baut der Runner beim nächsten Lauf auf dem neuen Image neu.
# Das Image der vorigen Version bleibt bis zum nächsten Rollout auf dem Server, für den Weg zurück.
# Aktive Agent-Läufe laufen beim Neustart in ihren Containern weiter, und eine neuere Version übernimmt sie. Eine ältere
# kennt neue Meldungen und Zustände nicht: Der Weg zurück ist darum abgewiesen, solange Läufe aktiv sind (--force).
set -Eeuo pipefail

die() { echo "Fehler: $*" >&2; exit 1; }
say() { printf "\n\033[1m▶ %s\033[0m\n" "$*"; }

DIR=$(cd "$(dirname "$0")" && pwd)
FACTORY_DIR=$(cd "$DIR/.." && pwd)
CONFIG=${FACTORY_CONFIG:-/etc/software-factory/config.json}
# shellcheck source=ops/release-lib.sh
. "$DIR/release-lib.sh"

usage() { sed -n '2,16p' "$0"; }

# Tags > LOW bis einschließlich HIGH, aufsteigend
tags_between() {
  local t on=""
  for t in $(git -C "$FACTORY_DIR" tag -l 'v*' | grep -E "$RELEASE_TAG_RE" | sort -V); do
    if [ -n "$on" ]; then echo "$t"; fi
    if [ "$t" = "$1" ]; then on=1; fi
    if [ "$t" = "$2" ]; then break; fi
  done
}

# Beim Weg zurück: Abschnitte "Not reversible" der Versionen, die zurückgenommen werden (nur Hinweis, braucht gh)
warn_not_reversible() { # VON NACH
  is_release_tag "$1" && is_release_tag "$2" || return 0
  local repo t body
  repo=$(origin_repo) || return 0
  for t in $(tags_between "$2" "$1"); do
    body=$(gh release view "$t" -R "$repo" --json body --jq .body 2>/dev/null) || continue
    if printf '%s\n' "$body" | grep -qiE '^#{1,6}[[:space:]]*not reversible'; then
      echo "  ! $t ist als nicht umkehrbar markiert:"
      printf '%s\n' "$body" | awk '{ l = tolower($0) } l ~ /^#+[ \t]*not reversible/ { on = 1; next } on && /^#+[ \t]/ { on = 0 } on { print "    " $0 }'
    fi
  done
}

# Aktive Läufe: Issues, Triage und Verbesserungslauf, ohne Vorschauen
active_runs() {
  local l
  for l in software-factory=1 sf.triage=1 sf.improve=1; do docker ps --filter "label=$l" --format '{{.Names}}'; done | sort -u
}

# Liegt NACH vor VON? Von main aus ist jede Veröffentlichung ein Weg zurück.
is_way_back() { # VON NACH
  is_release_tag "$1" || return 0
  [ "$1" != "$2" ] && [ "$(printf '%s\n' "$1" "$2" | sort -V | head -1)" = "$2" ]
}

check_active_runs() { # VON NACH FORCE
  local runs
  runs=$(active_runs) || die "Aktive Läufe nicht feststellbar (docker ps). Nichts geändert."
  [ -n "$runs" ] || return 0
  if [ -z "$3" ] && is_way_back "$1" "$2"; then
    die "$2 ist älter als $1, und es laufen noch: $(echo "$runs" | tr '\n' ' '). Nichts geändert.
  Erst neue Starts pausieren und das Ende der Läufe abwarten, oder mit --force zurückgehen: Dann kann ihr Ergebnis verloren gehen."
  fi
  echo "  Diese Läufe gehen beim Neustart weiter: $(echo "$runs" | tr '\n' ' ')"
}

restart_all() {
  say "Units aktualisieren, Runner und Admin-Seite neu starten"
  sed "s#/opt/software-factory#$FACTORY_DIR#g" "$FACTORY_DIR/deploy/software-factory.service" > /etc/systemd/system/software-factory.service
  # Weg zurück auf eine Version vor ops/install-commands.sh: Deren refresh kennt den Backup-Dienst nicht
  if [ ! -f "$FACTORY_DIR/ops/install-commands.sh" ]; then
    if [ -f "$FACTORY_DIR/ops/install-backup.sh" ]; then
      bash "$FACTORY_DIR/ops/install-backup.sh" || echo "Check backup installation" >&2
    else
      systemctl disable --now software-factory-backup.timer 2>/dev/null || true
    fi
  fi
  systemctl daemon-reload
  systemctl restart software-factory
  # Befehle factory-* und Backup-Dienst, dazu die Admin-Seite (nur wenn eingerichtet): Dienst, oauth2-proxy und Caddy-Site
  "$FACTORY_DIR/ops/admin/admin.sh" refresh || echo "Admin-Seite nicht aktualisiert, Details oben (factory-admin install)"
}

show_status() {
  local reg
  reg=$(registry_image 2>/dev/null || echo "unbekannt (origin nicht auf GitHub, releaseImage in config.json setzen)")
  fetch_releases || true
  echo "Installiert:      $(state_value '.mode' || true) $(state_value '.version') (Commit $(git -C "$FACTORY_DIR" rev-parse --short HEAD))"
  echo "Vorige Version:   $(state_value '.previous')"
  echo "Neueste Version:  $(newest_release)"
  echo "Registry-Image:   $reg"
  echo "Job-Image:        $(local_image) $(docker image inspect "$(local_image)" --format '{{.Id}} {{.Created}}' 2>/dev/null || echo fehlt)"
  docker image ls "$reg" 2>/dev/null || true
}

rollout_main() {
  local prev
  say "Factory auf main (Job-Image wird auf dem Server gebaut)"
  if [ "$(git -C "$FACTORY_DIR" rev-parse --abbrev-ref HEAD)" != main ]; then git -C "$FACTORY_DIR" checkout -q main; fi
  git -C "$FACTORY_DIR" pull --ff-only
  build_image
  prev=$(previous_after "")
  write_state main "" "$prev"
  restart_all
  echo "Factory aktualisiert: main, $(git -C "$FACTORY_DIR" log -1 --format='%h %s')"
}

rollout_release() { # VERSION [FORCE]
  local target=$1 from prev reg
  release_exists "$target" || die "Version $target gibt es nicht. Vorhanden: $(git -C "$FACTORY_DIR" tag -l 'v*' | sort -V | tail -5 | tr '\n' ' ')"
  from=$(release_at_head); from=${from:-$(git -C "$FACTORY_DIR" rev-parse --short HEAD)}
  say "Factory auf $target (bisher: $from)"
  check_active_runs "$from" "$target" "${2:-}"
  warn_not_reversible "$from" "$target"
  reg=$(registry_image) || die "Unbekannt, aus welcher Registry das Job-Image kommt: origin liegt nicht auf GitHub. releaseImage in $CONFIG setzen (z. B. ghcr.io/besitzer/software-factory/job)."
  fetch_image "$target" || die "Job-Image $reg:$target nicht ladbar. Nichts geändert. Mögliche Gründe:
  - Der Workflow release für $target ist noch nicht fertig (GitHub → Actions).
  - Das Image ist privat: einmal docker login ghcr.io (Anleitung, Abschnitt Veröffentlichungen).
  - Der Server erreicht die Registry nicht: factory-rollout --main baut den Stand von main auf dem Server."
  prev=$(previous_after "$target")
  checkout_release "$target" || die "Checkout von $target fehlgeschlagen (lokale Änderungen? git -C $FACTORY_DIR status). Code und Dienste unverändert."
  use_image "$target"
  write_state release "$target" "$prev"
  restart_all
  prune_release_images "$target" ${prev:+"$prev"}
  echo "Factory auf $target: $(git -C "$FACTORY_DIR" log -1 --format='%h %s')${prev:+ (Weg zurück: factory-rollout --previous → $prev)}"
}

main() {
  [ "$(id -u)" -eq 0 ] || die "Bitte als root ausführen (sudo factory-rollout …)"
  local arg="" target="" force="" a
  for a in "$@"; do
    if [ "$a" = --force ]; then force=1
    elif [ -z "$arg" ]; then arg=$a
    else usage; die "Zu viele Argumente: $*"; fi
  done
  case "$arg" in
    -h|--help) usage; return 0 ;;
    --status) show_status; return 0 ;;
  esac
  # Nie zwei Rollouts gleichzeitig (Admin-Seite und Konsole)
  exec 9>/run/software-factory-rollout.lock
  flock -n 9 || die "Ein Rollout läuft schon"
  trap 'echo "Rollout nicht vollständig. Stand: factory-rollout --status. Anleitung: docs/server-setup.md, Veröffentlichungen." >&2' ERR
  case "$arg" in
    --main) rollout_main; return ;;
    --previous)
      target=$(state_value '.previous')
      is_release_tag "$target" || die "Keine vorige Version bekannt. factory-rollout vX.Y.Z wählt eine (vorhanden: git tag -l 'v*')."
      ;;
    "") ;;
    *) is_release_tag "$arg" || { usage; die "Unbekanntes Argument: $arg (erwartet vX.Y.Z, --previous, --main oder --status)"; }
       target=$arg ;;
  esac
  fetch_releases || echo "  ! Tags von origin nicht abrufbar, nutze die bekannten"
  if [ -z "$target" ]; then
    target=$(newest_release)
    if [ -z "$target" ]; then
      echo "Noch keine Veröffentlichung (kein Tag vX.Y.Z auf origin): nehme main, wie factory-rollout --main."
      rollout_main
      return
    fi
  fi
  rollout_release "$target" "$force"
}

# Erst alles einlesen, dann ausführen: Der Checkout ersetzt dieses Skript, während es läuft.
main "$@"
exit $?
