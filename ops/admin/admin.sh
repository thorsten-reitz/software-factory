#!/usr/bin/env bash
# Admin-Seite der Factory auf dem Factory-Server einrichten. Als root im Factory-Ordner, mehrfach ausführen ist ok.
#
#   ops/admin/admin.sh configure Fragt Domain, GitHub-Logins, Client ID und Client-Secret ab, speichert sie in
#                                config.json bzw. secrets.env und richtet dann alles ein (wie install).
#                                Auch als: sudo factory-admin configure. Nichts muss von Hand abgetippt werden.
#   ops/admin/admin.sh install   Alles einrichten bzw. aktualisieren: Dienst software-factory-admin,
#                                oauth2-proxy (GitHub-Login), Caddy-Site. Auch als: factory-admin install
#   ops/admin/admin.sh refresh   Befehle factory-* erneuern. Nur wenn die Seite schon eingerichtet ist: Dienst, Proxy
#                                und Site auf den aktuellen Stand bringen und neu starten (ruft factory-rollout auf)
#   ops/admin/admin.sh status    Zustand von Dienst, Proxy und Site
#   ops/admin/admin.sh policy    Private Richtlinien abrufen und prüfen (refresh, list, inspect)
#   ops/admin/admin.sh workspace Private Projektzuordnung prüfen, vergleichen und aktivieren, hängende Antworten lösen
#
# Aufbau: Browser → Caddy (sf-caddy, HTTPS, admin.domain) → oauth2-proxy (127.0.0.1:4180, GitHub-Login,
#         Operatoren und aktivierte Workspace-Mitglieder) → software-factory-admin (127.0.0.1:4190, prüft den Login noch einmal)
#
# Einstellungen:
#   /etc/software-factory/config.json → admin.domain, admin.users (GitHub-Logins), admin.oauthClientId
#   /etc/software-factory/secrets.env → ADMIN_OAUTH_CLIENT_SECRET (Client-Secret der GitHub OAuth App),
#                                       ADMIN_COOKIE_SECRET (legt install an)
# Voraussetzungen: DNS-Eintrag für admin.domain auf diesen Server, Vorschau mit HTTPS (preview.domain),
# damit die Factory Caddy betreibt. Anleitung: docs/server-setup.md, Abschnitt "Admin-Seite".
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
credentials_enabled() { [ "$(conf '.admin.inferenceCredentials == true')" = true ]; }

check_config() {
  local d users id
  d=$(conf '.admin.domain'); users=$(conf '.admin.users | join(",")'); id=$(conf '.admin.oauthClientId')
  [ -n "$d" ] || die "admin.domain fehlt in $CONFIG (einrichten mit: sudo factory-admin configure)"
  [[ "$d" =~ ^[A-Za-z0-9.-]+$ ]] || die "Ungültige Domain: $d"
  [ -n "$users" ] || die "admin.users fehlt in $CONFIG (Liste von GitHub-Logins; einrichten mit: sudo factory-admin configure)"
  [[ "$users" =~ ^[A-Za-z0-9,-]+$ ]] || die "admin.users enthält ungültige GitHub-Logins: $users"
  [ -n "$id" ] || die "admin.oauthClientId fehlt in $CONFIG (Client ID der GitHub OAuth App; einrichten mit: sudo factory-admin configure)"
  [ -n "$(secret ADMIN_OAUTH_CLIENT_SECRET)" ] || die "ADMIN_OAUTH_CLIENT_SECRET fehlt in $SECRETS (Client-Secret der GitHub OAuth App; einrichten mit: sudo factory-admin configure)"
  [ -n "$(conf '.preview.domain')" ] || echo "  ! preview.domain ist leer: Ohne Vorschau mit HTTPS betreibt die Factory keinen Caddy, die Seite ist dann nicht erreichbar."
}

write_unit() {
  sed "s#/opt/software-factory#$FACTORY_DIR#g" "$FACTORY_DIR/deploy/software-factory-admin.service" > "$UNIT"
  systemctl daemon-reload
  systemctl enable software-factory-admin >/dev/null 2>&1
  systemctl restart software-factory-admin
  echo "  ✓ Dienst software-factory-admin (127.0.0.1:$(admin_port))"
}

# Keep the running proxy until the replacement is ready to start. When
# admission fails, the lead still needs a browser in which to retry.
replace_admission() (
  local old="$PROXY_NAME-previous"
  if docker inspect --type container "$old" >/dev/null 2>&1; then
    # Interrupted switch. Keep the last known serving configuration.
    docker rm -f "$PROXY_NAME" >/dev/null 2>&1 || true
    docker rename "$old" "$PROXY_NAME"
    docker start "$PROXY_NAME" >/dev/null
  fi
  docker rename "$PROXY_NAME" "$old"
  rollback_proxy() {
    docker rm -f "$PROXY_NAME" >/dev/null 2>&1 || true
    docker rename "$old" "$PROXY_NAME"
    docker start "$PROXY_NAME" >/dev/null
  }
  trap rollback_proxy EXIT
  docker stop -t 8 "$old" >/dev/null
  docker run -d --name "$PROXY_NAME" --network host --restart unless-stopped --env-file "$PROXY_ENV" "$PROXY_IMAGE" >/dev/null
  curl -fsS --retry 8 --retry-connrefused --retry-delay 1 --max-time 3 "http://127.0.0.1:$PROXY_PORT/ping" >/dev/null
  trap - EXIT
  docker rm "$old" >/dev/null
)

