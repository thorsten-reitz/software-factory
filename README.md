# Software Factory (Supports DE and EN, main documentation currently in German)

Eine Software Factory mit Claude Code, die rund um die Uhr auf einem eigenen Server läuft.

**Du entscheidest, was gebaut wird. Die Factory baut es.**

1. Du startest ein Factory-Projekt, frisch oder mit einem bestehenden Repository
2. Du schreibst lokal mit Claude Code die Spec (`/write-spec`), prüfst sie und pushst sie.
3. Du übergibst sie mit `/to-factory` an die Factory. Das legt ein GitHub Issue mit Label `factory` an, das auf die Spec zeigt.
4. Ein Agent auf deinem Server prüft die Spec und schreibt Testszenarien. Ein zweiter Agent entwickelt: Architektur, Umsetzung, Tests, Pull Request mit Belegen (Checks, Screenshots, getroffene Annahmen). Ein dritter, unabhängiger Agent nimmt das Ergebnis mit den Testszenarien ab, die der Entwickler nie gesehen hat. Ist etwas unklar, fragt die Factory im Issue nach und macht weiter, sobald du antwortest.
5. Du prüfst den Pull Request und mergst. **Gemergt wird immer von dir.**

Bugs gehen auch ohne Spec: Issue mit Label `factory` anlegen und beschreiben, was falsch ist und was du erwartest.

**Status auf dem Board:** Neu → In Prüfung → Rückfrage / Abgelehnt / Wartet → Freigegeben → In Arbeit (Architektur · Umsetzung · Tests) → Abnahme → Review → Fertig, bei technischen Fehlern Fehlgeschlagen, beim Nutzungslimit von Claude Code Pausiert (bis zum Reset startet die Factory für kein Issue einen Lauf, danach setzt sie mit derselben Session und demselben Arbeitsstand fort, höchstens fünfmal je Lauf; die Sperre steht in `/var/lib/software-factory/limit.json`). **Wartet:** Die Spec braucht Features, die an die Factory übergeben, aber noch nicht gemergt sind. Sobald alle gemergt sind, gleicht ein kurzer Prüflauf die Spec mit dem neuen Stand ab und der Bau startet von selbst; aufeinander aufbauende Features lassen sich so auf einmal übergeben. **Review:** Den Branch hält die Factory selbst aktuell. Ist der Standard-Branch weiter (oder gibt es einen Konflikt), rebased sie vor dem Review und auch während der PR im Review wartet; bitte nicht den Standard-Branch in Factory-Branches mergen. Prüfung, Entwicklung und Abnahme sind getrennte Läufe in eigenen Containern: Neue Issues werden sofort geprüft, entwickelt wird, sobald ein Platz frei ist.

## So funktioniert es

```
GitHub Issue (Label "factory")
        │
        ▼
Runner auf deinem Server ── prüft jede Minute die Issues
        │
        ▼
Eigener Docker-Container pro Issue
  └─ Claude Code + Playbook + Workflow-Skills
       Triage → Analyse → Umsetzung → Prüfung → Pull Request
        │
        ├─ unklar?  → Frage als Kommentar im Issue, wartet auf dich
        └─ fertig?  → Pull Request mit Checks + Screenshots
                          │
                          ▼
                    Du reviewst und mergst
```

