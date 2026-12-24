#!/usr/bin/env bash
# Richtet die Software Factory auf einem frischen Ubuntu-Server ein (getestet: Ubuntu 24.04).
# Aufruf als root im Repo-Ordner:  ./setup.sh
# --recovery (optional mit --main): Umzugsziel einrichten, ohne die Factory-Dienste zu starten.
# Mehrfach ausführen ist ok: bereits installierte Teile werden übersprungen.
# Auf einem neuen Server installiert es die neueste Veröffentlichung (Tag vX.Y.Z, Job-Image aus der Registry),
# gibt es noch keine, den Stand von main. ./setup.sh --main installiert immer main und baut das Job-Image selbst.
set -euo pipefail
cd "$(dirname "$0")"
FACTORY_DIR="$(pwd)"
CONF_DIR=/etc/software-factory
CONFIG=$CONF_DIR/config.json
# shellcheck source=ops/release-lib.sh
. ops/release-lib.sh

say() { printf "\n\033[1m▶ %s\033[0m\n" "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "Bitte als root ausführen (sudo ./setup.sh)"; exit 1; }
MAIN=false
RECOVERY=false
for arg in "$@"; do
  case "$arg" in
    --main) MAIN=true ;;
    --recovery) RECOVERY=true ;;
    *) echo "Aufruf: ./setup.sh [--main] [--recovery]" >&2; exit 2 ;;
  esac
done

# Ein Umzugsziel darf weder einen laufenden Dienst noch Arbeit der bisherigen Factory übernehmen.
# Insbesondere niemals einen laufenden Quellserver durch das Setup stilllegen.
check_inactive() {
  local units
  units=$(systemctl list-units --all --plain --no-legend --no-pager software-factory.service software-factory-admin.service \
    software-factory-backup.service software-factory-backup.timer)
  if ! awk 'NF && $3 != "inactive" && $3 != "failed" { exit 1 }' <<< "$units"; then
    echo "Auf diesem Server läuft bereits eine Factory. --recovery nur auf dem neuen Server verwenden." >&2
    exit 1
  fi
}
if "$RECOVERY"; then check_inactive; fi
export DEBIAN_FRONTEND=noninteractive

say "Systempakete"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg jq unzip git >/dev/null