# oauth2-proxy prüft die Anmeldung. Der Dienst prüft Konsole und Workspace getrennt.
write_proxy() {
  local users
  users=$(/root/.bun/bin/bun run "$FACTORY_DIR/admin/workspace-access.ts" "$CONFIG") || die "Anmeldeliste nicht lesbar"
  [[ "$users" =~ ^[A-Za-z0-9-]+(,[A-Za-z0-9-]+)*$ ]] || die "Ungültige Anmeldeliste"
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
OAUTH2_PROXY_GITHUB_USERS=$users
# read:org braucht oauth2-proxy beim Login (liest Organisationen und Teams des Logins), nur lesend.
# Ohne read:org scheitert der Callback mit 500 ("You need at least read:org scope").
OAUTH2_PROXY_SCOPE=user:email read:org
OAUTH2_PROXY_SKIP_PROVIDER_BUTTON=true
OAUTH2_PROXY_PASS_USER_HEADERS=true
OAUTH2_PROXY_SET_XAUTHREQUEST=$(if credentials_enabled; then echo true; else echo false; fi)
OAUTH2_PROXY_SHOW_DEBUG_ON_ERROR=false
EOF
  install -m 600 "$tmp" "$PROXY_ENV"; rm -f "$tmp"
  if [ "${1:-}" = admission ]; then
    replace_admission
    return
  fi
  docker pull -q "$PROXY_IMAGE" >/dev/null
  docker rm -f "$PROXY_NAME" >/dev/null 2>&1 || true
  docker run -d --name "$PROXY_NAME" --network host --restart unless-stopped --env-file "$PROXY_ENV" "$PROXY_IMAGE" >/dev/null
  echo "  ✓ oauth2-proxy $PROXY_IMAGE (127.0.0.1:$PROXY_PORT, Konsole: $(conf '.admin.users | join(", ")'))"
}

