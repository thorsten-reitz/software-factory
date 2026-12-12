# Software Factory auf einem eigenen Server einrichten

Schritt für Schritt vom leeren Server bis zum ersten Pull Request, den die Factory für dich entwickelt.

**Dauer:** etwa 30–45 Minuten, davon viel Warten auf Installationen.

**Du brauchst:**

- einen Server mit Ubuntu 24.04 (VPS oder eigene Maschine; empfohlen: 2 CPU-Kerne und 8 GB RAM)
- ein Claude-Abo (Pro, Max, Team oder Enterprise) **oder** einen Anthropic-API-Key
- einen GitHub-Account
- auf deinem Rechner: [Claude Code](https://code.claude.com), `git` und die [GitHub CLI](https://cli.github.com) (`gh`)

---

## 1. Den Server bereitstellen

Du kannst einen beliebigen Server mit Ubuntu 24.04 nehmen, bei einem Hoster deiner Wahl oder im eigenen Netz. Claude Code muss auf dem Server nicht installiert sein: Die Agents laufen in Containern, deren Image Claude Code mitbringt. Für die HTTPS-Vorschau und die Admin-Seite (Schritte 6b und 6d) braucht der Server eine öffentliche IP-Adresse und eine Domain, deren DNS-Einträge du setzen kannst.

## 2. Mit dem Server verbinden

Die IP-Adresse deines Servers findest du in der Verwaltungsoberfläche deines Hosters. Öffne auf deinem Rechner ein Terminal:

```bash
ssh root@DEINE-SERVER-IP
```

- Beim ersten Mal fragt das Terminal, ob du dem Server vertraust. Bestätige mit `yes`.
- Dann gibst du das Root-Passwort ein. Beim Tippen siehst du nichts, das ist normal. Hast du einen SSH-Key hinterlegt, fragt dein Rechner stattdessen nach dessen Passphrase (oder gar nicht, wenn er sie gespeichert hat).

Kein Terminal zur Hand? Viele Hoster bieten ein **Browser-Terminal** an, damit geht alles Folgende direkt im Browser.

Alle Befehle in den Schritten 3 bis 6 führst du **auf dem Server** aus, **als root**. Meldest du dich mit einem eigenen Benutzer an, wechselst du zuerst mit `sudo -i` in eine Root-Shell (zurück mit `exit`). Ein vorangestelltes `sudo` reicht bei den Befehlen mit `>` und `&&` nicht: Es gilt nur für den ersten Befehl, Umleitung und `mv` laufen dann ohne Root-Rechte.

> Kopiere Befehle direkt in das Terminal. Manche Programme (Textverarbeitung, Notiz- und Chat-Apps) machen aus `'` und `"` typografische Anführungszeichen (`‘ ’ “ ”`); die Shell versteht sie nicht. Zeigt das Terminal solche Zeichen, den Befehl noch einmal direkt aus der Anleitung kopieren.

## 3. Die Factory installieren

```bash
git clone https://github.com/thorsten-reitz/software-factory.git /opt/software-factory
cd /opt/software-factory
./setup.sh
```

Das Skript installiert Docker, die GitHub CLI und Bun, legt die Konfiguration unter `/etc/software-factory/` an, holt das Image für die Agent-Container und richtet den Runner als Systemdienst ein. Beim ersten Mal dauert das ein paar Minuten.

Installiert wird die **neueste Veröffentlichung** (Tag `vX.Y.Z`, Abschnitt 11b): Das Skript checkt sie aus und lädt ihr Job-Image aus der Registry. Gibt es noch keine Veröffentlichung, nimmt es den Stand von `main` und baut das Image auf dem Server; das sagt es dann. Ist das Image nicht ladbar (privat, Registry nicht erreichbar), baut es dasselbe Image auf dem Server. `./setup.sh --main` installiert immer `main`.

> **Verbesserungs-Vorschläge (Schritt 11):** Die Factory öffnet sie als Pull Request in dem Repo, aus dem der Server installiert wurde, wenn es dem GitHub-Login des Servers gehört. Gehört es einem anderen Account, forke es vorher und klone deinen Fork.

Am Ende listet es auf, was noch fehlt. Das sind die nächsten drei Schritte. Du kannst `./setup.sh` jederzeit erneut ausführen; schon Installiertes wird übersprungen.

## 4. Claude anmelden

Die Factory nutzt die offizielle Claude Code CLI mit deinem eigenen Login.

**Variante A: dein Claude-Abo.** Führe **auf deinem Rechner** (nicht auf dem Server) aus:

```bash
claude setup-token
```

Du meldest dich im Browser an und bekommst einen langen Token, der mit `sk-ant-oat` beginnt. Diesen Weg dokumentiert Anthropic für Skripte und Automatisierung.

Dann **auf dem Server** speichern, ohne dass der Token im Verlauf landet. Füge den Token ein, drück **Enter** und dann **Strg+D**:

```bash
stty -echo; printf "Token einfügen, dann Enter und Strg+D: "; T=$(cat | tr -d '[:space:]'); stty echo; echo; printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$T" > /etc/software-factory/secrets.env && chmod 600 /etc/software-factory/secrets.env && unset T && awk -F= '{print length($2) " Zeichen"}' /etc/software-factory/secrets.env
```

Der Befehl zeigt am Ende die Länge des Tokens. Sie sollte deutlich über 100 Zeichen liegen. Das Terminal bricht den langen Token oft auf zwei Zeilen um; der Befehl liest deshalb bis Strg+D und entfernt Zeilenumbrüche. Ist die Zahl trotzdem viel kleiner, wiederhol ihn einfach.

**Wichtig zu den Limits:** Die Factory verbraucht dieselben Nutzungslimits wie deine normale Arbeit mit Claude. Wenn sie nachts entwickelt, hast du morgens entsprechend weniger übrig.

**Variante B: API-Key.** Für Teams oder wenn du die Factory als Dienst für andere betreibst, nimm einen Anthropic-API-Key aus der [Console](https://console.anthropic.com). Abgerechnet wird dann nach Verbrauch:

```bash
stty -echo; printf "API-Key einfügen, dann Enter und Strg+D: "; K=$(cat | tr -d '[:space:]'); stty echo; echo; printf 'ANTHROPIC_API_KEY=%s\n' "$K" > /etc/software-factory/secrets.env && chmod 600 /etc/software-factory/secrets.env && unset K && echo "gespeichert"
```

Mehr dazu: [Authentication](https://code.claude.com/docs/en/authentication) und [Legal and Compliance](https://code.claude.com/docs/en/legal-and-compliance) in der Claude-Code-Doku. Anthropic kann die Regeln ändern; prüf die Doku, bevor du startest.

## 5. GitHub anmelden

Für eine neue Einrichtung und für die Umstellung bestehender Server verwende [GitHub Apps und Infisical](#github-apps-und-infisical). Die folgenden Befehle gelten für Besitzer im Legacy-Modus.

```bash
gh auth login -s workflow
```

Wähle **GitHub.com**, **HTTPS** und die Anmeldung über den Browser. Du bekommst einen Code angezeigt, den du auf deinem Rechner unter github.com/login/device eingibst.

`workflow` braucht die Factory, um Pipeline-Dateien (`.github/workflows/`) zu pushen, etwa für die Plattform-Specs und für die Bump-PRs neuer Versionen von factory-pipelines (der Runner schreibt sie über die API). Ein bestehender Login bekommt es nachträglich mit `gh auth refresh -h github.com -s workflow`.

**GitHub-Board (optional).** Ein Kanban-Board in GitHub Projects braucht die Factory nicht: Der Status jedes Issues steht im Label `factory:<status>`, und die Admin-Seite (Schritt 6d) zeigt pro Repo, was auf dich wartet, den Deploy-Stand, die Zeitleiste und die Gesundheit. Willst du zusätzlich ein Board, gib dem Login den Scope `project` (`gh auth refresh -h github.com -s project`) und lege es beim Anbinden mit `./scripts/add-repo.sh dein-name/dein-repo --new-board` an, oder trag ein vorhandenes als `"project": {"owner": "…", "number": 1}` in die Config ein. Ist das eingetragene Board mit dem Login der Factory nicht erreichbar, meldet der Runner das einmal im Log (`board:error` mit `unreachable`) und auf der Admin-Seite und arbeitet ohne Board weiter.

### GitHub Apps und Infisical

Richte für jeden GitHub-Besitzer eine eigene private App ein. Für diese Factory sind das `open-fitness-framework`, `wetransform` und der persönliche Account `thorsten-reitz`. Auf Organisationsebene richtet ein Owner die App ein oder genehmigt ihre Installation und spätere Berechtigungsänderungen. Eine persönliche App legst du in den Developer settings deines Kontos an.

1. Erstelle die App unter **Settings → Developer settings → GitHub Apps** mit eigenem Namen, Homepage-URL und der Installationsoption **Only on this account**. Schalte Webhooks aus. Die Factory fragt GitHub regelmäßig ab. Die Anmeldung der Admin-Seite bleibt bei ihrer separaten OAuth-App.
2. Vergib die folgenden App-Rechte. Lass **Administration** auf **No access**. Unter **Rulesets** bekommt die App keinen Bypass.

   | Bereich | Rechte |
   | --- | --- |
   | Repository | Contents, Pull requests, Issues und Workflows jeweils Read and write |
   | Repository | Actions, Checks, Commit statuses, Deployments, Environments und Variables jeweils Read-only |
   | Repository | Metadata, automatisch Read-only |
   | Organisation | Projects Read and write, falls du ein Organisationsboard in der Factory konfigurierst |

3. Installiere jede App über **Install App → Only select repositories**. Wähle die überwachten Repos und bei Bedarf das Repo für Verbesserungs-PRs sowie `factory-pipelines` oder das Factory-Repo, falls dieselbe App diese Zusatzfunktionen bedient. Wenn du keine automatischen Pipeline-Bump-PRs willst, setze `"pipelinesRepo": ""`. Die Installation gilt für den jeweiligen Besitzer und kann in dessen Einstellungen geändert werden.
4. Notiere **App ID**, **Slug** und **Installation ID**. Der Slug steht in der App-URL `github.com/apps/<slug>`. Die Installations-ID steht am Ende der URL für die installierte App. Erzeuge pro App einen privaten Schlüssel. Die [GitHub-Dokumentation zur Installation](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app) und [Berechtigungsreferenz](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps) beschreiben die Einstellungen.
5. Richte für Deployments auf deinem Rechner mit einem Repo-Administrator die Umgebungen `staging` und `production` unter **Settings → Environments** ein. Erlaube dort den Standard-Branch und setze unter `production` die gewünschten Pflichtprüfer. Alternativ legt `./scripts/add-repo.sh BESITZER/REPO --environments-only` die Branch-Regeln an. Bei Organisationen ergänzst du die Pflichtprüfer in GitHub. Sobald die App konfiguriert ist, legt das Anbinden durch die Factory die Labels und den Host-Config-Eintrag an. Ein Organisations-Board legst du in GitHub an und trägst es als `project` ein. Im App-Modus synchronisiert die Factory nur Karten des Board-Besitzers.

#### Infisical-Projekt und Host-Zugang

1. Lege ein Projekt `software-factory` in deiner Infisical-Organisation an. Lege im Environment `prod` die Ordner `/github/open-fitness-framework`, `/github/wetransform`, `/github/thorsten-reitz` und `/backup` an. Speichere jeden PEM-Schlüssel als vollständigen mehrzeiligen Secret-Wert unter `APP_PRIVATE_KEY` im Ordner seines Besitzers.
2. Erstelle eine Universal-Auth-Maschinenidentität `factory-github`. Gib ihr ausschließlich Lesezugriff auf die Signing-Key-Ordner in `prod`. Richte für den Backup-Dienst eine zweite Identität `factory-backup` ein, die ausschließlich `/backup` lesen kann. Falls dein Tarif keine pfadgebundenen Rollen unterstützt, verwende getrennte Projekte und pflege die Backup-Konfiguration separat. Beide Identitäten brauchen weder Schreib- noch Verwaltungsrechte. Prüfe die jeweiligen Zugriffe mit beiden Identitäten. [Infisical Universal Auth](https://infisical.com/docs/documentation/platform/identities/universal-auth)
3. Erstelle auf dem Host das Verzeichnis `/etc/software-factory/credentials` mit Modus `0700`, Eigentümer `root`. Lege dort `infisical-github.json` mit Modus `0600` und dem Inhalt `{"clientId":"…","clientSecret":"…"}` für die GitHub-Identität an. Halte den Secret-Wert aus Terminalbefehlen, Shell-Verlauf und Logs heraus. Optional kannst du dem Runner und dem Admin-Dienst diese Datei über jeweils ein systemd-Drop-in übergeben, zum Beispiel mit der folgenden Einstellung. Für CLI-Aufrufe und die Admin-Unit zum Anbinden bleibt die root-geschützte Quelldatei verfügbar.

   ```ini
   [Service]
   LoadCredential=infisical-github.json:/etc/software-factory/credentials/infisical-github.json
   ```

   Übergib dem separaten Backup-Dienst ausschließlich seine eigene Credential-Datei als `infisical-backup.json` und führe ihn als eigenen Betriebssystem-Benutzer aus. Der Resolver für diesen Dienst verwendet den Bereich `references.backup`. Die Einrichtung eines Backup-Jobs und die R2-Archivierung erfolgen separat. Zugangsdaten für die Deployments einzelner Projekte bleiben in deren eigener Konfiguration.

In `/etc/software-factory/config.json` stehen ausschließlich IDs, Pfade und Namen. Füge folgende Felder zu deiner bestehenden Config hinzu und ersetze die Platzhalter. Der dritte Besitzer zeigt die Alternative mit einer expliziten Schlüsseldatei. Du kannst stattdessen auch für ihn eine `keyRef` mit zugehörigem GitHub-Eintrag einrichten. Die Datei muss unter `/etc/software-factory/` liegen und ausschließlich root gehören und zugänglich sein, beispielsweise mit `0600`. Pro App ist genau eine Schlüsselquelle zulässig.

```json
{
  "githubApps": {
    "open-fitness-framework": {
      "appId": 101,
      "installationId": 201,
      "slug": "factory-off-example",
      "keyRef": "off-app",
      "reviewFallback": "dein-github-name"
    },
    "wetransform": {
      "appId": 102,
      "installationId": 202,
      "slug": "factory-wetransform-example",
      "keyRef": "wetransform-app",
      "reviewFallback": "dein-github-name"
    },
    "thorsten-reitz": {
      "appId": 103,
      "installationId": 203,
      "slug": "factory-personal-example",
      "keyFile": "/etc/software-factory/github-personal.pem"
    }
  },
  "infisical": {
    "url": "https://eu.infisical.com",
    "projectId": "DEINE-PROJEKT-ID",
    "environment": "prod",
    "references": {
      "github": {
        "off-app": { "path": "/github/open-fitness-framework", "name": "APP_PRIVATE_KEY" },
        "wetransform-app": { "path": "/github/wetransform", "name": "APP_PRIVATE_KEY" }
      },
      "backup": {
        "r2-access-key-id": { "path": "/backup", "name": "R2_ACCESS_KEY_ID" },
        "r2-secret-access-key": { "path": "/backup", "name": "R2_SECRET_ACCESS_KEY" }
      }
    }
  },
  "allowedUsers": ["dein-github-name"]
}
```

`url` muss der HTTPS-Origin deiner Infisical-Instanz sein. Nutze für Organisationen `reviewFallback` mit einem berechtigten menschlichen Prüfer. Beim Wechsel zu Review versucht der Runner zuerst, den Ersteller des Issues anzufragen. Bei persönlichen Repos ist der Repo-Besitzer die Standard-Ausweichperson.

#### Einen Account nach dem anderen umstellen

1. Rolle den Runner **und das passende Job-Image** aus. Benutze bei angepassten Images eine Version der Basis mit App-Unterstützung. Warte, bis für den umzuschaltenden Account keine Container mehr laufen, oder pausiere seine Repos und lass die laufenden Jobs zu Ende gehen.
2. Notiere beim Umstieg den bisherigen Login (`gh api user --jq .login`) und die UTC-Zeit. Trage beim App-Eintrag dieses Besitzers `"legacyLogin": "bisheriger-login"` und `"legacyMarkersBefore": "2026-12-12T12:00:00Z"` mit deinem tatsächlichen Stichtag ein. Der alte Login wird beim Laden der Config zu den effektiven `allowedUsers` hinzugefügt. Marker aus der Zeit vor dem Stichtag bleiben gültig. Entferne die Migrationsfelder, sobald die betroffenen Issues abgeschlossen sind, und lass weiterhin berechtigte Menschen explizit in `allowedUsers`.
3. Prüfe **jedes** überwachte Repo des Besitzers auf dem Host mit `bun run runner/github-cli.ts BESITZER/REPO`. Der Befehl zeigt den Repo-Namen, wenn App, Installation, Schlüssel und Repository-Zugriff zusammenpassen. Starte Runner und ggf. Admin-Dienst neu, setze pausierte Repos fort und beobachte einen Durchlauf. Prüfe bei einem Test-Issue die Kommentare, den Autor der Commits und des PRs, die Review-Anfrage und ein offenes Issue aus der Zeit vor dem Wechsel. Fehler bei einem konfigurierten Account gehen als `repo:error` ins Runner-Log. Der Status-Endpunkt der Admin-Seite zeigt die Referenznamen und den letzten Repo-Zustand.
4. Wiederhole das für die anderen Besitzer. Belasse während der Migration den bisherigen `gh`-Login für Repos ohne App-Eintrag. Sind auch alle benötigten optionalen Funktionen umgestellt, entferne den persönlichen Serverzugang mit `gh auth logout -h github.com`, entferne etwaige `GH_TOKEN`-/`GITHUB_TOKEN`-Vorgaben und widerrufe alte Tokens, falls sie nur für die Factory galten. Wenn ein Repo wieder im Legacy-Modus laufen soll, entferne seinen Besitzer-Eintrag gezielt und stelle den vorgesehenen Host-Login wieder bereit. Bei einem reinen Schlüssel- oder Installationsfehler kannst du den App-Eintrag behalten und die fehlerhafte Einstellung korrigieren.

#### Rotation und Wiederherstellung

- **Signing-Key rotieren:** Erzeuge in der App einen zweiten Schlüssel und aktualisiere den Wert am bestehenden Infisical-Namen. Ersetze eine explizite PEM-Datei atomar unter demselben Pfad. Prüfe mit dem Host-Befehl, der in einem neuen Prozess ein frisches Token anfordert. Entferne anschließend den alten Schlüssel in GitHub. Der Runner erneuert gecachte Tokens spätestens fünf Minuten vor Ablauf und liest bei jeder Ausgabe die aktuelle Schlüsselversion. Ein gestarteter Job erhält ein frisches GitHub-Token mit ungefähr einer Stunde Laufzeit. Die Erneuerung laufender Jobs gehört zu #76.
- **Universal-Auth-Zugang rotieren:** Lege einen weiteren Client Secret für die Identität an. Ersetze die root-geschützte JSON-Datei, starte Dienste mit `LoadCredential` neu, prüfe den Zugriff und widerrufe den alten Client Secret. Führe das für die Backup-Identität separat aus.
- **Ersatzhost:** Stelle zuerst die Host-Config und die passenden Dienste wieder her. Provisioniere einen frischen Universal-Auth-Client-Secret oder einen neuen lokalen App-Key. Prüfe Besitzer für Besitzer mit dem Host-Befehl. Halte Bootstrap-Dateien, PEMs und API-Tokens außerhalb des Datenverzeichnisses und der Archive. Speichere in Betriebsprotokollen nur Datum, Besitzer, Referenzname und Ergebnis des Wechsels.

## 6. Die Factory starten

```bash
systemctl restart software-factory
journalctl -u software-factory -f
```

In den Logs solltest du `runner:started` sehen. Die Zeile nennt unter `version` den Commit der laufenden Factory und unter `image.created` das Alter des Job-Images. Läuft der Stand von `main` (`factory-rollout --main`) und liegt er hinter `origin/main`, meldet sie das beim Start und danach täglich als `runner:outdated` (dann `factory-rollout --main`). Läuft eine Veröffentlichung, kommt diese Meldung nicht; neuere Versionen zeigt die Admin-Seite (Abschnitt 11b). Mit `Strg+C` beendest du die Anzeige, die Factory läuft weiter. Nur die neuesten Einträge zeigt `journalctl -u software-factory -f --since "5 min ago"`.

Noch hat die Factory kein Projekt. Bis du in Schritt 8 eins anbindest, meldet sie jede Minute einen `repo:error` für das Platzhalter-Repo `DEIN-GITHUB-NAME/dein-repo`. Das ist normal.

## 6b. Vorschau mit HTTPS (empfohlen)

Für jeden fertigen Pull Request startet die Factory eine Vorschau der App, mit Passwort geschützt. Damit das Passwort verschlüsselt übertragen wird und der Link auch auf dem Handy ohne Warnung aufgeht, braucht die Vorschau eine Domain. Eine Subdomain einer vorhandenen Domain reicht.

1. Leg bei deinem Domain-Anbieter einen **A-Eintrag** an: z. B. `vorschau.deine-domain.de` → IP deines Servers.
2. Trag die Subdomain auf dem Server ein und starte die Factory neu:

   ```bash
   jq '.preview.domain = "vorschau.deine-domain.de"' /etc/software-factory/config.json > /etc/software-factory/config.json.new && mv /etc/software-factory/config.json.new /etc/software-factory/config.json && chmod 600 /etc/software-factory/config.json
   systemctl restart software-factory
   ```

3. Kurz testen (das kann beim ersten Mal eine Minute dauern, bis das Zertifikat da ist):

   ```bash
   curl -sI https://vorschau.deine-domain.de | head -1
   ```

Die Zertifikate holt sich der Webserver Caddy automatisch von Let's Encrypt. Dafür müssen die Ports 80 und 443 erreichbar sein (siehe Firewall in Schritt 13).

Ohne Domain funktioniert die Vorschau auch, dann aber nur über einfaches HTTP mit der IP-Adresse.

### Weitere Dienste auf demselben Server (optional)

Caddy der Factory (`sf-caddy`) belegt die Ports 80 und 443. Die Datei `/etc/software-factory/Caddyfile` gehört allein der Factory: Sie schreibt sie bei jeder Vorschau-Änderung komplett neu. **Nicht von Hand ändern.** Soll ein anderer Dienst auf diesem Server (z. B. die Staging-Umgebung deiner App) über Caddy erreichbar sein, leg seine Site-Blöcke als eigene Datei ab:

```
/etc/software-factory/sites.d/<dienst>.caddy      # z. B. meine-app.caddy, Eigentümer root, 644
```

- Die Factory bindet alle `*.caddy`-Dateien dort per `import` ein und merkt Änderungen innerhalb einer Minute (`pollSeconds`). Änderungen an einer schon eingebundenen Datei sofort übernehmen: `docker exec sf-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile` (eine ganz neue Datei bindet erst die Factory ein).
- Vorher prüft sie die gesamte Konfiguration mit `caddy validate`. Ist sie mit den Site-Dateien ungültig, lässt sie sie weg, damit die Vorschauen weiterlaufen, und meldet `caddy:sites-invalid` im Log (`journalctl -u software-factory`).
- Soll der Dienst **die Vorschau-Domain selbst** auf Port 443 bedienen (z. B. `vorschau.deine-domain.de` als Staging), schalte den Hinweis-Block der Factory ab, sonst wäre die Domain doppelt vergeben: `preview.domainBlock` auf `false` setzen und die Factory neu starten. Die Vorschauen auf den Ports 4001 ff. laufen unverändert weiter.

```bash
jq '.preview.domainBlock = false' /etc/software-factory/config.json > /etc/software-factory/config.json.new && mv /etc/software-factory/config.json.new /etc/software-factory/config.json && chmod 600 /etc/software-factory/config.json
systemctl restart software-factory
```

## 6c. Monitoring und Alarme (optional)

Für Projekte, die die Factory bis in staging und production bringt (Betriebskonventionen, `docs/proposals/betriebskonventionen.md`), gibt es drei Bausteine. Du kannst sie einzeln einschalten:

- **Observability-Stack:** Grafana, Loki und Prometheus auf diesem Server. Alle Hosts schicken ihre Logs und Metriken hierher, je Projekt gibt es ein fertiges Dashboard. Technische Details: [`ops/observability/README.md`](../ops/observability/README.md).
- **Incident-Intake:** Der Runner fragt bei jedem Durchlauf healthchecks.io und Grafana nach aktiven Alarmen und öffnet je Alarm genau ein Issue mit Label `incident` im Repo des Projekts. Ist der Alarm vorbei, kommentiert und schließt er es.
- **Heartbeat der Factory:** Der Runner meldet sich nach jedem Durchlauf bei healthchecks.io. Fällt der Server aus, schreibt dir healthchecks.io eine E-Mail. Ein Issue kann ein ausgefallener Server nicht mehr anlegen.

> **Arbeitsspeicher:** Der Stack braucht bis zu 1,4 GB. Auf einem Server mit 8 GB reicht das neben zwei Agent-Läufen (je 3 GB) und einer Vorschau nicht. Setz dann `maxParallel` auf `1` oder nimm einen Server mit 16 GB.

### Observability-Stack

Voraussetzung ist die Vorschau mit HTTPS (Schritt 6b): Der Stack läuft hinter dem Caddy der Factory, und der holt Zertifikate nur, wenn `preview.domain` gesetzt ist.

1. Leg einen weiteren **A-Eintrag** an, z. B. `grafana.deine-domain.de` → IP deines Servers.
2. Domain eintragen und den Stack einrichten:

   ```bash
   jq '.observability.domain = "grafana.deine-domain.de"' /etc/software-factory/config.json > /etc/software-factory/config.json.new && mv /etc/software-factory/config.json.new /etc/software-factory/config.json && chmod 600 /etc/software-factory/config.json
   cd /opt/software-factory && ./setup.sh
   ```

   `setup.sh` startet den Stack, sobald `observability.domain` gesetzt ist (sonst überspringt es ihn). Später genügt `factory-obs install`. Dabei entstehen das Admin-Passwort für Grafana und ein Lese-Token für den Runner, beide in `/etc/software-factory/secrets.env`.
3. Nach etwa einer Minute ist Grafana unter `https://grafana.deine-domain.de` erreichbar. Login `admin`, das Passwort zeigt:

   ```bash
   grep ^GRAFANA_ADMIN_PASSWORD= /etc/software-factory/secrets.env | cut -d= -f2
   ```

4. Für jeden Host, der Logs und Metriken schicken soll (je Projekt und Umgebung), einen Zugang anlegen:

   ```bash
   factory-obs ingest-user meine-app-staging
   ```

   Die vier ausgegebenen Werte (`OBS_LOGS_URL`, `OBS_METRICS_URL`, `OBS_USER`, `OBS_PASSWORD`) trägst du als Secrets der Umgebung in Infisical ein. Das Passwort wird nur dieses eine Mal angezeigt. Auf dem Host sammelt Grafana Alloy die Daten, die Vorlage dafür ist `ops/observability/alloy/host.alloy`.

Das Dashboard findest du in Grafana unter **Dashboards → Factory → Projekt**. Logs und Metriken bleiben 30 Tage. Weitere Befehle: `factory-obs compose ps`, `factory-obs compose logs loki`, `factory-obs ingest-remove NAME`.

### Alarme als Issues

1. **healthchecks.io:** Leg ein Konto an (Free-Tarif „Hobbyist“: 20 Checks). Die Checks der Projekte heißen `<projekt>-<umgebung>` für den Heartbeat, `<projekt>-<umgebung>-backup` und `<projekt>-<umgebung>-restore-test`, alternativ trägt ein Check den Projektnamen als Tag. Daran erkennt der Runner das Projekt.
2. Unter **Settings → API Access** einen **nur lesenden** API-Schlüssel erzeugen und auf dem Server speichern (der Schlüssel landet nicht im Verlauf):

   ```bash
   stty -echo; printf "API-Schlüssel einfügen, dann Enter und Strg+D: "; K=$(cat | tr -d '[:space:]'); stty echo; echo; grep -v '^HEALTHCHECKS_API_KEY=' /etc/software-factory/secrets.env > /tmp/s; printf 'HEALTHCHECKS_API_KEY=%s\n' "$K" >> /tmp/s; install -m 600 /tmp/s /etc/software-factory/secrets.env; rm /tmp/s; unset K; echo gespeichert
   ```

3. Projekte den Repos zuordnen und den Intake einschalten. Der Projektname ist derselbe wie `project` in der `.factory/delivery.json` des Projekts:

   ```bash
   jq '.incidents.enabled = true | .incidents.projects = {"meine-app": "dein-name/meine-app"} | .incidents.fallbackRepo = "dein-name/software-factory"' /etc/software-factory/config.json > /etc/software-factory/config.json.new && mv /etc/software-factory/config.json.new /etc/software-factory/config.json && chmod 600 /etc/software-factory/config.json
   systemctl restart software-factory
   ```

   `fallbackRepo` (optional) bekommt Alarme, die keinem Projekt zugeordnet sind, z. B. die des Factory-Servers selbst (Projekt `factory`). Ohne `fallbackRepo` stehen sie nur im Log (`incident:unmapped`).

Was der Runner tut:

- Je Alarm genau ein offenes Issue mit Label `incident`. Hält der Alarm an, kommt kein zweites dazu. Ein Check zählt als Alarm, sobald healthchecks.io ihn auf **down** setzt (nach Ablauf der Karenzzeit).
- Ist der Alarm vorbei, kommentiert er das Issue und schließt es. Ist healthchecks.io oder Grafana gerade nicht erreichbar, schließt er nichts.
- Schließt du ein Issue, solange der Alarm noch läuft, öffnet er kein neues. Erst ein neuer Alarm nach der Erholung bekommt wieder ein Issue.
- Issues mit `incident` oder `deploy-failed` (die öffnet die Pipeline bei einem fehlgeschlagenen Deploy) bekommen **nie automatisch** das Label `factory`. Ob die Factory sich darum kümmert, entscheidest du: Setz das Label `factory` von Hand, dann übernimmt sie das Issue wie jedes andere. Ist der Alarm vorbei, während sie daran arbeitet, kommentiert der Runner das nur und lässt das Issue offen; geschlossen wird es erst, wenn die Factory fertig ist (`factory:done`) oder du es schließt.

### Heartbeat der Factory

1. In healthchecks.io einen Check `factory-runner` anlegen: Zeitraum 1 Minute (wie `pollSeconds`), Karenzzeit 10 Minuten, Benachrichtigung per E-Mail.
2. Seine Ping-URL eintragen:

   ```bash
   jq '.heartbeatUrl = "https://hc-ping.com/DEINE-UUID"' /etc/software-factory/config.json > /etc/software-factory/config.json.new && mv /etc/software-factory/config.json.new /etc/software-factory/config.json && chmod 600 /etc/software-factory/config.json
   systemctl restart software-factory
   ```

Der Runner pingt nach jedem Durchlauf, auch wenn einzelne Repos Fehler melden. Bleibt der Ping aus, läuft der Runner nicht mehr oder Docker hängt.

## 6d. Admin-Seite (optional)

Eine Status-Seite im Browser (für den Desktop gebaut; auf schmalen Bildschirmen scrollt sie seitlich): Läuft der Runner, welche Version und Läufe, pro Repo der Deploy-Stand, alles, was auf dich wartet, eine Zeitleiste aller offenen Issues (siehe unten) und das Log live. Dazu die Knöpfe **Rollout** (neueste Veröffentlichung), **Zurück zu vX.Y.Z** (vorige Version, Abschnitt 11b), **Runner neu starten** (alle drei nur, solange kein Lauf aktiv ist, auch kein Triage-Lauf), **Verbesserungs-Lauf starten**, **einzelnen Lauf stoppen**, **Triage** für Abhängigkeits-Updates, **Aktionen auf dem Board** (antworten, Änderung wünschen, erneut versuchen, Incident oder Spec übergeben, Voraussetzung bestätigen; siehe unten) und **Repos** anbinden, reparieren, pausieren und abhängen, mit einer Checkliste der Einrichtung je Repo (siehe unten). Zugang nur mit deinem GitHub-Login. Die Seite läuft als eigener Dienst und funktioniert auch, wenn der Runner steht.

Voraussetzung: Die Vorschau läuft mit HTTPS (Schritt 6b, `preview.domain`), denn deren Caddy liefert auch die Admin-Seite aus.

1. **DNS-Eintrag** für die Subdomain der Seite, beim Anbieter deiner Domain:

   | Typ | Name | Wert | TTL |
   |---|---|---|---|
   | `A` | `sf-admin` (ergibt `sf-admin.deine-domain.de`) | öffentliche IPv4-Adresse des Servers | 300 |
   | `AAAA` (nur wenn der Server IPv6 hat) | `sf-admin` | öffentliche IPv6-Adresse | 300 |

   Die Adresse ist dieselbe wie für `preview.domain` (`curl -4 ifconfig.me` auf dem Server). Bei Cloudflare den Eintrag auf **DNS only** (graue Wolke) stellen, sonst bekommt Caddy kein Zertifikat. Prüfen: `nslookup sf-admin.deine-domain.de` liefert die Server-Adresse.

2. **GitHub OAuth App** anlegen: github.com → Settings → Developer settings → **OAuth Apps** → *New OAuth App*. Das ist etwas anderes als die GitHub-App auf dem Handy.
   - Application name: `Software Factory Admin`
   - Homepage URL: `https://sf-admin.deine-domain.de`
   - **Redirect URI** (früher „Authorization callback URL“): `https://sf-admin.deine-domain.de/oauth2/callback`. Ohne diesen Eintrag lehnt GitHub den Login mit einem Fehler zur `redirect_uri` ab.
   - *Allow wildcard matching* und *Enable Device Flow* aus lassen. *Expire user access tokens* darf an bleiben: oauth2-proxy braucht den GitHub-Token nur beim Login, danach gilt das eigene Cookie der Seite (12 Stunden).
   - Nach *Register application*: **Client ID** notieren, **Generate a new client secret** und das Secret kopieren (es wird nur einmal angezeigt).

3. **Eintragen und einrichten** auf dem Server:

   ```bash
   sudo factory-admin configure
   ```

   Der Befehl fragt nacheinander:
   - **Domain** der Seite, z. B. `sf-admin.deine-domain.de`
   - **GitHub-Logins** mit Zugang, durch Komma getrennt, z. B. `dein-github-name`. Nur sie dürfen auf die Seite, unabhängig von `allowedUsers`.
   - **Client ID** der OAuth App
   - **Client-Secret** der OAuth App: einfügen und Enter drücken. Es erscheint nicht auf dem Bildschirm und landet nicht im Verlauf.

   Er prüft jede Eingabe, zeigt die Werte zur Bestätigung und speichert sie in `/etc/software-factory/config.json` bzw. `secrets.env`. Bei einem späteren Aufruf sind die gespeicherten Werte die Vorgabe (Enter übernimmt sie), das Secret bleibt mit Enter unverändert. Danach richtet er alles ein (wie `factory-admin install`).

   Das startet den Dienst `software-factory-admin` (nur lokal, Port 4190), den GitHub-Login (oauth2-proxy, nur lokal, Port 4180) und legt die Caddy-Site an. Nach spätestens einer Minute ist die Seite unter `https://sf-admin.deine-domain.de` erreichbar; beim ersten Aufruf holt Caddy das Zertifikat. `factory-admin status` zeigt den Zustand, `factory-rollout` hält die Seite danach mit aktuell.

Was die Seite tut, steht im Log der Seite: `journalctl -u software-factory-admin` (`admin:action` mit deinem Login bei jeder Aktion, `admin:denied` bei abgewiesenen Zugriffen).

**Aufbau der Seite** (von oben nach unten, alle 5 Sekunden an Ort und Stelle aktualisiert; Auswahl, Fokus, Suche, Filter, Entwürfe und ein offenes Fenster bleiben):

1. **Statusleiste:** Runner (Zustand; der letzte Durchlauf steht im Tooltip), belegte und freie Agent-Plätze (Läufe für Issues, Verbesserungs- und Triage-Läufe; Warten auf CI und Vorschauen nicht), die Zahl der Einträge, die auf dich warten, die Zahl der Issues, die auf Voraussetzungen warten, die installierte Version, die Knöpfe des Betreibers (Rollout, Zurück, Neustart, Verbesserungs-Lauf; warum ein Knopf gesperrt ist, steht im Tooltip), Hell/Navy, DE/EN und Abmelden. Was nicht erreichbar ist, steht als „unbekannt“, nie als 0. Theme und Sprache merkt sich der Browser; ohne Wahl folgt das Theme der Einstellung des Systems, die Sprache der Factory (`language`). Darunter stehen, wenn es sie gibt, ein Konfigurationsfehler des Runners und die laufende bzw. letzte Aktion mit ihrer Ausgabe.
2. **Wartet auf dich:** eine Reihe Karten, älteste zuerst, fünf im Blick (der Rest seitlich). Jede Karte zeigt Art, Repo und Nummer, Titel, Grund, Wartezeit und eine Handlung. Ein Klick wählt das Issue und öffnet sein Detail. Nach dem Senden steht „angefragt …“; hat der Runner die Aktion ausgeführt, klappt die Karte zusammen und die nächste rückt nach. Die Zahl steht auch im Titel des Browser-Tabs, z. B. `(6) Software Factory – Admin`. Das **Suchfeld** (`/` springt hinein, Esc leert es) filtert bei jedem Tastendruck Karten und Zeitleiste nach Repo, Nummer bzw. Spec-ID, Titel, Status und Abhängigkeit (alle Wörter müssen passen), nicht die Statusleiste. Daneben filtern drei Kästchen die Zeilen der Zeitleiste nach Statusgruppe: **Geschlossen** (fertig), **Geplant** (nicht übergebene Specs und Issues mit `factory:new`) und **Aktiv** (alles dazwischen, auch was auf dich oder auf Abhängigkeiten wartet). Vorgabe: Geschlossen aus, die anderen an; der Browser merkt sich die Wahl. Für jede ausgeblendete Gruppe steht unter der Zeitleiste, wie viele Zeilen sie verbirgt (z. B. „86 geschlossene Issues nicht angezeigt“), mit einem Knopf zum Zeigen. Statusleiste und „Wartet auf dich“ filtern die Kästchen nicht; eine gewählte Zeile bleibt sichtbar.
3. **Zeitleiste:** ein Zeitfenster von 6 (Vorgabe), 12, 24, 72 oder 144 Stunden mit einer Achse und einem „jetzt“ für alle Repos; die Zeitzone steht einmal am rechten Rand. Eine Gruppe je Repo, eine Zeile je Factory-Issue (wartet auf dich, in Arbeit, fertig in den letzten 7 Tagen) und je nicht übergebener Spec. Links Status-Icon (der Status steht im Tooltip), Nummer und Titel; rechts die Phasen als Balken (Klärung, Bau, Abnahme, Review, wartet auf dich, wartet automatisch, Fehlschlag) mit Marken für Start, Ende, bestandene und offene Gates und den Stand jetzt. Ein Dreieck (Farbe der Phase, Rand in der Farbe des Grunds) zeigt, wo ein Lauf nach einer Wartezeit beginnt; wo ein Dreieck steht, zeichnet die Seite keinen Kreis daneben. Die Zeiten kommen aus `events.jsonl` und `metrics.jsonl`; ist ein Issue älter als `events.jsonl`, zeigt die Zeile nur den aktuellen Status seit dem Label-Wechsel. Ohne Beleg bleibt eine Spanne leer oder gestrichelt (z. B. eine Spec, die noch nicht übergeben ist); die Seite erfindet keine Zeiten. Eine Wartezeit, die vor dem Fenster begann, nennt am linken Rand ihre ganze Länge (`‹ 20 h`).
4. **Detail** der gewählten Zeile: Übergabe, Grund, wer als Nächstes dran ist, seit wann, nächster Schritt und die Aktionen (siehe „Handeln vom Board“); rechts der Stufen-Verlauf mit der Güte jeder Zeit (Quellzeit, beobachtet, ungefähr, unbekannt), seit #87 mit den Belegen aus git und GitHub: wann das Feature in die Roadmap kam und seine Spec vollständig war (erster Commit auf dem Standard-Branch), Reviews mit Freigabe, Änderungswunsch, zurückgenommener oder veralteter Freigabe, und der Merge getrennt davon („Freigabe nicht belegt“, wenn keine wirksame Freigabe eines vertrauenswürdigen Logins da ist). Ohne Beleg steht „Zeit unbekannt“, ohne Punkt; Lücken nennt ein Hinweis „Unvollständig“. Seit #88 geht eine Zeile über den Merge hinaus nur mit Release oder Deploy, die nachweislich aus dieser Änderung kommen (derselbe Merge-Commit oder ein ausdrücklicher Verweis auf PR oder Feature): Release mit Tag und Zeit, Deploy mit Umgebung, Beginn, belegtem Ergebnis und Zeit des Erfolgs; Fehlschläge und Rollbacks bleiben im Verlauf, eine wartende Deploy-Freigabe für den Merge-Commit steht mit ihrer Wartezeit dabei. Und **Ganzer Verlauf** (siehe unten). Nur für die gewählte Zeile fragt die Seite `/api/timeline` ab.
5. **Drilldowns:** vier Knöpfe unten, jeder öffnet ein Fenster über der Seite (immer nur eines; oben wechselst du zwischen ihnen; Esc, **Schließen** oder ein Klick daneben schließt es, der Fokus kehrt zum Knopf zurück): **Statistik**, **System** (Runner, Server-Kapazität, Version mit Notizen und Weg zurück, laufende Läufe mit Stoppen, Zustand mit Nutzungslimit, Heartbeat, Incidents und Vorschauen, Checks ohne Repo), **Repos** (alle beobachteten Repos mit Zustand, Reparieren, Pausieren bzw. Fortsetzen, Abhängen und Checkliste; daneben ein neues Repo anbinden) und **Log des Runners**. Der Inhalt aktualisiert sich weiter, ohne die Rollposition, Entwürfe oder die Pause des Logs zu verlieren.

- **Kopf jeder Repo-Gruppe: Deploy-Stand** je Umgebung (`staging`, `production`, `release`, soweit das Projekt sie hat): Version bzw. Commit des letzten Deploys, Ergebnis, Zeit und ein Link auf den Lauf. Wartet ein Lauf auf deine Freigabe, steht das dort mit der Wartezeit. Projekte ohne Umgebungen zeigen hier nichts. Im selben Kopf stehen Checks, die Pipelines-Version, die Abhängigkeits-Updates und der Stand der Einrichtung als Knopf, der das Fenster **Repos** öffnet.
- **Was auf dich wartet** (die Karten unter der Statusleiste), jeweils mit Wartezeit, Art, Titel und Link auf die genaue Stelle bei GitHub:

  | Art | Was | Erledigt, wenn |
  |---|---|---|
  | Rückfrage, Abgelehnt, Fehlgeschlagen, Pausiert | Factory-Issues mit diesem Status; eine Rückfrage zeigt Frage und Optionen (mit Empfehlung) | das Issue einen anderen Status hat |
  | Review | Factory-PR bereit zum Merge: Checks, mergebar ja/nein, Einschätzung. Aufklappbar zu einer Zusammenfassung (Einschätzung, Gebautes, Kriterien, Abnahme-Runde, Annahmen, Checks, Vorschau, Links auf Diff und PR) | der PR gemergt oder geschlossen ist |
  | Freigabe | ein Lauf, der an `production` oder `release` auf deine Freigabe wartet | du freigegeben oder abgelehnt hast |
  | Incident, Deploy kaputt | offene Issues mit Label `incident` bzw. `deploy-failed` | das Issue geschlossen ist |
  | PR | andere offene PRs (der Bump-PR der Factory für `factory-pipelines` auf `factory/pipelines-…`, der Status-PR für `features/INDEX.md`, PRs von Menschen, Sicherheits-Updates der Bots) mit Check-Stand | der PR gemergt oder geschlossen ist |
  | To-do | nicht abgehakte Punkte unter „Voraussetzungen (Mensch)“ in Plattform-Specs, die in `features/INDEX.md` nicht `Done` sind | der Punkt abgehakt oder die Spec `Done` ist |
  | To-do | Secret-Namen, die ein gemergter Build gemeldet hat („Secret … setzen“), je Umgebung | die Umgebung nach dem Merge grün deployt hat |
  | Spec | Features mit Status `Planned` in `features/INDEX.md` ohne Factory-Issue, dessen Titel mit ihrer ID beginnt | das Issue angelegt ist |

- **Abhängigkeits-Updates (n):** PRs von Dependabot und Renovate stehen nicht unter den Einträgen, sondern eingeklappt im Kopf der Repo-Gruppe. Sie zählen nicht zu „Wartet auf dich“. Aufgeklappt ist jedes Update eine Zeile: was von welcher auf welche Version aktualisiert wird, die Stufe (Patch, Minor, Major; aus den Versionen im Titel, bei Renovates „to v5“ Major), Alter, Check-Stand und Link. Digests, Gruppen-Updates ohne Versionen und Titel, die die Seite nicht lesen kann, zeigen „unbekannt“ und den Titel, wie er ist. Ausnahmen, die normale PR-Einträge bleiben: Sicherheits-Updates (ein Label mit `security` oder `vulnerab` im Namen, oder `[SECURITY]` im Titel, wie Renovate es setzt), ein Renovate-PR für `factory-pipelines` (er bringt Upgrade-Schritte mit) und PRs auf Branches `factory/…` (darunter die Bump-PRs der Factory). Dependabot markiert Sicherheits-Updates von sich aus weder im Titel noch mit einem Label, und den Text des PRs liest die Seite nicht: Solche PRs landen in der Gruppe, solange kein Label sie markiert.
- **Triage der Abhängigkeits-Updates:** Der Knopf **Triage** an einem Update und **Triage für alle** oben in der aufgeklappten Gruppe lassen einen Agent die Updates einschätzen. Die Seite legt nur eine Anfrage ab (`triage/requests/` im Datenordner); der Runner startet einen Triage-Lauf je Repo, wenn ein Platz frei ist, den in diesem Durchlauf kein Issue braucht. Ein Triage-Lauf schiebt also nie Arbeit an Specs nach hinten, belegt aber, solange er läuft, einen Platz von `maxParallel`. Ein Lauf deckt alle angefragten Updates eines Repos ab (höchstens 10, weitere folgen im nächsten Lauf).
  - **Wer:** Die Knöpfe sieht nur, wem der Runner auch Antworten abnimmt: die Logins in `allowedUsers` und der Login der Factory selbst (`gh` auf dem Server, steht in `runner.json`). Wer nur in `admin.users` steht, sieht sie nicht; eine Anfrage von ihm weist die Seite ab, und der Runner prüft den Login noch einmal. Angefragt werden kann nur, was das Board gerade als Abhängigkeits-Update zeigt (Sicherheits-Updates und andere normale PR-Einträge nicht). Eine zweite Anfrage für ein Update, dessen Triage schon angefordert ist oder läuft, bewirkt nichts.
  - **Was der Agent sieht:** Der Runner holt mit seinem eigenen `gh` den Diff, Titel, Text und Labels des PRs, die Checks seines Head-Commits (bei roten Checks das Ende des Logs) und in einem kurzen Klon-Container die Dateien des Repos auf dem Stand des PRs. Der Agent liest das nur lesend, dazu Release Notes und Changelog im Web. Er bekommt **keinen GitHub-Token** und kein anderes Geheimnis außer dem Claude-Zugang, läuft im Standard-Job-Image (nicht im Projekt-Image) und hat in Claude Code kein Bash: Er kann nichts installieren, bauen, testen oder ausführen und nichts nach GitHub schreiben. Was CI auf dem PR schon gelaufen ist, gilt als Beleg für „baut und Tests grün“.
  - **Das Urteil:** je PR *Mergen* (warum unbedenklich), *Ablehnen* (Grund, und ob nur diese Version oder die ganze Hauptversion zu ignorieren ist) oder *Zurückstellen* (bis wann), jeweils mit Risiko (niedrig, mittel, hoch) und einer Liste, was geprüft wurde und was nicht. Der Runner prüft die feste Form und schreibt das Urteil als Kommentar in den PR, in der Projektsprache, mit dem Marker `<!-- software-factory:triage:<commit> -->`. Eine neue Triage desselben PRs schreibt einen neuen Kommentar. Am Update auf dem Board stehen Urteil, Risiko, Grund und der Link zum Kommentar.
  - **Nur ein Rat:** Die Factory mergt, schließt und labelt Abhängigkeits-PRs nie und schreibt keine Befehle an Dependabot (`@dependabot …`). Mergen oder ignorieren machst du auf GitHub.
  - **Veraltet:** Bekommt der PR einen neuen Commit (der Bot hat rebased oder auf eine neuere Version gewechselt), steht am Urteil „veraltet“; eine neue Triage schätzt den neuen Stand ein.
  - **Fehlgeschlagen:** Ohne gültiges Urteil (keine Datei, falsche Form, Claude-Fehler, Zeitlimit `jobTimeoutMinutes`) schreibt der Runner keinen Kommentar; das Board zeigt „Triage fehlgeschlagen“ mit dem Grund. Ein Repo, das nicht in `repos` steht, wird abgewiesen.
  - **Kosten:** Triage-Läufe stehen in `metrics.jsonl` mit `"kind":"triage"` und `"phase":"triage"`, gehören zu keinem Issue und zählen in `factory-stats` und der Statistik der Seite in einem eigenen Abschnitt, nicht in den Zahlen der Issues. Ein kleineres Modell dafür: `models.triage` (unten).
- Die Repo-Gruppen sind nach ihrem am längsten wartenden Eintrag sortiert; Repos ohne offene Einträge zeigen nur ihren Kopf. Ist ein Repo nicht lesbar (Rechte, Tippfehler in `repos`), steht der Fehler im Kopf seiner Gruppe und die Zähler der Statusleiste sagen, dass sie unvollständig sind; die anderen Repos laden trotzdem.
- **Nichts wird gespeichert:** Die Seite leitet jeden Eintrag bei jedem Laden aus GitHub und den Lauf-Zusammenfassungen unter `runs/` im Datenordner ab und hält das Ergebnis pro Repo etwa 60 Sekunden vor. Pro Repo sind das zwei Aufrufe (eine GraphQL-Abfrage, die wartenden Workflow-Läufe), dazu bei Bedarf einer für die Plattform-Specs und einer je wartendem Lauf. Die Seite liest nur; sie schreibt nichts nach GitHub.
- Optionen einer Rückfrage, die Review-Zusammenfassung und die Secret-Namen kommen aus den strukturierten Feldern der Berichte (`factory-report`). Melden Läufe sie nicht, zeigt die Rückfrage nur ihren Titel, das Review bleibt eine Zeile, und Secret-To-dos entfallen.
- **Handeln vom Board** (statt auf GitHub zu wechseln):

  | Eintrag | Aktion | Was auf GitHub passiert |
  |---|---|---|
  | Rückfrage | Option wählen, Notiz dazu (optional); oder ohne Auswahl eine eigene Antwort | Kommentar im Issue; die Factory macht weiter wie nach einer Antwort auf GitHub (ein gewählter Buchstabe kommt mit dem Text der Option beim nächsten Lauf an) |
  | Review | **Änderung wünschen** mit Text | Kommentar im Issue; die Factory ändert denselben PR |
  | Fehlgeschlagen | **Erneut versuchen**, Hinweis optional | Kommentar im Issue; neuer Versuch |
  | Incident, Deploy kaputt | **An die Factory übergeben** | das Label `factory` wird gesetzt; die Factory prüft das Issue wie jedes andere |
  | To-do (Voraussetzung einer Plattform-Spec) | **Bestätigen**, nur solange das Factory-Issue der Spec mit einer Rückfrage wartet | Kommentar „Voraussetzung erledigt: …“ in diesem Issue; die Factory prüft erneut |
  | Spec (nicht übergeben) | **Übergeben** | neues Issue `<ID>: <Name>` mit der Zeile `Spec: …` und Label `factory`, wie `/to-factory` es anlegt |

  - **Nie vom Board:** Mergen, Deploys freigeben, Issues schließen, Specs ändern. Dafür bleiben die Links nach GitHub. Eine gestohlene Sitzung der Admin-Seite kann die Factory so höchstens in eine falsche Richtung schicken, was das Review auffängt, aber weder den Standard-Branch noch production ändern.
  - **Wer:** dieselben Logins wie bei der Triage: `allowedUsers` und der Login der Factory selbst. Wer nur in `admin.users` steht, sieht das Board ohne Knöpfe; eine Anfrage von ihm weist die Seite ab, und der Runner prüft den Login noch einmal.
  - **Wie:** Die Seite legt nur eine Anfrage ab (`actions/requests/<id>.json` im Datenordner, die id ist ein Hash über den Inhalt). Der Runner führt sie beim nächsten Durchlauf aus (spätestens nach `pollSeconds`) und schreibt mit seinem GitHub-Login. Jeder Kommentar beginnt mit dem unsichtbaren Marker `<!-- software-factory-board: <login> <id> -->` und endet mit der Zeile „Auf dem Board der Admin-Seite gesendet von `<login>`“. Der Runner zählt so einen Kommentar als Antwort des genannten Logins, wenn er ihm vertraut, und nur, wenn er selbst ihn geschrieben hat; derselbe Marker im Kommentar eines anderen Accounts zählt nicht. Text ist auf 2000 Zeichen begrenzt und geht als reiner Text über die Standardeingabe an `gh`, ohne HTML-Kommentare.
  - **Veraltet:** Eine Anfrage nennt den Stand, den das Board zeigte (Status und den Kommentar der Factory, auf den sie antwortet). Ist das Issue inzwischen weiter (anderer Status, neue Meldung der Factory, geschlossen), tut der Runner nichts, und am Eintrag bzw. im Kopf der Repo-Gruppe steht, warum. Dieselbe Anfrage zweimal ergibt einen Kommentar.
  - **Rückmeldung:** Bis der Runner gehandelt hat, steht an der Karte „angefragt …“ und im Detail „gesendet“; danach „Antwort … gesendet“ mit Link, bis das Issue weitergeht (z. B. sobald ein Platz frei ist), oder der Grund einer Abweisung bzw. ein Fehler. Ergebnisse zu Einträgen, die nicht mehr da sind (übergebene Spec, weitergegangenes Issue), stehen eine Viertelstunde im Kopf der Repo-Gruppe. Eine Karte, deren Aktion der Runner ausgeführt hat, verlässt die Reihe „Wartet auf dich“. Im Log steht je Aktion eine Zeile `admin:action` (Seite) und `board:action` (Runner) mit Login, Aktion, Ziel und Ergebnis, ohne den Text.
  - **Übergeben ohne Vorprüfung:** Das Issue entsteht ohne die lokale Vorprüfung von `/to-factory`. Die Prüfung der Factory wendet dieselben Regeln an; eine schwache Spec kommt als Rückfrage oder Ablehnung zurück. Abhängigkeiten nennt das Issue nicht, die Prüfung findet sie in der Spec.
- Alle Texte kommen als reiner Text auf die Seite: kein Markdown, keine Bilder von außen, Links nur mit `https`.

**Repos anbinden, einrichten, pausieren und abhängen (#49).** Ohne SSH, für jeden Login aus `admin.users`:

- **Anbinden:** Im Fenster **Repos** zeigt „Repos zum Anbinden zeigen“ die Repos, die noch nicht angebunden sind, die der GitHub-Login der Factory lesen kann und deren Besitzer bekannt ist: konfigurierte GitHub Apps, der Legacy-Login, die Besitzer schon angebundener Repos und die Einträge in `admin.repoOwners` (z. B. `"repoOwners": ["meine-firma"]`). Andere Repos bietet die Seite nicht an, und eine Anfrage für sie weist sie ab. **Anbinden** startet `scripts/add-repo.sh besitzer/repo` als eigene systemd-Unit, wie den Rollout: dieselben Schritte wie auf dem Server (Labels und Config-Eintrag, im Legacy-Modus auch die GitHub-Umgebungen sowie das optionale Board). Die Ausgabe steht unter der Statusleiste („Letzte Aktion“). Der Runner liest die Config bei jedem Durchlauf und übernimmt die Issues des Repos innerhalb einer Minute. Ein schon angebundenes Repo noch einmal anbinden ändert nichts und meldet Erfolg.
- **Nicht auf der Seite:** neue Projekte anlegen (`new-project.sh`, die nächsten Schritte sind ohnehin lokal) und den Betrieb auf diesem Server einrichten (`enable-operations.sh`, gibt Werte für Infisical aus).
- **Checkliste:** Im Fenster **Repos** steht unter jedem Repo „Einrichtung: vollständig“ oder, aufklappbar, was offen ist (derselbe Stand steht als Knopf im Kopf der Repo-Gruppe): Factory-Labels (alle aus `add-repo.sh`), GitHub-Umgebungen `staging` und `production` (nur Standard-Branch, production mit Pflicht-Prüfer), Board (entfällt ohne Board), `.factory/setup.json` (gültig, mindestens ein Check), `.factory/delivery.json`, ein Workflow, der factory-pipelines aufruft, `CODEOWNERS` für `.github/`, `.factory/delivery.json` und `deploy/`, die Variablen `INFISICAL_PROJECT_ID` und `INFISICAL_IDENTITY_ID` im Repo, die Zuordnung im Incident-Intake (wenn er an ist) und, wenn laut `docs/operations.md` eine Umgebung auf diesem Server läuft, der Betrieb hier mit dem Befehl `./scripts/enable-operations.sh --repo besitzer/repo`. Was für die Betriebsart nicht gilt (ausgeliefert, kein Dienst), steht als „entfällt“. **Reparieren** führt die Schritte des Anbindens noch einmal aus; was das nicht beheben kann, ist als „von Hand“ markiert. Die Checkliste liest nur und fragt GitHub höchstens alle 10 Minuten.
- **Pausieren:** Das Repo bleibt angebunden und sichtbar. Laufende Arbeit endet normal; danach startet die Factory dort nichts Neues: keine Läufe, keine Folgen des CI-Gates, kein Rebase und keine Aktualisierung von PRs im Review, keine Triage, keine neue Vorschau. Gespeichert als `paused` in der Config (mit Login und Zeit), also auch nach einem Neustart. Die Karte zeigt „Pausiert von … seit …“. **Fortsetzen** entfernt den Eintrag; wartende Issues starten beim nächsten Durchlauf. Von Hand: `./scripts/repo-control.sh pause|resume besitzer/repo`.
- **Abhängen:** abgewiesen, solange ein Lauf des Repos aktiv ist (am besten erst pausieren). Entfernt das Repo aus `repos`; seine Vorschauen beendet der Runner beim nächsten Durchlauf. Labels, Issues, Board-Einträge und GitHub-Umgebungen bleiben, erneutes Anbinden macht dort weiter. Ordnet `incidents.projects` noch ein Projekt dem Repo zu, sagt die Seite das. Von Hand: `./scripts/repo-control.sh detach besitzer/repo`.
- **Sicherheit:** dieselben Prüfungen wie bei den anderen Aktionen (Login aus `admin.users`, POST nur von der eigenen Seite, CSRF-Token). Der Repo-Name muss dem festen Muster `besitzer/name` entsprechen und in der Liste stehen, die die Seite angeboten hat; er geht als eigenes Argument an das Skript, nie in einen Shell-Befehl. Die Config schreibt nur `scripts/lib/config.sh`: unter einer Sperre, alle unbekannten Schlüssel bleiben, die Datei wird auf einmal ersetzt. Eine Aktion zur Zeit; je Aktion eine Zeile `admin:action` mit Login, Aktion, Repo und Ergebnis.

**In Arbeit, fertig und der Verlauf eines Issues.** Issues in Arbeit (übergeben, Prüfung, freigegeben, Bau mit dem aktuellen Schritt und der Nummer des Laufs, Abnahme, wartet auf `#…`) und fertige der letzten 7 Tage sind Zeilen der Zeitleiste; sie zählen nicht zu „Wartet auf dich“. **Ganzer Verlauf** im Detail klappt den Verlauf des gewählten Issues auf:

- jeder Lauf mit Phase, Modus (neu, Antwort, Änderungswunsch, Nacharbeit, Update …), Ergebnis, Dauer und Schritten; ein fehlgeschlagener Lauf mit dem Grund aus der Lauf-Zusammenfassung (bereinigt), ein Lauf mit Rückfrage oder Zusammenfassung aufklappbar;
- jede Lücke dazwischen benannt: **wartet auf dich** (Rückfrage, abgelehnt, fehlgeschlagen, Review), **Warteschlange** (kein freier Platz), **wartet auf CI** (Abnahme bzw. Update bestanden, der Runner wartet nur noch auf die Checks), **wartet auf Abhängigkeiten**, **pausiert** (Nutzungslimit);
- eine Summenzeile (Agent, wartet auf dich, Warteschlange, wartet auf CI, anderes Warten), deren Teile genau die Gesamtzeit ergeben, und Links auf Issue, PR, CI und Vorschau.

Grundlage ist `events.jsonl` im Datenordner: Der Runner schreibt dort jeden Statuswechsel eines Issues als eine Zeile, z. B. `{"t":"2026-12-10T09:07:20.512Z","repo":"acme/shop","issue":85,"from":"checking","to":"approved"}`, beim Status `waiting` mit `"needs":[91]`. Er erfasst Wechsel, die er selbst setzt, und solche, die der Agent oder ein Mensch gesetzt hat, beim nächsten Durchlauf (also bis zu `pollSeconds` später). Ändert sich nichts, entsteht keine Zeile, auch nicht nach einem Neustart. Kurze Lücken unter 2 Minuten direkt an einem Lauf zählen zum Lauf (Takt des Runners). Für Issues, die älter sind als die Datei, baut die Seite den Verlauf im Detail aus den Label-Wechseln und Kommentaren auf GitHub; Kommentare von Menschen stehen darin mit Login und Link, ohne Inhalt. Das kostet für das gewählte Issue eine lesende GraphQL-Abfrage (Titel, PR, Label-Wechsel), die etwa eine Minute vorgehalten wird; die Zeitleiste selbst fragt GitHub nicht je Issue.

**Statistik.** Im Drilldown **Statistik** stehen die Zahlen von `factory-stats` für ein gewähltes Repo und die letzten 7, 14, 30 oder 90 Tage, jeweils neben derselben Zahl für die Tage davor, oder für dieselbe Anzahl Tage vor und ab einem gewählten Datum (z. B. einem Rollout). Die Seite und `factory-stats` rechnen mit demselben Code (`admin/stats.ts`); unter der Tabelle stehen die beiden Aufrufe von `factory-stats`, die dieselben Zahlen liefern. Neu sind die **Durchlaufzeit bis Merge** und ihre Teile **wartet auf dich**, **Warteschlange** und **wartet auf CI** (je Median über die im Zeitraum gemergten Issues), außerdem die **Zeit je Bau-Schritt** (Architektur, Umsetzung, Tests; Median über die Bau-Läufe, aus den Schritt-Meldungen des Agents) und die **Wartezeit auf CI je Commit** (vom Push bis zum Ergebnis des CI-Gates, mit der Zahl roter und ergebnisloser Gates). Sie kommen aus `events.jsonl` und erscheinen erst für Zeiträume, die nach deren erster Zeile beginnen; davor steht „–“.

**Gesundheit je Repo und Kapazität des Servers.** Der Kopf jeder Repo-Gruppe zeigt neben dem Deploy-Stand, soweit die Quelle eingerichtet ist:

- **Checks** von healthchecks.io (App-Bereitschaft, Backup, Restore-Test) mit Zustand (ok, ÜBERFÄLLIG, AUSGEFALLEN, pausiert, nie gepingt) und der Zeit des letzten Pings, also schon bevor der Incident-Intake ein Issue öffnet. Zugeordnet wird wie beim Intake (`incidents.projects`, Tag des Checks, Namensanfang `<projekt>-`). Checks ohne beobachtetes Repo stehen unter **System → Checks ohne Repo**. Die Seite hat keinen Schlüssel: Der Runner schreibt beim Intake den Zustand aller Checks (Name, Slug, Tags, Status, letzter Ping, keine Ping-URL) in `runner.json`, die Seite liest ihn dort. Ohne `HEALTHCHECKS_API_KEY` oder ohne `incidents.enabled` fehlt die Zeile; ist healthchecks.io nicht erreichbar, steht der letzte Stand mit einem Hinweis da.
- **factory-pipelines:** die Version, die die Workflows auf dem Standard-Branch aufrufen (eine SHA mit Kommentar `# vX.Y.Z` zählt als diese Version), neben der neuesten Veröffentlichung (höchstens einmal pro Stunde von GitHub) und ein Link auf den offenen Bump-PR (den der Factory, sonst einen von Renovate). Repos ohne Aufruf zeigen nichts.
- **Grafana ↗** auf das Dashboard „Projekt“ des Repos, wenn `observability.domain` gesetzt ist (Projektname aus `incidents.projects`, sonst der Name des Repos).

Die Kachel **Server-Kapazität** (unter **System**) rechnet wie `conventions/README.md`: Arbeitsspeicher des Servers, davon `maxParallel` × `containerMemory` für Agent-Läufe, 1,5 GB Observability (nur mit `observability.domain`), 1 GB System, Runner und Proxy, 0,5 GB je offene Vorschau und die Speicherlimits der laufenden Container der Umgebungen auf diesem Server (Compose-Projekte `<projekt>-<umgebung>`); der Rest ist die Reserve. Dazu die Belegung der Platte, die Größe des Datenordners und von Docker. Sie warnt, wenn die Reserve unter 1 GB fällt (dann gehört die nächste Umgebung auf eine eigene VM) oder die Platte zu mehr als 85 % voll ist, und nennt Container ohne Speicherlimit. Mit Observability-Stack verlinkt sie auf das Dashboard in Grafana.

## 7. Deinen Rechner vorbereiten

Ab hier arbeitest du **auf deinem Rechner**. Die Specs schreibst du lokal mit Claude Code; die Factory bekommt nur das fertige Ergebnis.

Klone das Factory-Repo auch lokal und installiere die lokalen Skills:

```bash
git clone https://github.com/thorsten-reitz/software-factory.git
cd software-factory
./scripts/install-local-skills.sh
```

Unter **Windows** führst du das Skript in Git Bash aus. Aus PowerShell heraus geht es so, denn `bash` allein kennt PowerShell meist nicht:

```powershell
& "C:\Program Files\Git\bin\bash.exe" ./scripts/install-local-skills.sh
```

Das Skript legt unter Windows Verzeichnis-Junctions statt symbolischer Links an. Dafür brauchst du weder Admin-Rechte noch den Entwicklermodus. Vorhandene, nicht verknüpfte Skills sichert es nach `~/.claude/skills-backup`.

Danach hast du in jedem Projekt diese Befehle in Claude Code (eine laufende Claude-Code-Sitzung vorher neu starten):

- `/init`: richtet ein Projekt ein (Produktbeschreibung, Stack, Design, Feature-Liste)
- `/write-spec`: erarbeitet mit dir im Interview die Spezifikation für ein Feature
- `/to-factory`: übergibt eine fertige Spec als GitHub Issue an die Factory
- `/document-architecture`: hält im Projekt fest, wie es gebaut ist (`docs/architecture.md`), und prüft das Dokument später gegen den Code

Die Skills sind Verknüpfungen auf diesen Ordner. Updates holst du dir mit `git pull` darin. **Verschieb oder lösch den Ordner danach nicht**, sonst findet Claude Code die Skills nicht mehr. Hast du ihn doch verschoben, führ `./scripts/install-local-skills.sh` am neuen Ort einfach noch einmal aus.

## 8. Ein Projekt anbinden

Die Factory arbeitet nur in Repos, die du ihr ausdrücklich gibst. Dabei legt sie die Status-Labels und die Labels `incident` und `deploy-failed` im Repo an, dazu die GitHub-Umgebungen `staging` und `production` für Deploys (nur Branch `main`, production zusätzlich mit deiner Freigabe), trägt es in ihre Konfiguration ein und verknüpft es mit dem GitHub-Board, wenn eins eingetragen ist (optional, Schritt 5; anlegen nur mit `--new-board`).

### Neues Projekt (empfohlen)

Der schnellste Weg ist die Projekt-Vorlage. Wechsle auf deinem Rechner in den Ordner, in dem das Projekt liegen soll (z. B. `~/Projects`), und sag dem Skript, wo dein Server ist. Einen Projektordner musst du nicht vorher anlegen, das Skript erstellt ihn selbst:

```bash
export FACTORY_SERVER=root@DEINE-SERVER-IP
~/software-factory/scripts/new-project.sh mein-projekt
```

(Den Pfad zum Skript passt du an den Ort an, an den du die Factory in Schritt 7 geklont hast.)

Das Skript erledigt drei Dinge auf einmal:

1. Es legt auf GitHub ein privates Repo aus der Vorlage an. Mit `--public` am Ende wird es öffentlich.
2. Es klont das Repo in den aktuellen Ordner.
3. Es bindet das Repo per SSH an deine Factory an, inklusive Labels (und Board, falls eins eingetragen ist).

Dann im neuen Projektordner:

1. Leg eine kurze Projektbeschreibung als `docs/briefing.md` ab: Was soll entstehen, für wen, was ist wichtig?
2. Starte Claude Code und führe `/init` aus. Claude stellt dir Fragen und legt daraus Produktbeschreibung, Stack, Design-Vorgaben und die Feature-Liste an, inklusive `.factory/setup.json` mit den Befehlen für Installation, Start und Prüfungen.
3. Prüf das Ergebnis und push es.

### Bestehendes Repo

Ein Repo, das es schon gibt, bindest du auf der Admin-Seite an (**System → Repos**, Schritt 6d), oder **auf dem Server**:

```bash
cd /opt/software-factory
./scripts/add-repo.sh dein-github-name/dein-repo
```

Führ danach im Projekt auf deinem Rechner ebenfalls `/init` aus, damit die Factory Stack und Prüfbefehle kennt.

Für jedes weitere Projekt wiederholst du einfach einen der beiden Wege; einen Neustart der Factory brauchst du nicht. Mit Board landen alle Repos auf demselben.

### Betrieb auf dem Factory-Server (staging bzw. production hier)

Läuft eine Umgebung des Projekts auf dem Factory-Server (Stufe `compose` oder `kamal`), richtet ein Skript alles Nötige ein: Repo anbinden, Host-Skripte von [factory-pipelines](https://github.com/thorsten-reitz/factory-pipelines), Infisical-CLI, die Host-Identität für Infisical (verschlüsselt mit `systemd-creds`), Deploy-Schlüssel und die Zuordnung für den Incident-Intake:

```bash
cd /opt/software-factory
./scripts/enable-operations.sh --repo dein-github-name/dein-repo
```

Vorher legst du in Infisical die Maschinen-Identität des Servers an (Universal Auth, Lesezugriff auf die Umgebungen, die hier laufen); das Skript fragt Client-ID und -Secret ab. Am Ende gibt es `DEPLOY_HOST`, `DEPLOY_HOST_KEY` und beim ersten Mal den privaten `DEPLOY_SSH_KEY` aus: diese Werte trägst du in Infisical in beide Umgebungen ein. Für jedes weitere Projekt auf diesem Server reicht derselbe Aufruf mit dem anderen Repo; Schlüssel und Identität bleiben.

## 9. Die erste Aufgabe übergeben

1. In Claude Code: `/write-spec`. Claude arbeitet die Spec im Interview mit dir aus und legt sie unter `features/PROJ-1-name/spec.md` ab.
2. Lies die Spec durch. **Die Spec ist der Vertrag:** Die Factory entwickelt genau das, was drinsteht, und ändert sie nie.
3. Commit und push.
4. `/to-factory`. Prüft die Spec zuerst lokal mit denselben Regeln wie die Factory (Widersprüche, fehlende Verträge zu anderen Features, offene Voraussetzungen, nicht gemergte Abhängigkeiten), damit du Probleme in der Spec behebst, bevor sie zur Rückfrage im Issue werden. Danach legt es ein GitHub Issue mit dem Label `factory` an, das auf die Spec zeigt.

Innerhalb einer Minute übernimmt die Factory. Den Fortschritt siehst du am Label des Issues, auf der Admin-Seite und, falls eingerichtet, auf dem GitHub-Board:

| Status | Was passiert | Was du tust |
|---|---|---|
| **Neu** | Issue wurde angelegt | – |
| **In Prüfung** | Ein Agent prüft, ob die Spec testbar und widerspruchsfrei ist, und schreibt Testszenarien | – |
| **Rückfrage** | Etwas ist unklar | Im Issue antworten |
| **Abgelehnt** | So nicht umsetzbar | Spec überarbeiten, pushen, im Issue kommentieren |
| **Wartet** | Geprüft, braucht aber Features, die an die Factory übergeben und noch nicht gemergt sind. Sobald sie gemergt sind, gleicht ein kurzer Prüflauf die Spec mit dem neuen Stand ab, dann wird gebaut. Wird eine Abhängigkeit ohne Merge geschlossen, kommt eine Rückfrage | – (du kannst also mehrere aufeinander aufbauende Features auf einmal übergeben) |
| **Freigegeben** | Wartet auf einen freien Platz | – |
| **In Arbeit** | Ein zweiter Agent entwickelt: Architektur, Umsetzung, Tests | – |
| **Abnahme** | Ein dritter, unabhängiger Agent testet die Szenarien im Browser. Der Entwickler-Agent hat sie nie gesehen. Findet er Fehler, geht es zurück in die Arbeit (höchstens zweimal). Ist es danach immer noch nicht bestanden, landet der PR mit dem deutlichen Hinweis „Abnahme nicht bestanden“ bei dir. Parallel dazu wartet der Runner auf die CI des PRs (Schritt „Wartet auf CI“): Review gibt es erst mit grünen Checks; rote Checks gehen mit ihrem Log zurück in die Arbeit (höchstens zweimal je Freigabe) | – |
| **Review** | Pull Request mit Belegen (und Vorschau, wenn die App eine hat) ist fertig, der Branch auf dem aktuellen Stand, CI grün. Wird inzwischen etwas anderes gemergt und der PR veraltet (die Pflicht-Checks verlangen einen aktuellen Branch), lässt die Factory ihn von GitHub rebasen; der PR bleibt im Review (Schritt „Wartet auf CI“), ohne Kommentar, und nur rote Checks danach starten einen Agent-Lauf. Bei einem Konflikt (oder in Repos ohne Pflicht-Checks) rebased ein kurzer Agent-Lauf und meldet wieder Review, sobald CI grün ist; das Issue steht so lange auf **In Arbeit** | Prüfen und mergen. Den Branch nicht selbst aktualisieren und nicht den Standard-Branch hineinmergen. Hat das doch jemand getan, prüft die Factory die fremden Commits erneut, statt den Lauf scheitern zu lassen |
| **Fertig** | Gemergt | – |
| **Fehlgeschlagen** | Technisch hängen geblieben | Im Issue kommentieren, dann versucht die Factory es erneut |
| **Pausiert** | Nutzungslimit von Claude Code erreicht. Bis zum Reset startet die Factory für kein Issue einen Lauf. Danach setzt sie den Lauf automatisch fort, mit derselben Session und demselben Arbeitsstand (höchstens fünfmal) | – |

Bei jeder Rückfrage, Ablehnung oder Fehlermeldung genügt ein Kommentar im Issue. Die Factory sieht ihn beim nächsten Durchlauf und macht weiter.

**Bugs** brauchen keine Spec: Leg ein Issue mit dem Label `factory` an und beschreib, was falsch ist und was du stattdessen erwartest.

## 10. Ergebnis prüfen und mergen

Im Pull Request findest du, was umgesetzt wurde, jedes Akzeptanzkriterium mit Ergebnis, die Annahmen der Factory, die Ergebnisse der Prüfungen, Screenshots und den Bericht der Abnahme. Ganz unten steht eine Einschätzung: „Sicher“ oder „Bitte genau prüfen“.

**Vorschau:** Für jeden Pull Request startet die Factory die App auf deinem Server. Den Link postet sie als Kommentar, sobald die App auf HTTP antwortet, z. B. `https://vorschau.deine-domain.de:4001` (mit Domain, siehe Schritt 6b) oder `http://DEINE-SERVER-IP:4001` (ohne). Login: Nutzer `factory`, das Passwort steht auf dem Server:

```bash
jq -r .preview.password /etc/software-factory/config.json
```

Standardmäßig läuft eine Vorschau gleichzeitig (`preview.max`). Nach Merge oder Schließen des Pull Requests wird sie entfernt. Projekte ohne Web-Oberfläche (Bibliothek, CLI, Worker) setzen in `.factory/setup.json` `"preview": false`: Dann startet die Factory keine Vorschau und postet keinen Link. Stürzt eine Vorschau ab, gibt es ebenfalls keinen Link; die Factory versucht es pro Stand höchstens zweimal (`preview:crashed` im Log). Läuft sie, antwortet aber 10 Minuten lang nicht auf HTTP, beendet die Factory sie (`preview:no-http`). Die Vorschau bekommt keine Zugangsdaten: Der Code der App kann weder auf GitHub noch auf Claude zugreifen.

> Ohne Domain läuft die Vorschau über einfaches HTTP. Das Passwort hält Zufallsbesucher fern, wird aber unverschlüsselt übertragen. Richte deshalb am besten HTTPS ein (Schritt 6b) und zeig über die Vorschau keine echten Kundendaten.

Gefällt dir etwas nicht, schreib es ins Issue. Die Factory arbeitet dann am selben Pull Request weiter. Passt alles, mergst du. **Gemergt wird immer von dir, nie von der Factory.**

## 11. Messen und verbessern

Jeder Lauf wird mit Dauer, Schritten und Ergebnis gespeichert. Auswertung auf dem Server:

```bash
factory-stats                          # alles
factory-stats --tage 7                 # letzte Woche
factory-stats --seit 2026-11-20        # ab einem Datum, z. B. seit einer Änderung
factory-stats --modell build=sonnet    # nur Issues, deren Bau mit diesem Modell lief (siehe "Modell und Aufwand je Phase")
```

Du siehst unter anderem die Laufzeit pro Aufgabe, wie oft die Prüfung zurückfragt, wie oft die Abnahme beim ersten Mal besteht, die Zeit je Bau-Schritt und wie lange auf CI gewartet wurde.

**Verbesserungs-Lauf:** Die Factory kann ihre eigenen Läufe auswerten und konkrete Änderungen an Playbook und Skills vorschlagen:

```bash
factory-improve
```

Ein Agent schaut sich Metriken, Rückfragen, Abnahme-Befunde und deine Änderungswünsche an. Findet er ein Muster mit mindestens zwei Belegen, öffnet er einen Pull Request in **deiner Kopie** des Factory-Repos (`factoryRepo` in der Konfiguration). Sonst legt er ein Issue mit der Auswertung an. Sinnvoll wird das ab etwa 20 Läufen.

Hast du einen Verbesserungs-PR gemergt, veröffentlichst du eine neue Version und holst sie auf den Server (Abschnitt 11b):

```bash
factory-rollout
```

> Wohin Verbesserungs-PRs gehen, steht in `factoryRepo` in `/etc/software-factory/config.json`. Gehört das geklonte Repo dem GitHub-Login des Servers (Hinweis in Schritt 3), trägt `add-repo.sh` es automatisch ein; sonst trägst du es dort selbst ein.

## 11b. Veröffentlichungen, Rollout und Weg zurück

Die Factory hat Versionen: Tags `vX.Y.Z` mit Notizen auf GitHub und einem fertigen Job-Image in der Registry. Der Server holt eine Version, statt `main` zu nehmen und das Image selbst zu bauen. Zwei Server mit derselben Version haben dasselbe Image, und es gibt einen Weg zurück.

**Eine Version veröffentlichen.** Auf GitHub im Factory-Repo: **Actions → release → Run workflow**, Branch `main`, Version z. B. `v1.3.0` (höher als die letzte). Der Workflow

1. führt die Tests aus (`node --test runner/main.test.ts admin/main.test.ts scripts/pipelines-version.test.ts`),
2. baut das Job-Image aus `image/Dockerfile` und veröffentlicht es als `ghcr.io/<besitzer>/<repo>/job:v1.3.0`,
3. legt den Tag auf genau diesem Commit an und eine GitHub-Veröffentlichung mit erzeugten Notizen (die PRs seit der letzten Version).

Sind die Tests rot oder scheitert der Build, gibt es weder Tag noch Veröffentlichung; das Image-Tag entsteht erst nach grünen Tests. Der Workflow nutzt nur `github.repository` und optional die Repository-Variablen `JOB_IMAGE` (anderer Image-Name) und `IMAGE_PLATFORMS` (Standard `linux/amd64`, für ARM-Server `linux/amd64,linux/arm64`); in einem Fork funktioniert er ohne Änderung.

**Nicht umkehrbare Änderungen** (z. B. ein neues Format einer Datei im Datenordner, die eine ältere Version nicht mehr lesen kann) stehen in den Notizen unter der festen Überschrift **Not reversible**. Zwei Wege dahin: den PR mit dem Label `not-reversible` versehen (einmal anlegen: `gh label create not-reversible -R <besitzer>/<repo>`; `.github/release.yml` sortiert solche PRs unter die Überschrift), oder beim Start des Workflows das Feld `not_reversible` ausfüllen. Die Notizen lassen sich auf GitHub auch nachträglich ergänzen; die Admin-Seite liest sie bei jedem Abruf neu (höchstens alle 10 Minuten).

**Das Image ist öffentlich.** Es enthält Claude Code, Werkzeuge, Playbook und Skills, keine Secrets und keine Projektinhalte. Eine neue Paket-Seite auf GitHub ist zunächst privat: nach der **ersten** Veröffentlichung einmal auf GitHub unter deinem Profil → **Packages** → `<repo>/job` → **Package settings** → **Change visibility** → **Public**. Soll es privat bleiben, meldet sich der Server einmal an der Registry an, mit einem Personal Access Token (classic) nur mit dem Recht `read:packages`:

```bash
echo DEIN_TOKEN | sudo docker login ghcr.io -u DEIN-GITHUB-NAME --password-stdin
```

Docker speichert die Anmeldung unter `/root/.docker/config.json`; `factory-rollout` lädt das Image danach ohne weiteres Zutun.

**Eine Version auf den Server holen.** Am einfachsten auf der Admin-Seite mit **Rollout auf vX.Y.Z** (nur, solange kein Lauf aktiv ist; die Seite zeigt vorher die Notizen aller Versionen zwischen der laufenden und der neuesten). Oder auf dem Server:

| Befehl | Was er tut |
|---|---|
| `factory-rollout` | neueste Veröffentlichung: Image laden, Code auschecken, Units aktualisieren, Runner und Admin-Seite neu starten. Gibt es noch keine, wie `--main` |
| `factory-rollout v1.2.0` | genau diese Version, auch eine ältere |
| `factory-rollout --previous` | die Version, die vorher lief (der Knopf **Zurück zu …** auf der Admin-Seite) |
| `factory-rollout --main` | wie früher: `main` holen und das Image auf dem Server bauen. Für die Entwicklung und für Server ohne Zugang zur Registry |
| `factory-rollout --status` | installierte, vorige und neueste Version, die Images auf dem Server |

Auf dem Server gebaut wird bei einer Version nichts. Ausnahme: Projekte mit eigenem `.factory/Dockerfile`; deren Images baut der Runner beim nächsten Lauf auf dem neuen Job-Image neu (ihr Tag enthält die ID des Job-Images). Das Image der vorigen Version bleibt bis zum nächsten Rollout auf dem Server, ältere löscht der Rollout. Was installiert ist, steht in `/var/lib/software-factory/release.json`. Der Code liegt auf dem Branch `factory-release` (Upstream ist der Tag); ein Rollout schlägt fehl, solange im Factory-Ordner lokale Änderungen liegen.

**Der Weg zurück.** Macht eine Version Probleme: auf der Admin-Seite **Zurück zu vX.Y.Z** oder `sudo factory-rollout --previous`. Das stellt Code, Units und Job-Image der vorigen Version wieder her, mit denselben Schutzregeln wie der Rollout (kein Lauf aktiv, Haltesignal, `admin:action` im Log mit beiden Versionen). Ist eine der Versionen, die damit zurückgenommen werden, als **Not reversible** markiert, zeigt die Seite das, bevor sie nach der Bestätigung fragt; die Daten im Datenordner bleiben dann im neuen Format. Nach dem Weg zurück bietet die Seite wieder den Rollout auf die neueste Version an, nicht noch einen Schritt zurück.

**Schlägt ein Rollout fehl,** steht die Ausgabe auf der Admin-Seite unter der Aktion (bzw. in der Konsole). Lässt sich das Image nicht laden, ist nichts geändert: Workflow noch nicht fertig, Image privat (siehe oben) oder Registry nicht erreichbar (`factory-rollout --main`). Bricht er später ab, zeigt `sudo factory-rollout --status` den Stand; `sudo factory-rollout --previous` oder `sudo factory-rollout <version>` führt zurück. Reagiert die Admin-Seite nicht mehr, geht das per SSH genauso.

**Vom alten Rollout umsteigen** (Server, der noch mit `git pull` auf `main` arbeitet): einmal auf dem Server

```bash
cd /opt/software-factory && sudo git pull --ff-only && sudo ops/rollout.sh
```

Das holt die neueste Veröffentlichung und ersetzt den Befehl `factory-rollout` durch die neue Fassung. Eine vorige Version gibt es danach noch nicht; die entsteht mit dem nächsten Rollout.

## 12. Einstellungen

Die Konfiguration liegt in `/etc/software-factory/config.json`. Die wichtigsten Werte:

| Feld | Standard | Bedeutung |
|---|---|---|
| `maxParallel` | `2` | Wie viele Agent-Läufe gleichzeitig laufen (Prüfung, Entwicklung, Abnahme, Verbesserung, Triage), über alle Repos zusammen |
| `model` | `opus` | Modell für alle Agents, soweit `models` für eine Phase nichts anderes sagt |
| `models` | leer | Modell und Aufwand je Phase, siehe unten. Ohne Einträge ändert sich nichts |
| `language` | `de` | Factory-Sprache: Admin-Seite, Spalten des GitHub-Boards (falls eingerichtet) und Hinweise auf dem Server (`de` oder `en`). Die Sprache der Ausgaben in einem Projekt (Issues, PRs, Dokumente) steht in dessen `.factory/setup.json` → `language`, siehe README |
| `jobTimeoutMinutes` | `90` | Danach wird ein Lauf abgebrochen |
| `ciWaitMinutes` | `60` | So lange wartet der Runner nach einem Push auf ein Ergebnis der CI-Checks des PRs; danach ist das Issue fehlgeschlagen (ein Kommentar startet einen neuen Versuch) |
| `containerMemory` | `3g` | Arbeitsspeicher pro Agent-Container |
| `preview.max` | `1` | Gleichzeitige Vorschauen |
| `preview.domain` | leer | Subdomain für HTTPS-Vorschauen (Schritt 6b) |
| `preview.domainBlock` | `true` | `false`: Die Factory bedient die Vorschau-Domain auf Port 443 nicht selbst, weil ein anderer Dienst sie über `sites.d` bedient (Schritt 6b) |
| `admin.repoOwners` | `[]` | Weitere GitHub-Accounts oder Organisationen, deren Repos die Admin-Seite zum Anbinden anbietet (zusätzlich zum Login der Factory und den Besitzern angebundener Repos, Schritt 6d) |
| `paused` | leer | Pausierte Repos mit Login und Zeit, z. B. `{"dein-name/dein-repo": {"by": "dein-name", "at": "…"}}`. Schreibt die Admin-Seite bzw. `scripts/repo-control.sh`; die Factory startet dort nichts Neues (Schritt 6d) |
| `project` | leer (aus) | GitHub-Projects-Board, z. B. `{"owner": "dein-name", "number": 1}`. Optional: Ohne steht der Status in den Labels und auf der Admin-Seite; nicht erreichbar wird einmal gemeldet, die Factory arbeitet weiter (Schritt 5) |
| `allowedUsers` | `[]` | Weitere GitHub-Nutzer, deren Antworten und Änderungswünsche die Factory annimmt. Dein eigener Login zählt immer |
| `pipelinesRepo` | `thorsten-reitz/factory-pipelines` | Repo der CI/CD-Workflows. Für jede neue Veröffentlichung öffnet die Factory in jedem Repo, das eine ältere Version aufruft, einen Bump-PR auf `factory/pipelines-<version>` (im Factory-Repo die Zeile `conventions/pipelines-version`); merge ihn selbst. Leer (`""`): aus |
| `improve.everyDays` | `0` (aus) | Automatischer Verbesserungs-Lauf alle X Tage. Sonst nur mit `factory-improve` |
| `heartbeatUrl` | leer (aus) | Ping-URL eines healthchecks.io-Checks, der Runner meldet sich nach jedem Durchlauf (Schritt 6c) |
| `observability.domain` | leer (aus) | Domain für Grafana und den Log- und Metrik-Empfang; gesetzt richtet `setup.sh` den Observability-Stack ein (Schritt 6c) |
| `incidents.enabled` | `false` | Alarme von healthchecks.io und Grafana als Issues mit Label `incident` (Schritt 6c) |
| `incidents.projects` | – | Projektname → Repo, z. B. `{"meine-app": "dein-name/meine-app"}` |
| `incidents.fallbackRepo` | leer | Repo für Alarme ohne zugeordnetes Projekt |

**Modell und Aufwand je Phase (`models`).** Für jede Phase lassen sich das Modell (`model`, ein Alias wie `opus`, `sonnet`, `haiku` oder ein voller Modellname) und der Aufwand (`effort`, das Reasoning-Budget von Claude Code: `low`, `medium`, `high`, `xhigh`, `max`) festlegen:

```json
"model": "opus",
"models": {
  "check":  { "model": "opus", "effort": "high" },
  "build":  { "effort": "high" },
  "accept": { "model": "opus" },
  "update": { "model": "sonnet" },
  "triage": { "model": "sonnet", "effort": "medium" }
}
```

- Phasen: `check` (Prüfung), `build` (Bau, auch Nacharbeit, Änderungswunsch, CI rot), `accept` (Abnahme), `update` (die kurzen Läufe, die nur den Branch aktualisieren oder einen Konflikt lösen: Modus `update` und `reverify`) und `triage` (Einschätzung von Abhängigkeits-Updates auf der Admin-Seite, Abschnitt 6d).
- Jeder Eintrag und jedes Feld ist optional. Was fehlt, kommt aus `model` bzw. dem Standard-Aufwand von Claude Code (dann wird kein `--effort` übergeben). `update` und `triage` ohne Eintrag nehmen `model`, nicht den Eintrag einer anderen Phase.
- Eine unbekannte Phase, ein unbekanntes Feld oder ein Aufwand, den Claude Code im Job-Image nicht annimmt (der Runner fragt `claude --help` im Image), ist ein Konfigurationsfehler: Der Runner startet nicht (Exit-Code 78), die Admin-Seite zeigt den Fehler. Ändert sich die Konfiguration im Betrieb auf einen ungültigen Wert, arbeitet der Runner mit der letzten gültigen weiter (`config:warning` im Log). Ein Aufwand, den ein Modell nicht kennt, senkt Claude Code selbst auf die nächste kleinere Stufe.
- Jeder Lauf hält Modell und Aufwand fest, mit denen er tatsächlich lief: in `metrics.jsonl` (`model`, `effort`, `null` = Standard), in der Lauf-Zusammenfassung unter `runs/` und im Log (`job:started`, `job:finished`). Eine Fortsetzung nach dem Nutzungslimit läuft mit Modell und Aufwand des unterbrochenen Laufs, auch wenn sich die Konfiguration inzwischen geändert hat.
- **Vergleichen:** Ändere das Modell einer Phase an einem bestimmten Tag und vergleiche dann den Zeitraum davor mit dem danach, z. B. `factory-stats --seit 2026-12-01 --bis 2026-12-15 --modell build=opus` gegen `factory-stats --seit 2026-12-15 --modell build=sonnet` (`--aufwand build=high` entsprechend; `default` steht für „ohne Angabe“). Gezählt werden alle Läufe der Issues, deren Läufe dieser Phase mit diesem Modell liefen, damit auch die Folgen in späteren Phasen sichtbar werden (z. B. mehr Rückgaben aus der Abnahme). Unter „Modelle je Phase“ zeigt `factory-stats`, welche Modelle im Zeitraum liefen. Die Factory empfiehlt kein anderes Modell; die Prüfung schreibt die Testszenarien, auf denen die Abnahme aufbaut, und ist die Phase, bei der ein kleineres Modell am vorsichtigsten zu erproben ist.
| `releaseImage` | leer | Job-Image der Veröffentlichungen ohne Tag. Leer: `ghcr.io/<besitzer>/<repo>/job` aus dem Repo, aus dem der Server holt (`origin`). Nur nötig, wenn im Workflow `JOB_IMAGE` gesetzt ist (Abschnitt 11b) |

Nach Änderungen: `systemctl restart software-factory`.

Der Standard `maxParallel: 2` passt zu einem Server mit 8 GB: zwei Läufe mit je bis zu 3 GB plus eine Vorschau. Mehr Parallelität braucht mehr Arbeitsspeicher und verbraucht vor allem schneller deine Claude-Limits. Mit einem Pro-Abo ist `1` die sicherere Wahl.

## 13. Absichern

- **Firewall:** Erlaube nur SSH und die Vorschau-Ports:

  ```bash
  ufw allow OpenSSH
  ufw allow 80,443/tcp      # nur nötig mit HTTPS-Vorschau (Zertifikat)
  ufw allow 4001:4003/tcp
  ufw enable
  ```

  Alternativ geht das auch über eine Firewall deines Hosters, falls er eine anbietet.
- **SSH-Key statt Passwort:** Hinterlege deinen SSH-Key (`ssh-copy-id root@DEINE-SERVER-IP` oder in der Oberfläche deines Hosters) und schalte danach die Passwort-Anmeldung ab.
- **Zugangsdaten:** Token und Vorschau-Passwort liegen nur in `/etc/software-factory/` (nur für root lesbar). Teil diese Dateien nie und häng sie nie an ein Issue.
- **Wer darf mitreden:** Die Factory nimmt Antworten und Änderungswünsche nur von dir an (und von Personen unter `allowedUsers`). Kommentare anderer ignoriert sie und zeigt sie dem Agent nicht. Aufgaben einstellen kann jeder, der im Repo Labels setzen darf. Bind trotzdem zuerst private Repos an.
- **Freigabe für production:** Im App-Modus richtet ein menschlicher Repo-Administrator die Umgebungen und Freigaben ein. Im Legacy-Modus trägt `add-repo.sh` den Besitzer des Repos als Pflicht-Prüfer der Umgebung `production` ein. Läuft die Factory auf dem Server unter deinem eigenen GitHub-Login, könnte ein Agent mit diesem Token Deploys theoretisch selbst freigeben. Sicherer ist ein eigener GitHub-Account für die Factory (dann `allowedUsers` mit deinem Login). In privaten Repos ohne GitHub Pro/Team legt `add-repo.sh` production ohne Pflicht-Freigabe an und sagt das; starte production-Deploys dann nur von Hand.
- **Observability:** Grafana hat einen eigenen Login, Logs und Metriken nimmt der Server nur mit dem Zugang je Host an (`factory-obs ingest-user`). Die Zugänge liegen wie alles andere unter `/etc/software-factory/`.

## 14. Wenn etwas hakt

| Problem | Lösung |
|---|---|
| Nichts passiert nach `/to-factory` | `journalctl -u software-factory -f` ansehen. Hat das Issue das Label `factory`? Ist das Repo mit `add-repo.sh` angebunden? |
| `config:error … Weder CLAUDE_CODE_OAUTH_TOKEN noch ANTHROPIC_API_KEY` | Schritt 4 wiederholen, dann `systemctl restart software-factory` |
| Admin-Seite nicht erreichbar | DNS-Eintrag prüfen (Schritt 6d), `factory-admin status`. Zeigt GitHub einen Fehler zur `redirect_uri`, stimmt die Callback-URL der OAuth App nicht. „403 Forbidden“ nach dem Login: Dein Login fehlt in `admin.users`: `sudo factory-admin configure` |
| `config:error … Job-Image … fehlt`, Runner steht | Das Job-Image wurde gelöscht, meist durch `docker image prune -a` oder `docker system prune -a` (es wird nur während der Läufe benutzt). Neu holen: `factory-rollout` (bzw. `factory-rollout --main` auf einem Server, der `main` nutzt) oder auf der Admin-Seite **Rollout** (der Knopf **Runner neu starten** allein reicht nicht). Kommt es wieder, löscht ein Aufräum-Job es regelmäßig: `grep -rn prune /etc/cron* /var/spool/cron` zeigt ihn, z. B. `/etc/cron.d/docker-image-prune`. In dessen Zeile nach `prune` den Filter `--filter "label!=software-factory.keep"` ergänzen (mit `nano`, gerade Anführungszeichen); das Job-Image und die Projekt-Images tragen dieses Label. `setup.sh` warnt bei solchen Jobs ohne den Filter |
| Beim Token-Einfügen landet ein Teil als Befehl in der Shell | Der Token wurde umgebrochen. `history -c` ausführen (löscht den Rest aus dem Verlauf), dann Schritt 4 mit Strg+D wiederholen |
| `board:error` mit `unreachable` in den Logs, Hinweis auf der Admin-Seite | Die Factory arbeitet ohne Board weiter. Board gewünscht: `gh auth refresh -s project`, dann `systemctl restart software-factory`; sonst `project` aus der Config entfernen |
| Status **Fehlgeschlagen** | Der Fehler steht als Kommentar im Issue. Ursache beheben, dann im Issue kommentieren |
| Vorschau lädt nicht bzw. kein Link im PR | Der Link kommt erst, wenn die App antwortet; nach jedem neuen Stand dauert das 1–2 Minuten. `preview:crashed` im Log (`journalctl -u software-factory`): Der `preview`-Befehl in `.factory/setup.json` passt nicht. Ist schon eine Vorschau aktiv (`preview.max`), bekommt der PR keine weitere. Mit Domain: Zeigt die Subdomain auf den Server und sind Port 80 und 443 offen? |
| Claude-Limit erreicht | Das Issue steht auf **Pausiert**, die Factory macht nach dem Reset von selbst weiter. Früher fortsetzen: `/var/lib/software-factory/limit.json` löschen und im Issue kommentieren. Passiert es oft: `maxParallel` senken oder auf API-Key umsteigen |
| Neue Version der Factory holen | Workflow **release** starten, dann `factory-rollout` oder **Rollout** auf der Admin-Seite (Abschnitt 11b) |
| `factory-rollout`: Job-Image nicht ladbar | Nichts wurde geändert. Workflow **release** noch nicht fertig? Image privat: `docker login ghcr.io` (Abschnitt 11b). Keine Registry erreichbar: `factory-rollout --main` |
| Nach einem Rollout läuft etwas nicht mehr | Admin-Seite **Zurück zu …** oder `sudo factory-rollout --previous` (Abschnitt 11b). Stand: `sudo factory-rollout --status` |
| Admin-Seite: „Veröffentlichungen nicht abrufbar“ | Die Seite liest die Notizen mit dem `gh`-Login der Factory: `gh auth status`. Rollout und Weg zurück funktionieren trotzdem |
| Grafana nicht erreichbar | Zeigt die Domain auf den Server, ist `preview.domain` gesetzt (Schritt 6b)? `factory-obs compose ps` zeigt, ob der Stack läuft. `caddy:sites-invalid` im Log: `factory-obs site` schreibt die Caddy-Site neu |
| Kein Issue bei einem Alarm | `journalctl -u software-factory | grep incident`: `incident:unmapped` = Projekt fehlt in `incidents.projects`, `incident:source-error` = Schlüssel falsch oder Dienst nicht erreichbar. Nach Änderungen an `secrets.env` den Runner neu starten |
| Incident-Issue wurde nicht neu geöffnet | Absicht: Hast du es geschlossen, solange der Alarm lief, öffnet erst der nächste Alarm wieder eins |

## Was die Factory nie tut

- Sie ändert nie deine Spec.
- Sie mergt nie selbst.
- Sie rät nicht bei Unklarheiten, sondern fragt im Issue nach.
- Sie meldet nie „bestanden“, wenn die Checks nicht grün sind oder ein Testszenario durchfällt.
- Sie arbeitet nur in Repos, die du mit `add-repo.sh` angebunden hast.
