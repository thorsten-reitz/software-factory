#!/usr/bin/env bash
# Richtet die Software Factory auf einem frischen Ubuntu-Server ein (getestet: Ubuntu 24.04).
# Aufruf als root im Repo-Ordner:  ./setup.sh
# Mehrfach ausführen ist ok: bereits installierte Teile werden übersprungen.
set -euo pipefail
cd "$(dirname "$0")"
FACTORY_DIR="$(pwd)"
CONF_DIR=/etc/software-factory

say() { printf "\n\033[1m▶ %s\033[0m\n" "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "Bitte als root ausführen (sudo ./setup.sh)"; exit 1; }
export DEBIAN_FRONTEND=noninteractive

say "Systempakete"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg jq unzip git >/dev/null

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
if jq -e '.preview.host == "AUTO" or .preview.password == "AUTO"' "$CONF_DIR/config.json" >/dev/null 2>&1; then
  IP=$(curl -fsS4 https://ifconfig.me || hostname -I | awk '{print $1}')
  PW=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)
  TMP=$(mktemp)
  jq --arg ip "$IP" --arg pw "$PW" '.preview.host = (if .preview.host == "AUTO" then $ip else .preview.host end) | .preview.password = (if .preview.password == "AUTO" then $pw else .preview.password end)' "$CONF_DIR/config.json" > "$TMP" && mv "$TMP" "$CONF_DIR/config.json" && chmod 600 "$CONF_DIR/config.json"
  echo "  Vorschau: http://$IP:4001… · Login factory · Passwort in $CONF_DIR/config.json"
  echo "  Für HTTPS (empfohlen): eine Subdomain auf $IP zeigen lassen und unter preview.domain eintragen (siehe Anleitung)"
fi
docker pull -q caddy:2-alpine >/dev/null

say "Job-Image bauen (dauert beim ersten Mal ein paar Minuten)"
docker build -q -t software-factory-job:latest -f image/Dockerfile . >/dev/null
echo "  ✓ software-factory-job:latest"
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
cat > /usr/local/bin/factory-improve <<'EOT'
#!/bin/sh
# Verbesserungs-Lauf anstoßen: Der Runner startet ihn beim nächsten Durchlauf (innerhalb einer Minute).
touch /var/lib/software-factory/improve-requested && echo "Verbesserungs-Lauf angefordert. Fortschritt: journalctl -u software-factory -f"
EOT
chmod +x /usr/local/bin/factory-improve
cat > /usr/local/bin/factory-rollout <<EOT
#!/bin/sh
# Neue Version der Factory übernehmen (z. B. nach dem Merge eines Verbesserungs-PRs)
set -e
cd "$FACTORY_DIR"
git pull --ff-only
docker build -q -t software-factory-job:latest -f image/Dockerfile . >/dev/null
# Auch die systemd-Unit kann sich geändert haben
sed "s#/opt/software-factory#$FACTORY_DIR#g" deploy/software-factory.service > /etc/systemd/system/software-factory.service
systemctl daemon-reload
systemctl restart software-factory
# Admin-Seite (nur wenn eingerichtet): Dienst, oauth2-proxy und Caddy-Site aktualisieren
"$FACTORY_DIR/ops/admin/admin.sh" refresh || echo "Admin-Seite nicht aktualisiert, Details oben (factory-admin install)"
echo "Factory aktualisiert: \$(git log -1 --format='%h %s')"
EOT
chmod +x /usr/local/bin/factory-rollout

say "Befehl factory-obs einrichten"
printf '#!/bin/sh\nexec %s/ops/observability/obs.sh "$@"\n' "$FACTORY_DIR" > /usr/local/bin/factory-obs
chmod +x /usr/local/bin/factory-obs

say "Befehl factory-admin einrichten"
printf '#!/bin/sh\nexec %s/ops/admin/admin.sh "$@"\n' "$FACTORY_DIR" > /usr/local/bin/factory-admin
chmod +x /usr/local/bin/factory-admin

# Admin-Seite (optional): nur wenn admin.domain in der Config steht
if jq -e '(.admin.domain // "") | length > 0' "$CONF_DIR/config.json" >/dev/null 2>&1; then
  say "Admin-Seite"
  ops/admin/admin.sh install || echo "  ! Admin-Seite nicht vollständig eingerichtet, Details oben. Erneut: factory-admin install"
fi

# Observability-Stack (optional): nur wenn observability.domain in der Config steht
if jq -e '(.observability.domain // "") | length > 0' "$CONF_DIR/config.json" >/dev/null 2>&1; then
  say "Observability-Stack (Grafana, Loki, Prometheus)"
  ops/observability/obs.sh install || echo "  ! Observability-Stack nicht vollständig eingerichtet, Details oben. Erneut: factory-obs install"
fi

say "Runner als Dienst einrichten"
sed "s#/opt/software-factory#$FACTORY_DIR#g" deploy/software-factory.service > /etc/systemd/system/software-factory.service
systemctl daemon-reload
systemctl enable software-factory >/dev/null 2>&1

# Was fehlt noch?
MISSING=()
grep -qE '^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=.' "$CONF_DIR/secrets.env" || MISSING+=("Claude-Login: Token in $CONF_DIR/secrets.env (siehe Anleitung)")
gh auth status >/dev/null 2>&1 || MISSING+=("GitHub-Login: gh auth login -s project")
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