# Auch nach dem Abschalten darf ein noch offener Tab keinen Schlüssel an Admin schicken.
credentials_route() {
  if ! credentials_enabled; then
    echo 'respond /credentials/* 404'
    return
  fi
  cat <<EOF
route /credentials/* {
    request_header -X-Forwarded-User
    request_header -X-Auth-Request-User
    forward_auth 127.0.0.1:$PROXY_PORT {
        uri /oauth2/auth
        copy_headers X-Auth-Request-User>X-Forwarded-User
    }
    reverse_proxy unix//etc/caddy/sites.d/credentials/web.sock {
        header_up -Cookie
        header_up -Authorization
    }
}
EOF
}

# Caddy-Site für sites.d. Die Factory bindet sie beim nächsten Durchlauf ein (sf-caddy, Ports 80/443).
write_site() {
  local d; d=$(conf '.admin.domain')
  install -d -m 755 "$CONF_DIR/sites.d"
  if credentials_enabled; then
    install -d -m 700 -o root -g root "$CONF_DIR/sites.d/credentials"
  fi
  local tmp; tmp=$(mktemp)
  cat > "$tmp" <<EOF
# Admin-Seite der Factory. Erzeugt von ops/admin/admin.sh, nicht von Hand ändern.
$d {
	encode zstd gzip
	$(credentials_route)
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
  echo "Konsole:   $(conf '.admin.users | join(", ")')"
}

# Eine Frage mit Vorgabe: Enter übernimmt die Vorgabe. Leerzeichen, Tabs und Windows-Zeilenenden fallen weg.
ask() { # FRAGE VORGABE
  local answer
  read -r -p "$1${2:+ [$2]}: " answer
  answer=$(printf '%s' "${answer:-$2}" | tr -d ' \t\r')
  printf '%s' "$answer"
}

# Werte abfragen, prüfen und speichern. Gibt es schon Werte, sind sie die Vorgabe.
configure() {
  echo "Admin-Seite einrichten. Enter übernimmt den Wert in eckigen Klammern."
  echo
  local d users id secret
  d=$(ask "Domain der Seite (z. B. sf-admin.example.org)" "$(conf '.admin.domain')")
  [[ "$d" =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]] \
    || die "Ungültige Domain: $d (nur Buchstaben, Ziffern, Punkte und Bindestriche)"
  users=$(ask "GitHub-Logins mit Konsolenzugang, durch Komma getrennt" "$(conf '.admin.users | join(",")')")
  [[ "$users" =~ ^[A-Za-z0-9-]+(,[A-Za-z0-9-]+)*$ ]] || die "Ungültige GitHub-Logins: $users (z. B. thorsten-reitz oder a,b)"
  id=$(ask "Client ID der GitHub OAuth App" "$(conf '.admin.oauthClientId')")
  [[ "$id" =~ ^[A-Za-z0-9._-]+$ ]] || die "Ungültige Client ID: $id"
  local have=""; [ -n "$(secret ADMIN_OAUTH_CLIENT_SECRET)" ] && have=" (Enter behält das gespeicherte)"
  read -r -s -p "Client-Secret der GitHub OAuth App, wird nicht angezeigt$have: " secret; echo
  secret=$(printf '%s' "$secret" | tr -d ' \t\r')
  if [ -z "$secret" ]; then
    [ -n "$have" ] || die "Client-Secret fehlt"
  else
    [[ "$secret" =~ ^[A-Za-z0-9_]{20,100}$ ]] || die "Das Client-Secret sieht nicht richtig aus (erwartet: 40 Zeichen aus Ziffern und a–f). Nicht gespeichert."
  fi

  echo
  echo "  Domain:    $d"
  echo "  Konsole:   ${users//,/, }"
  echo "  Client ID: $id"
  echo "  Secret:    $([ -n "$secret" ] && echo neu || echo unverändert)"
  local ok; read -r -p "Speichern und einrichten? [J/n] " ok
  [[ "${ok:-j}" =~ ^[JjYy]$ ]] || die "Abgebrochen, nichts gespeichert"

  # Config atomar ersetzen: Temporärdatei im selben Ordner (nicht in /tmp), nur root lesbar, andere admin-Werte bleiben
  local tmp; tmp=$(mktemp "$CONF_DIR/config.json.XXXXXX")
  if jq --arg d "$d" --arg u "$users" --arg c "$id" \
      '.admin = ((.admin // {}) + {domain: $d, users: ($u | split(",")), oauthClientId: $c})' "$CONFIG" > "$tmp"; then
    chmod 600 "$tmp" && mv "$tmp" "$CONFIG"
  else
    rm -f "$tmp"; die "$CONFIG konnte nicht gelesen werden (gültiges JSON?)"
  fi
  if [ -n "$secret" ]; then
    # Auch kaputte Zeilen früherer Versuche entfernen (z. B. mit typografischen Anführungszeichen davor)
    sed -i '/ADMIN_OAUTH_CLIENT_SECRET/d' "$SECRETS" 2>/dev/null || true
    set_secret ADMIN_OAUTH_CLIENT_SECRET "$secret"
  fi
  echo "  ✓ gespeichert in $CONFIG und $SECRETS"
  echo
}

install_all() {
  check_config
  write_proxy
  write_site
  write_unit
  echo
  echo "Fertig. Seite: https://$(conf '.admin.domain')"
  echo "Der DNS-Eintrag für $(conf '.admin.domain') muss auf diesen Server zeigen; das Zertifikat holt Caddy beim ersten Aufruf."
}

[ "$(id -u)" -eq 0 ] || die "Bitte als root ausführen (sudo factory-admin …)"
case "${1:-}" in
  configure)
    configure
    install_all
    ;;
  policy)
    shift
    umask 077
    export FACTORY_CONFIG="${FACTORY_CONFIG:-$CONFIG}"
    exec flock -F -w 60 /run/software-factory-policy.lock /root/.bun/bin/bun run "$FACTORY_DIR/admin/policy-cli.ts" "$@"
    ;;
  workspace)
    shift
    export FACTORY_CONFIG="$CONFIG"
    # Gleiche Sperre wie scripts/lib/config.sh: Bestand der Repos bis zur Aktivierung stabil halten.
    exec flock -w 60 "$CONFIG.lock" /root/.bun/bin/bun run "$FACTORY_DIR/admin/workspace-cli.ts" "$@"
    ;;
  install) install_all ;;
  admission)
    # Nur die Anmeldeliste erneuern. Der Workspace-Dienst bleibt verfügbar.
    check_config
    write_proxy admission
    ;;
  refresh)
    # Hier und nicht in ops/rollout.sh: Nur refresh läuft bei jedem Rollout schon in der Fassung der neuen Version
    bash "$FACTORY_DIR/ops/install-commands.sh" || echo "  ! Befehle factory-* nicht erneuert (ops/install-commands.sh)" >&2
    if [ ! -f "$UNIT" ]; then echo "  Admin-Seite nicht eingerichtet (factory-admin install), übersprungen"; exit 0; fi
    check_config
    write_proxy
    write_site
    write_unit
    ;;
  status) status ;;
  *) sed -n '2,22p' "$0"; exit 1 ;;
esac
