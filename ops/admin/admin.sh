#!/usr/bin/env bash
# Admin-Seite der Factory auf dem Factory-Server einrichten. Als root im Factory-Ordner, mehrfach ausführen ist ok.
#
#   ops/admin/admin.sh install   Alles einrichten bzw. aktualisieren: Dienst software-factory-admin,
#                                oauth2-proxy (GitHub-Login), Caddy-Site. Auch als: factory-admin install
#   ops/admin/admin.sh refresh   Nur wenn schon eingerichtet: Dienst, Proxy und Site auf den aktuellen Stand
#                                bringen und neu starten (ruft factory-rollout auf)
#   ops/admin/admin.sh status    Zustand von Dienst, Proxy und Site
#
# Aufbau: Browser → Caddy (sf-caddy, HTTPS, admin.domain) → oauth2-proxy (127.0.0.1:4180, GitHub-Login,
#         nur admin.users) → software-factory-admin (127.0.0.1:4190, prüft den Login noch einmal)
#
# Einstellungen:
#   /etc/software-factory/config.json → admin.domain, admin.users (GitHub-Logins), admin.oauthClientId
#   /etc/software-factory/secrets.env → ADMIN_OAUTH_CLIENT_SECRET (Client-Secret der GitHub OAuth App),
#                                       ADMIN_COOKIE_SECRET (legt install an)
# Voraussetzungen: DNS-Eintrag für admin.domain auf diesen Server, Vorschau mit HTTPS (preview.domain),
# damit die Factory Caddy betreibt. Anleitung: docs/hostinger-vps-setup.md, Abschnitt "Admin-Seite".
set -euo pipefail
DIR=$(cd "$(dirname "$0")" && pwd)
FACTORY_DIR=$(cd "$DIR/../.." && pwd)
CONF_DIR=${FACTORY_CONF_DIR:-/etc/software-factory}
SECRETS=$CONF_DIR/secrets.env
CONFIG=$CONF_DIR/config.json
SITE=$CONF_DIR/sites.d/admin.caddy
PROXY_ENV=$CONF_DIR/admin/oauth2-proxy.env
UNIT=/etc/systemd/system/software-factory-admin.service
PROXY_NAME=sf-admin-proxy
# Fest gepinnt, Updates bewusst per PR
PROXY_IMAGE=quay.io/oauth2-proxy/oauth2-proxy:v7.15.6
PROXY_PORT=4180

die() { echo "Fehler: $*" >&2; exit 1; }
secret() { grep -E "^$1=" "$SECRETS" 2>/dev/null | tail -1 | cut -d= -f2- || true; }
set_secret() {
  local tmp; tmp=$(mktemp)
  { grep -vE "^$1=" "$SECRETS" 2>/dev/null || true; printf '%s=%s\n' "$1" "$2"; } > "$tmp"
  install -m 600 "$tmp" "$SECRETS"; rm -f "$tmp"
}
conf() { jq -r "$1 // empty" "$CONFIG" 2>/dev/null || true; }
admin_port() { local p; p=$(conf '.admin.port'); echo "${p:-4190}"; }

check_config() {
  local d users id
  d=$(conf '.admin.domain'); users=$(conf '.admin.users | join(",")'); id=$(conf '.admin.oauthClientId')
  [ -n "$d" ] || die "admin.domain fehlt in $CONFIG (z. B. \"sf-admin.example.org\")"
  [[ "$d" =~ ^[A-Za-z0-9.-]+$ ]] || die "Ungültige Domain: $d"
  [ -n "$users" ] || die "admin.users fehlt in $CONFIG (Liste von GitHub-Logins)"
  [[ "$users" =~ ^[A-Za-z0-9,-]+$ ]] || die "admin.users enthält ungültige GitHub-Logins: $users"
  [ -n "$id" ] || die "admin.oauthClientId fehlt in $CONFIG (Client ID der GitHub OAuth App)"
  [ -n "$(secret ADMIN_OAUTH_CLIENT_SECRET)" ] || die "ADMIN_OAUTH_CLIENT_SECRET fehlt in $SECRETS (Client-Secret der GitHub OAuth App)"
  [ -n "$(conf '.preview.domain')" ] || echo "  ! preview.domain ist leer: Ohne Vorschau mit HTTPS betreibt die Factory keinen Caddy, die Seite ist dann nicht erreichbar."
}

write_unit() {
  sed "s#/opt/software-factory#$FACTORY_DIR#g" "$FACTORY_DIR/deploy/software-factory-admin.service" > "$UNIT"
  systemctl daemon-reload
  systemctl enable software-factory-admin >/dev/null 2>&1
  systemctl restart software-factory-admin
  echo "  ✓ Dienst software-factory-admin (127.0.0.1:$(admin_port))"
}

