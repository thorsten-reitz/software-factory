# Software Factory (Supports DE and EN, main documentation currently in German)

Eine Software Factory mit Claude Code, die rund um die Uhr auf einem eigenen Server läuft.

**Du entscheidest, was gebaut wird. Die Factory baut es.**

1. Du startest ein Factory-Projekt, frisch oder mit einem bestehenden Repository
2. Du schreibst lokal mit Claude Code die Spec (`/write-spec`), prüfst sie und pushst sie.
3. Du übergibst sie mit `/to-factory` an die Factory. Das legt ein GitHub Issue mit Label `factory` an, das auf die Spec zeigt.
4. Ein Agent auf deinem Server prüft die Spec und schreibt Testszenarien. Ein zweiter Agent entwickelt: Architektur, Umsetzung, Tests, Pull Request mit Belegen (Checks, Screenshots, getroffene Annahmen). Ein dritter, unabhängiger Agent nimmt das Ergebnis mit den Testszenarien ab, die der Entwickler nie gesehen hat. Ist etwas unklar, fragt die Factory im Issue nach und macht weiter, sobald du antwortest.
5. Du prüfst den Pull Request und mergst. **Gemergt wird immer von dir.**

Bugs gehen auch ohne Spec: Issue mit Label `factory` anlegen und beschreiben, was falsch ist und was du erwartest.