- **Runner** (`runner/`): kleiner Dienst auf dem Server. Holt Issues, startet Container, setzt Labels und Board-Status. Schreibt selbst keinen Code.
- **Job-Image** (`image/`): Claude Code, GitHub CLI, git, Node, Python (uv) und Chromium (für Tests und Screenshots), dazu die Werkzeuge für die Plattform-Checks: `actionlint`, `check-jsonschema`, `hadolint`, `helm`, `kubeconform` und die Docker-CLI mit Compose-Plugin (nur für `docker compose config`, ohne Daemon). Git-Hooks im Job (`image/hooks/`) lehnen schon beim Commit und Push ab, was der Runner nach dem Bau ablehnen würde: Änderungen an der Spec, Ausnahmen vom Secret-Scan und Schlüsselmaterial (gitleaks). Die Regeln stehen für beide in `image/hooks/protected-paths`; eigene Hooks des Projekts (husky, git-lfs) laufen danach weiter.
- **Playbook** (`playbooks/factory.md`): die festen Regeln für jeden Lauf. Stages melden, bei Unklarheit fragen statt raten, Pflicht-Checks, nie selbst mergen.
- **Workflow** (`workflows/starter-kit/`): wie entwickelt wird. Standard ist der Workflow aus dem [AI Coding Starter Kit](https://github.com/AlexPEClub/ai-coding-starter-kit): `architecture → build → qa` auf Basis deiner Spec, mit getrennten Dateien pro Feature (`spec.md`, `design.md`, `qa-report.md`). Austauschbar, siehe [workflow.md](workflows/starter-kit/workflow.md).
- **Stack-Packs** (`workflows/starter-kit/stacks/`): Regeln für einen bestimmten Stack (z. B. `nextjs`, `postgres`, `supabase`, `java-maven`). Welche gelten, steht in `docs/stack.md` des Projekts. Die Factory ist stack-unabhängig.
- **Betriebskonventionen** (`conventions/`): wie Factory-Projekte betrieben werden (Umgebungen, Orchestrierungs-Stufe, Secrets, Backup, Health, Observability), Vorlagen für `docs/operations.md` und `.factory/delivery.json` sowie die Plattform-Specs PROJ-1 bis PROJ-7. Die Pipelines selbst liegen im Repo [factory-pipelines](https://github.com/thorsten-reitz/factory-pipelines). Leitfaden: [conventions/README.md](conventions/README.md).
- **Lokale Skills** (`local-skills/`): `init` (Projekt aufsetzen inkl. Stack und Betrieb), `write-spec` (Spec im Interview erarbeiten), `to-factory` (an die Factory übergeben), `document-architecture` (Architekturdokument `docs/architecture.md` und Entscheidungen in `docs/decisions/` aus Code und Designs erarbeiten, in jedem Repo und jederzeit; erneut aufgerufen gleicht es beides mit dem Code ab). Einmal pro Rechner installieren: `./scripts/install-local-skills.sh`.
- **Projekt-Vorlage**: [factory-template](https://github.com/AlexPEClub/factory-template), stack-unabhängig. Neues Projekt: `./scripts/new-project.sh mein-projekt`.

## Voraussetzungen

- Ein Linux-Server mit Ubuntu 24.04, mindestens 2 vCPU und 8 GB RAM
- Ein Claude-Abo (Pro, Max, Team oder Enterprise) **oder** ein Anthropic-API-Key
- Ein GitHub-Account

## Schnellstart

```bash
git clone https://github.com/AlexPEClub/software-factory.git /opt/software-factory
cd /opt/software-factory
./setup.sh
```

Danach:
1. **Claude-Login:** auf deinem Rechner `claude setup-token` ausführen und den Token als `CLAUDE_CODE_OAUTH_TOKEN=...` in `/etc/software-factory/secrets.env` eintragen
2. **GitHub-Login** auf dem Server: `gh auth login -s project`
3. **Factory starten:** `systemctl restart software-factory`
4. **Auf deinem Rechner:** `./scripts/install-local-skills.sh`, dann `FACTORY_SERVER=root@DEINE-IP ./scripts/new-project.sh mein-projekt`. Legt das Repo aus der Vorlage an und bindet es samt Labels und Kanban-Board an die Factory an. Ein bestehendes Repo bindest du stattdessen auf dem Server mit `./scripts/add-repo.sh dein-name/dein-repo` an; `/document-architecture` hält dann im Projekt fest, wie es gebaut ist.
5. Im Projekt: Briefing in `docs/briefing.md` → `/init` (legt auch Betrieb und Plattform-Specs an) → Plattform-Specs mit `/to-factory` übergeben → pro Produkt-Feature `/write-spec` → `/to-factory`

Die ausführliche Schritt-für-Schritt-Anleitung (inkl. Server bei Hostinger): [docs/hostinger-vps-setup.md](docs/hostinger-vps-setup.md).

**Betrieb der Projekte (optional):** `add-repo.sh` legt im Projekt-Repo auch die GitHub-Umgebungen `staging` und `production` und die Labels `incident` und `deploy-failed` an. Mit `observability.domain` in der Config richtet `setup.sh` Grafana, Loki und Prometheus auf dem Server ein ([ops/observability](ops/observability/README.md)). Mit `incidents.enabled` öffnet der Runner für Alarme von healthchecks.io und Grafana je ein Issue mit Label `incident` und schließt es nach der Erholung; diese Issues bekommen nie automatisch das Label `factory`, an die Factory übergibst du sie selbst, indem du es setzt. Anleitung: Schritt 6c in der Server-Anleitung.

## Messen und verbessern

Jeder Lauf wird mit Dauer, Schritten und Ergebnis in `/var/lib/software-factory/metrics.jsonl` festgehalten. Auswertung auf dem Server:

```bash
factory-stats            # alles
factory-stats --tage 7   # letzte Woche
```

Weil jede Aufgabe denselben Ablauf durchläuft, siehst du so, ob eine Änderung am Playbook, an den Skills oder am Modell etwas bringt: Laufzeit pro Aufgabe, Anteil Rückfragen, wie oft die Abnahme beim ersten Mal besteht.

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

Die Anweisungen an die Agents (Playbook, Skills, Prompt) sind auf Englisch, damit nichts die Ausgabe in eine Sprache zieht. Die **Factory-Sprache** (`language` in `/etc/software-factory/config.json`, `de` oder `en`) gilt für die Spalten des gemeinsamen Boards und Hinweise auf dem Server. Die Projekt-Vorlage [factory-template](https://github.com/AlexPEClub/factory-template) ist deutsch; für andere Projektsprachen übersetzt `/init` ihre Überschriften beim Ausfüllen. Wer viele englische Projekte anlegt, kann eine eigene englische Vorlage pflegen und mit `FACTORY_TEMPLATE` an `new-project.sh` übergeben.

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

Tests für Runner und Admin-Seite: `node --test runner/main.test.ts admin/main.test.ts` (Node 22.6+, ohne GitHub, Docker und systemd).

## Lizenz

MIT