# oauth2-proxy: GitHub-Login, nur die Logins aus admin.users. Die Secrets stehen nur in seiner eigenen env-Datei.
write_proxy() {
  [ -n "$(secret ADMIN_COOKIE_SECRET)" ] || set_secret ADMIN_COOKIE_SECRET "$(openssl rand -hex 16)"
  local d; d=$(conf '.admin.domain')
  install -d -m 700 "$CONF_DIR/admin"
  local tmp; tmp=$(mktemp)
  cat > "$tmp" <<EOF
OAUTH2_PROXY_PROVIDER=github
OAUTH2_PROXY_CLIENT_ID=$(conf '.admin.oauthClientId')
OAUTH2_PROXY_CLIENT_SECRET=$(secret ADMIN_OAUTH_CLIENT_SECRET)
OAUTH2_PROXY_COOKIE_SECRET=$(secret ADMIN_COOKIE_SECRET)
OAUTH2_PROXY_COOKIE_NAME=_sf_admin
OAUTH2_PROXY_COOKIE_SECURE=true
OAUTH2_PROXY_COOKIE_SAMESITE=lax
OAUTH2_PROXY_COOKIE_EXPIRE=12h
OAUTH2_PROXY_HTTP_ADDRESS=127.0.0.1:$PROXY_PORT
OAUTH2_PROXY_REVERSE_PROXY=true
OAUTH2_PROXY_REDIRECT_URL=https://$d/oauth2/callback
OAUTH2_PROXY_UPSTREAMS=http://127.0.0.1:$(admin_port)/
OAUTH2_PROXY_EMAIL_DOMAINS=*
OAUTH2_PROXY_GITHUB_USERS=$(conf '.admin.users | join(",")')
OAUTH2_PROXY_SCOPE=user:email
OAUTH2_PROXY_SKIP_PROVIDER_BUTTON=true
OAUTH2_PROXY_PASS_USER_HEADERS=true
OAUTH2_PROXY_SHOW_DEBUG_ON_ERROR=false
EOF
  install -m 600 "$tmp" "$PROXY_ENV"; rm -f "$tmp"
  docker pull -q "$PROXY_IMAGE" >/dev/null
  docker rm -f "$PROXY_NAME" >/dev/null 2>&1 || true
  docker run -d --name "$PROXY_NAME" --network host --restart unless-stopped --env-file "$PROXY_ENV" "$PROXY_IMAGE" >/dev/null
  echo "  ✓ oauth2-proxy $PROXY_IMAGE (127.0.0.1:$PROXY_PORT, Zugang: $(conf '.admin.users | join(", ")'))"
}

# Caddy-Site für sites.d. Die Factory bindet sie beim nächsten Durchlauf ein (sf-caddy, Ports 80/443).
write_site() {
  local d; d=$(conf '.admin.domain')
  install -d -m 755 "$CONF_DIR/sites.d"
  local tmp; tmp=$(mktemp)
  cat > "$tmp" <<EOF
# Admin-Seite der Factory. Erzeugt von ops/admin/admin.sh, nicht von Hand ändern.
$d {
	encode zstd gzip
	reverse_proxy 127.0.0.1:$PROXY_PORT {
		# Login-Header setzt allein oauth2-proxy, nie der Browser
		header_up -X-Forwarded-User
		header_up -X-Forwarded-Email
		header_up -X-Forwarded-Preferred-Username
		# Log-Stream der Seite (Server-Sent Events) sofort durchreichen
		flush_interval -1
	}
}
EOF
  install -m 600 "$tmp" "$SITE"; rm -f "$tmp"
  echo "  ✓ Caddy-Site $SITE (die Factory bindet sie innerhalb einer Minute ein)"
}

status() {
  echo "Dienst:    $(systemctl is-active software-factory-admin 2>/dev/null || true)"
  echo "Proxy:     $(docker inspect -f '{{.State.Status}} ({{.Config.Image}})' "$PROXY_NAME" 2>/dev/null || echo fehlt)"
  echo "Site:      $([ -f "$SITE" ] && echo "$SITE" || echo fehlt)"
  echo "Domain:    $(conf '.admin.domain')"
  echo "Zugang:    $(conf '.admin.users | join(", ")')"
}

[ "$(id -u)" -eq 0 ] || die "Bitte als root ausführen"
case "${1:-}" in
  install)
    check_config
    write_proxy
    write_site
    write_unit
    echo
    echo "Fertig. Seite: https://$(conf '.admin.domain')"
    echo "Der DNS-Eintrag für $(conf '.admin.domain') muss auf diesen Server zeigen; das Zertifikat holt Caddy beim ersten Aufruf."
    ;;
  refresh)
    if [ ! -f "$UNIT" ]; then echo "  Admin-Seite nicht eingerichtet (factory-admin install), übersprungen"; exit 0; fi
    check_config
    write_proxy
    write_site
    write_unit
    ;;
  status) status ;;
  *) sed -n '2,19p' "$0"; exit 1 ;;
esac