if "$RECOVERY"; then
  data=/var/lib/software-factory
  if [ -f "$CONFIG" ]; then data=$(jq -er '.dataDir // "/var/lib/software-factory"' "$CONFIG"); fi
  [[ "$data" = /* ]] || { echo "Absoluten dataDir angeben." >&2; exit 1; }
  if [ -d "$data" ]; then
    existing=$(find -H "$data" -mindepth 1 -maxdepth 1 ! \( -name jobs -type d -empty \) ! \( -name release.json -type f \) -print -quit)
    [ -z "$existing" ] || { echo "Für die Wiederherstellung wird ein leerer dataDir benötigt." >&2; exit 1; }
  fi
  if command -v docker >/dev/null; then
    jobs=$(docker ps -aq --filter label=software-factory=1)
    [ -z "$jobs" ] || { echo "Auf dem Zielserver gibt es noch Factory-Jobs." >&2; exit 1; }
  fi
fi

# Neuer Server: die neueste Veröffentlichung auschecken und setup.sh in deren Fassung neu starten.
# Auf einem eingerichteten Server (Unit vorhanden) bleibt der Stand, wie er ist; Versionen wechselt factory-rollout.
if [ ! -f /etc/systemd/system/software-factory.service ] && [ -z "${SF_SETUP_RELEASE:-}" ] && ! "$MAIN"; then
  fetch_releases || true
  TAG=$(newest_release)
  if [ -n "$TAG" ]; then
    # Frühere Versionen ignorieren --recovery und könnten die Factory sofort starten.
    if "$RECOVERY" && ! git -C "$FACTORY_DIR" cat-file -e "refs/tags/$TAG:scripts/factory-migrate.ts" 2>/dev/null; then
      echo "$TAG unterstützt --recovery noch nicht. Für main: ./setup.sh --main --recovery" >&2
      exit 1
    fi
    say "Neueste Veröffentlichung: $TAG"
    checkout_release "$TAG"
    SF_SETUP_RELEASE=$TAG exec ./setup.sh "$@"
  fi
  echo "  Noch keine Veröffentlichung (kein Tag vX.Y.Z auf origin): installiere den Stand von main."
fi

if ! command -v docker >/dev/null; then
  say "Docker installieren"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  systemctl enable --now docker >/dev/null
fi

if ! command -v gh >/dev/null; then
  say "GitHub CLI installieren"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg
  chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list
  apt-get update -qq && apt-get install -y -qq gh >/dev/null
fi

if [ ! -x /root/.bun/bin/bun ]; then
  say "Bun installieren"
  curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1
fi

say "Konfiguration unter $CONF_DIR"
install -d -m 700 "$CONF_DIR"
[ -f "$CONF_DIR/config.json" ] || { cp factory.config.example.json "$CONF_DIR/config.json"; echo "  Vorlage angelegt: $CONF_DIR/config.json (bitte anpassen)"; }
[ -f "$CONF_DIR/secrets.env" ] || { touch "$CONF_DIR/secrets.env"; chmod 600 "$CONF_DIR/secrets.env"; }
install -d /var/lib/software-factory/jobs
# Vorschau: Server-IP und zufälliges Passwort eintragen, falls noch "AUTO"
if ! "$RECOVERY" && jq -e '.preview.host == "AUTO" or .preview.password == "AUTO"' "$CONF_DIR/config.json" >/dev/null 2>&1; then
  IP=$(curl -fsS4 https://ifconfig.me || hostname -I | awk '{print $1}')
  PW=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)
  . scripts/lib/config.sh
  chmod 600 "$CONF_DIR/config.json"
  config_edit "$CONF_DIR/config.json" '.preview.host = (if .preview.host == "AUTO" then $ip else .preview.host end) | .preview.password = (if .preview.password == "AUTO" then $pw else .preview.password end)' --arg ip "$IP" --arg pw "$PW"
  echo "  Vorschau: http://$IP:4001… · Login factory · Passwort in $CONF_DIR/config.json"
  echo "  Für HTTPS (empfohlen): eine Subdomain auf $IP zeigen lassen und unter preview.domain eintragen (siehe Anleitung)"
fi
docker pull -q caddy:2-alpine >/dev/null

# Job-Image: zu einer Veröffentlichung aus der Registry, sonst auf dem Server gebaut. Ein vorhandenes bleibt.
VERSION=""
"$MAIN" || VERSION=$(release_at_head)
if docker image inspect "$(local_image)" >/dev/null 2>&1 && [ -f /etc/systemd/system/software-factory.service ]; then
  say "Job-Image $(local_image) vorhanden (neue Version: factory-rollout)"
elif [ -n "$VERSION" ] && say "Job-Image $VERSION laden" && fetch_image "$VERSION"; then
  use_image "$VERSION"
  write_state release "$VERSION" ""
else
  [ -z "$VERSION" ] || echo "  ! Job-Image $(registry_image 2>/dev/null || echo '?'):$VERSION nicht ladbar (privat? Anleitung, Abschnitt Veröffentlichungen). Baue es auf dem Server."
  say "Job-Image bauen (dauert beim ersten Mal ein paar Minuten)"
  build_image
  if [ -n "$VERSION" ]; then write_state release "$VERSION" ""; else write_state main "" ""; fi
fi
# Aufräum-Jobs, die ungenutzte Images löschen, nehmen das Job-Image nur mit dem Label-Filter aus
for f in $(grep -rlE 'docker (image|system) prune[^#]*-a' /etc/cron* /var/spool/cron 2>/dev/null || true); do
  grep -q 'label!=software-factory.keep' "$f" || {
    echo "  ! $f löscht ungenutzte Images, auch das Job-Image (der Runner bleibt dann mit config:error stehen)."
    echo "    Filter ergänzen: --filter \"label!=software-factory.keep\" (Anleitung: Abschnitt 14, Job-Image fehlt)"
  }
done

say "Befehl factory-stats einrichten"
printf '#!/bin/sh\nexec /root/.bun/bin/bun %s/scripts/factory-stats.ts "$@"\n' "$FACTORY_DIR" > /usr/local/bin/factory-stats
chmod +x /usr/local/bin/factory-stats
printf '#!/bin/sh\nexec /root/.bun/bin/bun %s/scripts/factory-sessions.ts "$@"\n' "$FACTORY_DIR" > /usr/local/bin/factory-sessions
chmod 700 /usr/local/bin/factory-sessions
cat > /usr/local/bin/factory-improve <<'EOT'
#!/bin/sh
# Verbesserungs-Lauf anstoßen: Der Runner startet ihn beim nächsten Durchlauf (innerhalb einer Minute).
touch /var/lib/software-factory/improve-requested && echo "Verbesserungs-Lauf angefordert. Fortschritt: journalctl -u software-factory -f"
EOT
chmod +x /usr/local/bin/factory-improve
# Version wechseln: neueste Veröffentlichung, eine bestimmte, die vorige oder main (ops/rollout.sh)
install_rollout_command

say "Befehl factory-obs einrichten"
printf '#!/bin/sh\nexec %s/ops/observability/obs.sh "$@"\n' "$FACTORY_DIR" > /usr/local/bin/factory-obs
chmod +x /usr/local/bin/factory-obs

say "Befehl factory-admin einrichten"
printf '#!/bin/sh\nexec %s/ops/admin/admin.sh "$@"\n' "$FACTORY_DIR" > /usr/local/bin/factory-admin
chmod +x /usr/local/bin/factory-admin

# Admin-Seite (optional): nur wenn admin.domain in der Config steht
if ! "$RECOVERY" && jq -e '(.admin.domain // "") | length > 0' "$CONF_DIR/config.json" >/dev/null 2>&1; then
  say "Admin-Seite"
  ops/admin/admin.sh install || echo "  ! Admin-Seite nicht vollständig eingerichtet, Details oben. Erneut: factory-admin install"
fi

# Observability-Stack (optional): nur wenn observability.domain in der Config steht
if ! "$RECOVERY" && jq -e '(.observability.domain // "") | length > 0' "$CONF_DIR/config.json" >/dev/null 2>&1; then
  say "Observability-Stack (Grafana, Loki, Prometheus)"
  ops/observability/obs.sh install || echo "  ! Observability-Stack nicht vollständig eingerichtet, Details oben. Erneut: factory-obs install"
fi

say "Runner als Dienst einrichten"
sed "s#/opt/software-factory#$FACTORY_DIR#g" deploy/software-factory.service > /etc/systemd/system/software-factory.service
if "$RECOVERY"; then
  sed "s#/opt/software-factory#$FACTORY_DIR#g" deploy/software-factory-admin.service > /etc/systemd/system/software-factory-admin.service
  bash "$FACTORY_DIR/ops/install-backup.sh" --recovery
  systemctl disable software-factory.service software-factory-admin.service
  check_inactive
  for unit in software-factory.service software-factory-admin.service software-factory-backup.timer; do
    [ "$(systemctl show "$unit" --property=UnitFileState --value)" = disabled ] || { echo "$unit ist nicht deaktiviert." >&2; exit 1; }
  done
  say "Umzugsziel eingerichtet. Runner, Admin-Seite und Backup-Timer bleiben deaktiviert."
  echo "  Nächster Schritt: factory-migrate prepare"
  exit 0
fi
bash "$FACTORY_DIR/ops/install-backup.sh" || echo "Check backup installation" >&2
systemctl daemon-reload
systemctl enable software-factory >/dev/null 2>&1

# Was fehlt noch?
MISSING=()
grep -qE '^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=.' "$CONF_DIR/secrets.env" || MISSING+=("Claude-Login: Token in $CONF_DIR/secrets.env (siehe Anleitung)")
if ! jq -e '(.githubApps // {} | length) > 0' "$CONF_DIR/config.json" >/dev/null; then
  gh auth status >/dev/null 2>&1 || MISSING+=("GitHub-Login: GitHub App einrichten oder gh auth login")
fi
jq -e '.repos | map(select(. != "DEIN-GITHUB-NAME/dein-repo")) | length > 0' "$CONF_DIR/config.json" >/dev/null || MISSING+=("Repo anbinden: ./scripts/add-repo.sh besitzer/repo")
# Incident-Intake eingeschaltet, aber ohne Schlüssel: nur ein Hinweis, die Factory läuft trotzdem
if jq -e '.incidents.enabled == true' "$CONF_DIR/config.json" >/dev/null 2>&1; then
  grep -qE '^HEALTHCHECKS_API_KEY=.' "$CONF_DIR/secrets.env" || echo "  Hinweis: incidents.enabled, aber HEALTHCHECKS_API_KEY fehlt in $CONF_DIR/secrets.env (healthchecks.io bleibt aus)"
  grep -qE '^GRAFANA_TOKEN=.' "$CONF_DIR/secrets.env" || echo "  Hinweis: incidents.enabled, aber GRAFANA_TOKEN fehlt in $CONF_DIR/secrets.env (factory-obs install legt ihn an)"
fi

if [ ${#MISSING[@]} -eq 0 ]; then
  systemctl restart software-factory
  say "Fertig. Die Factory läuft."
  echo "  Logs ansehen: journalctl -u software-factory -f"
else
  say "Installiert. Bevor die Factory startet, fehlt noch:"
  for m in "${MISSING[@]}"; do echo "  • $m"; done
  echo "  Danach: systemctl restart software-factory"
fi