**Status (Label `factory:<status>`, auf der Admin-Seite und, falls eingerichtet, auf dem GitHub-Board):** Neu → In Prüfung → Rückfrage / Abgelehnt / Wartet → Freigegeben → In Arbeit (Architektur · Umsetzung · Tests) → Abnahme → Review → Fertig, bei technischen Fehlern Fehlgeschlagen, beim Nutzungslimit von Claude Code Pausiert (danach setzt die Factory von selbst fort). **Wartet** heißt: Die Spec braucht übergebene, noch nicht gemergte Features; sobald sie gemergt sind, baut die Factory von selbst. Aufeinander aufbauende Features lassen sich so auf einmal übergeben. **Review:** Den Branch hält die Factory selbst aktuell (per Rebase); bitte nicht den Standard-Branch in Factory-Branches mergen. Ist ein PR im Review nur veraltet, bittet der Runner GitHub um den Rebase (wie „Update with rebase“ auf der PR-Seite), ohne Agent-Lauf und ohne Kommentar; grüne Pflicht-Checks gelten dann als Prüfung des neuen Stands. Nur bei einem Konflikt, bei roter CI danach oder in Repos ohne Pflicht-Checks startet ein Agent-Lauf. Wer welchen Status wann setzt: [Lebenslauf eines Issues](docs/architecture.md#31-the-life-of-an-issue).

## So funktioniert es

Ein Runner auf deinem Server prüft jede Minute die Issues mit Label `factory` und startet pro Issue und Phase einen eigenen Docker-Container mit Claude Code, Playbook und Workflow-Skills. Prüfung, Entwicklung und Abnahme sind getrennte Läufe: Neue Issues werden sofort geprüft, entwickelt wird, sobald ein Platz frei ist. Ergebnis ist ein Pull Request mit Belegen, den du reviewst und mergst. Ist etwas unklar, fragt die Factory im Issue nach.

**CI wartet der Runner ab, nicht der Agent.** Der Bau meldet „gebaut“, sobald `factory-verify` auf dem gepushten Commit grün ist; die Abnahme startet sofort und läuft parallel zur CI des Pull Requests. Der Runner beobachtet die Checks des Head-Commits (die Pflicht-Checks des Repos, ohne solche alle Checks des PRs, ganz ohne Checks gilt das als bestanden) und setzt **Review** erst, wenn die Abnahme bestanden hat und die Checks grün sind. Bis dahin steht das Issue weiter auf Abnahme mit dem Schritt „Wartet auf CI“; einen Platz belegt das Warten nicht. **CI rot:** Eine laufende Abnahme wird angehalten, die Factory kommentiert die roten Checks mit Links und startet einen Bau-Lauf, der das Log bekommt und den Fehler behebt; danach läuft die Abnahme erneut. Das höchstens zweimal je Freigabe, beim dritten Mal entscheidest du. **CI ohne Ergebnis** nach `ciWaitMinutes` (Standard 60 Minuten): fehlgeschlagen, ein Kommentar startet einen neuen Versuch. **Plattform-Specs** behalten die alte Reihenfolge: Ihre Abnahme liest den CI-Lauf als Beleg und startet deshalb erst, wenn die Checks ein Ergebnis haben.

Wie die Teile zusammenspielen, beschreibt das **[Architekturdokument](docs/architecture.md)** (auf Englisch): die Bausteine (Runner, Job-Image mit Werkzeugen und Git-Hooks, Admin-Seite, Playbooks, Workflow-Skills, lokale Skills, Betriebskonventionen und das Repo factory-pipelines), den Lebenslauf eines Issues mit allen Status und Kommentar-Markern, den Datenordner `/var/lib/software-factory` und die Vertrauensgrenzen. Die Regeln, an die sich jede Änderung an der Factory hält, stehen je als Entscheidung in [docs/decisions/](docs/decisions/).

Zum Einstieg in die einzelnen Teile:
- **Workflow:** [workflows/starter-kit/workflow.md](workflows/starter-kit/workflow.md), Standard ist der Workflow aus dem [AI Coding Starter Kit](https://github.com/AlexPEClub/ai-coding-starter-kit) (`architecture → build → qa`), austauschbar; Stack-Packs unter `workflows/starter-kit/stacks/`.
- **Betrieb der Projekte:** [conventions/README.md](conventions/README.md), Pipelines im Repo [factory-pipelines](https://github.com/thorsten-reitz/factory-pipelines) in der Version aus [`conventions/pipelines-version`](conventions/pipelines-version), der einzigen Stelle, die sie nennt: Eine neue Version ist ein PR, der diese eine Zeile ändert.
- **Lokale Skills** (`local-skills/`): `init`, `write-spec`, `to-factory`, `document-architecture`; einmal pro Rechner installieren mit `./scripts/install-local-skills.sh`.
- **Projekt-Vorlage:** [factory-template](https://github.com/AlexPEClub/factory-template), neues Projekt mit `./scripts/new-project.sh mein-projekt`.

## Voraussetzungen

- Ein Linux-Server mit Ubuntu 24.04, mindestens 2 vCPU und 8 GB RAM
- Ein Claude-Abo (Pro, Max, Team oder Enterprise) **oder** ein Anthropic-API-Key
- Ein GitHub-Account

## Schnellstart

```bash
git clone https://github.com/thorsten-reitz/software-factory.git /opt/software-factory
cd /opt/software-factory
./setup.sh
```

Danach:
1. **Claude-Login:** auf deinem Rechner `claude setup-token` ausführen und den Token als `CLAUDE_CODE_OAUTH_TOKEN=...` in `/etc/software-factory/secrets.env` eintragen
2. **GitHub-Login** auf dem Server: `gh auth login -s workflow` (ein GitHub-Board ist optional, dafür zusätzlich `-s project`)
3. **Factory starten:** `systemctl restart software-factory`
4. **Auf deinem Rechner:** `./scripts/install-local-skills.sh`, dann `FACTORY_SERVER=root@DEINE-IP ./scripts/new-project.sh mein-projekt`. Legt das Repo aus der Vorlage an und bindet es samt Labels an die Factory an (mit einem GitHub-Board, wenn eins eingetragen ist). Ein bestehendes Repo bindest du stattdessen auf der Admin-Seite an (dieselben Schritte, mit Checkliste der Einrichtung, Pausieren und Abhängen) oder auf dem Server mit `./scripts/add-repo.sh dein-name/dein-repo`; `/document-architecture` hält dann im Projekt fest, wie es gebaut ist.
5. Im Projekt: Briefing in `docs/briefing.md` → `/init` (legt auch Betrieb und Plattform-Specs an) → Plattform-Specs mit `/to-factory` übergeben → pro Produkt-Feature `/write-spec` → `/to-factory`

Die ausführliche Schritt-für-Schritt-Anleitung (inkl. Server bei Hostinger): [docs/hostinger-vps-setup.md](docs/hostinger-vps-setup.md).

**GitHub-Board (optional):** Die Factory braucht kein GitHub-Projects-Board. Der Status steht in den Labels `factory:<status>`, und die Admin-Seite zeigt mehr als die Spalten eines Boards: was auf dich wartet, Deploy-Stand, Zeitleiste, Gesundheit. Ist in der Config `project` eingetragen, hält der Runner das Board weiter aktuell; ist es mit dem Login der Factory nicht erreichbar, meldet er das einmal im Log und auf der Admin-Seite und arbeitet ohne Board weiter. `add-repo.sh` legt ein Board nur mit `--new-board` an.

**Betrieb der Projekte (optional):** `add-repo.sh` legt im Projekt-Repo auch die GitHub-Umgebungen `staging` und `production` und die Labels `incident` und `deploy-failed` an. Mit `observability.domain` in der Config richtet `setup.sh` Grafana, Loki und Prometheus auf dem Server ein ([ops/observability](ops/observability/README.md)). Mit `incidents.enabled` öffnet der Runner für Alarme von healthchecks.io und Grafana je ein Issue mit Label `incident` und schließt es nach der Erholung; diese Issues bekommen nie automatisch das Label `factory`, an die Factory übergibst du sie selbst, indem du es setzt. Anleitung: Schritt 6c in der Server-Anleitung.

## Messen und verbessern

Jeder Lauf wird mit Dauer, Schritten und Ergebnis in `/var/lib/software-factory/metrics.jsonl` festgehalten, ein Bau-Lauf zusätzlich mit der Zeit je Schritt (Architektur, Umsetzung, Tests), dazu je Commit die Wartezeit auf CI vom Push bis zum Ergebnis. Auswertung auf dem Server:

```bash
factory-stats            # alles
factory-stats --tage 7   # letzte Woche
```

Weil jede Aufgabe denselben Ablauf durchläuft, siehst du so, ob eine Änderung am Playbook, an den Skills oder am Modell etwas bringt: Laufzeit pro Aufgabe, Anteil Rückfragen, wie oft die Abnahme beim ersten Mal besteht, Zeit je Bau-Schritt und wie lange auf CI gewartet wird. Modell und Aufwand lassen sich je Phase einstellen (`models` in der Config) und mit `factory-stats --modell <phase>=<modell>` vergleichen: [Server-Anleitung, Einstellungen](docs/hostinger-vps-setup.md#12-einstellungen).

## Versionen und Rollout

Die Factory hat Versionen (`vX.Y.Z`). Eine Veröffentlichung entsteht mit dem Workflow `release`, den du von Hand mit der Version startest: Tests, Job-Image nach `ghcr.io/<besitzer>/<repo>/job:<version>`, Tag und Notizen. Sind die Tests rot oder scheitert der Build, entsteht nichts davon.

Auf dem Server:

```bash
factory-rollout              # neueste Veröffentlichung
factory-rollout vX.Y.Z       # genau diese Version
factory-rollout --previous   # zurück zur Version, die vorher lief
factory-rollout --main       # wie früher: main holen und das Job-Image auf dem Server bauen
```

Ein Rollout lädt das Job-Image aus der Registry, statt es zu bauen. Die Admin-Seite zeigt die laufende und die neueste Version mit den Notizen dazwischen und bietet den Rollout und den Weg zurück zur vorigen Version an, beides nur, wenn kein Agent-Lauf aktiv ist. Was der Weg zurück nicht rückgängig macht (z. B. ein neues Dateiformat im Datenordner), steht in den Notizen unter „Not reversible“. Einzelheiten und der Umstieg eines bestehenden Servers: [docs/hostinger-vps-setup.md](docs/hostinger-vps-setup.md), Abschnitt 11b.

## Das Ziel-Repo

Die Factory liest `.factory/setup.json` im Ziel-Repo:

```json
{
  "language": "de",
  "install": "npm ci",
  "dev": "npm run dev -- -p $PORT",
  "checks": {
    "lint": "npm run lint",
    "typecheck": "npx tsc --noEmit",
    "test": "npm test",
    "build": "npm run build"
  }
}
```

`/init` legt sie passend zum Stack an, einschließlich der Plattform-Checks (Schema von `.factory/delivery.json`, `actionlint`, später `docker compose config` usw.; Liste in [conventions/README.md](conventions/README.md#plattform-checks-in-factorysetupjson)). Die Betriebsschalter stehen getrennt davon in `.factory/delivery.json`. Braucht dein Stack eine andere Laufzeit als Node oder Python, ergänzt `/init` eine `.factory/Dockerfile`, die auf dem Factory-Image aufbaut.

## Sprache

Jedes Projekt hat eine **Projektsprache**, in der die Factory alles schreibt, was Menschen lesen: Dokumente, Specs, Kommentare in Issues, Pull Requests und den Text der Commit-Nachrichten. `/init` erkennt die Sprache des Briefings und fragt zuerst, ob die Factory sie verwenden soll oder eine andere. Die Antwort steht als BCP-47-Code in `.factory/setup.json`:

```json
{ "language": "en", "install": "npm ci", "checks": { "test": "npm test" } }
```

- **Deutsch und Englisch** sind vollständig unterstützt: Die festen Texte der Factory (Status-Kommentare, Check-Tabelle) und die Vorlagen (`template.de.md`, `template.en.md`) gibt es in beiden Sprachen.
- **Andere Sprachen** (z. B. `fr`, `pt-BR`): Die Agents schreiben in dieser Sprache und übersetzen die englischen Vorlagen, die festen Status-Kommentare der Factory erscheinen auf Englisch.
- **Immer Englisch:** Bezeichner im Code, Code-Kommentare und die Präfixe der Commit-Nachrichten (`feat(PROJ-3):`).
- **IDs:** Akzeptanzkriterien heißen in deutschen Specs `AK-1`, sonst `AC-1`, Edge Cases überall `EC-1`.
- **Ohne Angabe** gilt Deutsch. Bestehende Projekte verhalten sich also wie bisher.
- Die **Sprache der App-Oberfläche** ist davon unabhängig. `/init` fragt sie getrennt ab und hält sie in `docs/PRD.md` fest.

Die Anweisungen an die Agents (Playbook, Skills, Prompt) sind auf Englisch, damit nichts die Ausgabe in eine Sprache zieht. Die **Factory-Sprache** (`language` in `/etc/software-factory/config.json`, `de` oder `en`) gilt für die Admin-Seite, die Spalten des GitHub-Boards (falls eingerichtet) und Hinweise auf dem Server. Die Projekt-Vorlage [factory-template](https://github.com/AlexPEClub/factory-template) ist deutsch; für andere Projektsprachen übersetzt `/init` ihre Überschriften beim Ausfüllen. Wer viele englische Projekte anlegt, kann eine eigene englische Vorlage pflegen und mit `FACTORY_TEMPLATE` an `new-project.sh` übergeben.

## Claude-Abo: was ist erlaubt?

Die Factory startet die **unveränderte, offizielle Claude Code CLI** auf deinem eigenen Server. Angemeldet wird mit deinem eigenen Abo über `claude setup-token`, den Weg, den Anthropic für Skripte und CI dokumentiert ([Authentication](https://code.claude.com/docs/en/authentication)). Das Repo speichert oder teilt keine fremden Logins.

- Abo-Limits gelten für die Factory und deine normale Claude-Nutzung zusammen. Starte mit `maxParallel: 1–2`.
- Für Teams oder wenn du die Factory als Dienst für andere betreibst: `ANTHROPIC_API_KEY` verwenden ([Legal and Compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- Stand: November 2026. Anthropic kann die Regeln ändern, prüf die verlinkte Doku.

## Sicherheit und Grenzen (Version 0.1)

- Jeder Lauf hat einen eigenen Container mit Speicher- und Prozesslimit. Standard: zwei Agent-Läufe gleichzeitig (`maxParallel: 2`), passend zu 8 GB RAM.
- Antworten und Änderungswünsche nimmt die Factory nur von dir an (plus `allowedUsers`). Fremde Kommentare sieht der Agent nicht.
- Ein Bau zählt nur, wenn `factory-verify` auf genau dem gepushten Commit grün ist und die Spec unverändert bleibt. Besteht die Abnahme nach zwei Runden nicht, landet der PR mit „Abnahme nicht bestanden“ (bzw. „Acceptance failed“) bei dir, nie als bestanden.
- Vorschauen laufen ohne Zugangsdaten, mit Passwort und mit Domain über HTTPS.
- Die Agents arbeiten mit deinem GitHub-Login. Für mehr Trennung: eigener GitHub-Account für die Factory oder ein Fine-grained Token, der nur deine Factory-Repos erreicht.
- Getestet: Ubuntu 24.04 auf Hostinger KVM 2, Next.js-Projekte. Weitere Stacks sind vorgesehen, aber noch nicht erprobt.
- Alle Vertrauensgrenzen, Zugangsdaten und bekannten Risiken: [Architekturdokument, Abschnitte 6 und 9](docs/architecture.md#security-and-trust-boundaries).

Tests für Runner, Admin-Seite und die Version von factory-pipelines: `node --test runner/main.test.ts admin/main.test.ts scripts/pipelines-version.test.ts` (Node 22.6+, ohne GitHub, Docker und systemd).

## Lizenz

MIT
