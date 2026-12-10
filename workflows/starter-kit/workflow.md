# Workflow: Starter Kit

Basiert auf dem [AI Coding Starter Kit](https://github.com/AlexPEClub/ai-coding-starter-kit) von Alex Sprogis, angepasst für die Factory.

## Aufgabenteilung

- **Du (lokal mit Claude Code):** Spec schreiben mit `/write-spec` (Interview), prüfen, auf den Standard-Branch pushen, mit `/to-factory` an die Factory übergeben. Die Spec ist die Basis für alles und wird von dir abgenommen.
- **Factory (auf dem Server):** Architektur, Umsetzung, QA, Pull Request.
- **Du:** Pull Request prüfen und mergen.
- **Du, von Zeit zu Zeit:** Architektur festhalten und abgleichen mit `/document-architecture` (siehe „Ablage“).

Die lokalen Skills liegen unter `local-skills/` im Factory-Repo. Installiert werden sie einmal pro Rechner mit `./scripts/install-local-skills.sh` und gelten dann in allen Projekten.

## Ablage

Pro Feature ein Ordner, Spec, Architektur und Testbericht getrennt:

```
features/
  INDEX.md                         Übersicht aller Features + Status + nächste freie ID
  PROJ-3-genre-sortierung/
    spec.md                        WAS: User Stories, Akzeptanzkriterien, Edge Cases (Vertrag, von dir)
    design.md                      WIE: Komponenten, Datenmodell, Tech-Entscheidungen (Factory)
    qa-report.md                   ERGEBNIS: Testlauf gegen die Akzeptanzkriterien (Factory)
docs/
  architecture.md                  GESAMTBILD: Bausteine, Abläufe, Daten, Schnittstellen, Schulden (von dir mit /document-architecture, die Factory pflegt es in jedem Feature-PR mit)
  decisions/
    PROJ-20-runner-fuehrt-keinen-pruefcode-aus.md   Entscheidung, die spätere Features bindet (eine Datei je Entscheidung)
```

**Architektur und Entscheidungen.** `docs/architecture.md` beschreibt das Projekt, wie es auf dem Standard-Branch ist: neun feste Abschnitte, etwa 300 Zeilen, Diagramme in Mermaid. Entscheidungen, die nur ein Feature betreffen, bleiben im Decision Log seines `design.md`. Was spätere Features bindet (z. B. „der Runner führt keinen Prüfcode aus“), steht in `docs/decisions/`, je Entscheidung eine Datei, benannt nach dem Feature, das sie getroffen hat, mit dem Status „in Kraft“ oder „ersetzt durch …“; ersetzte Einträge bleiben liegen. Beides erarbeitet der lokale Skill `/document-architecture`: beim ersten Aufruf aus Code, Designs und Dokumenten, mit Rückfragen nur zu Lücken und Widersprüchen; bei jedem weiteren Aufruf gleicht er Dokument und Entscheidungen mit dem Code ab. Er schreibt nur Dokumente, committen tust du. Für neue Projekte legt `/init` eine erste Fassung an.

Gibt es `docs/architecture.md`, arbeitet die Factory damit:
- **Lesen:** Prüfung, Architektur und Umsetzung lesen das Dokument und die Entscheidungen „in Kraft“. Die Prüfung meldet einen Widerspruch der Spec dazu wie einen Widerspruch zu anderen Specs.
- **Auswirkung:** Jedes `design.md` beginnt mit der Zeile „Auswirkung auf die Architektur“: „keine“ oder die Abschnitte, die sich ändern, und die Entscheidungen, die dazukommen oder ersetzt werden.
- **Pflegen:** Die Umsetzung ändert das Dokument und legt neue Entscheidungen im selben Pull Request an wie den Code; der PR-Text nennt sie unter „Design auf einen Blick“. Eine Entscheidung aus dem Design, die spätere Features bindet, wird zu einer Datei unter `docs/decisions/`, benannt nach dem Feature. Bugfixes lassen das Dokument in Ruhe, außer sie ändern die Struktur.
- **Bindend:** Lässt sich eine Spec nur gegen eine Entscheidung „in Kraft“ bauen, fragt die Factory vorher nach: Entscheidung behalten und den Ansatz ändern, oder sie ersetzen. Nach „ersetzen“ schreibt sie die neue Entscheidung und setzt die alte auf „ersetzt durch …“. Das ist die einzige Rückfrage dazu; alles andere meldet sie nur.

Ohne `docs/architecture.md` baut die Factory wie bisher und legt nichts davon an.

## Geteilte Bibliotheken

Baut ein Projekt auf einer Bibliothek auf, die es mit anderen Projekten teilt (z. B. off-engine auf off-core), steht sie in `docs/stack.md` im Abschnitt „Geteilte Bibliotheken“: Repo, wie sie eingebunden ist, eine Platzierungsregel (was in die Bibliothek gehört) und wo ihr Überblick steht. `/init` fragt danach; bestehende Projekte ergänzen den Abschnitt von Hand. Ohne den Abschnitt ändert sich nichts.

- **Spec:** `/write-spec` liest die Bibliotheken vor dem Interview, nennt dir, was es dort schon gibt, und schlägt für einen Teil, der zur Platzierungsregel passt, eine eigene Spec im Repo der Bibliothek vor. Du entscheidest; die Entscheidung steht in den Product Decisions. Die Factory baut die Spec erst, wenn die Bibliothek den Teil in einer freigegebenen Version enthält, die das Projekt einbindet; bis dahin fragt die Prüfung nach.
- **Factory:** Sie liest, was die Bibliothek in der eingebundenen Version bietet, und baut es nie nach. In `design.md` (Abschnitt „Geteilter Code“) und im PR steht, was sie wiederverwendet hat und was sie hier gebaut hat, obwohl es zur Platzierungsregel passt (Kandidat zum Verschieben). Kann sie eine Bibliothek nicht lesen, steht das dort. Angehalten wird dafür nicht.

## Plattform-Specs

`/init` legt neben den Produkt-Features die Plattform-Specs PROJ-1 bis PROJ-7 an (Typ `Plattform` in `features/INDEX.md`): Konventionen prüfen, CI, Health-Check, Deploy staging, Production-Freigabe, Backup, Observability. Sie laufen durch dieselben Phasen, mit drei Unterschieden:

- **Prüfung:** Der Abschnitt „Voraussetzungen (Mensch)“ muss abgehakt sein (z. B. Infisical-Projekt, DNS, Server), sonst fragt die Factory nach.
- **Bau:** Vorlagen aus [factory-pipelines](https://github.com/thorsten-reitz/factory-pipelines) statt eigener Pipelines. Änderungen an `.github/`, `.factory/delivery.json` und `deploy/` stehen eigens im PR-Text.
- **Abnahme:** statt Browser-Test der CI-Lauf des PRs und die statischen Checks. Deshalb startet sie erst, wenn die Checks des PRs ein Ergebnis haben (bei anderen Specs startet die Abnahme sofort, parallel zur CI). Was erst nach dem Merge sichtbar ist (Deploy, Backup), steht im PR unter „Wird nach dem Merge geprüft“; das Ergebnis des Deploys kommentiert die Pipeline.

Details: [conventions/README.md](../../conventions/README.md).

## Zuordnung zu den Factory-Phasen

- **Prüfung** (eigener, kurzer Lauf, baut nichts)
  - Feature: nach den Prüfregeln (`local-skills/to-factory/check-rules.md`, dieselben wie bei der Vorprüfung in `/to-factory`): Spec vorhanden? Jedes Akzeptanzkriterium testbar? Widerspruchsfrei (auch zu `docs/architecture.md` und den Entscheidungen in Kraft), Verträge zu anderen Features definiert, passend zum Stack, Voraussetzungen erfüllt, Abhängigkeiten gemergt?
  - Bug: Ist klar, was falsch ist und was stattdessen passieren soll?
  - Bei Freigabe: Testszenarien für die Abnahme schreiben (`/scenarios/scenarios.md`, außerhalb des Repos, der Entwickler-Agent sieht sie nie)
  - Ergebnis: **Freigegeben**, **Wartet** (baubar, sobald übergebene Abhängigkeiten gemergt sind; dann kurzer Abgleich mit dem neuen Stand und Bau ohne dein Zutun), **Rückfrage** oder **Abgelehnt** (Feature ohne Spec wird immer abgelehnt)
- **Bau** (startet automatisch, sobald ein Platz frei ist)
  - Schritt **Architektur** → Skill `architecture` → `design.md` (Bug: reproduzieren, roter Test)
  - Schritt **Umsetzung** → Skill `build`, einschließlich `docs/architecture.md` und neuer Entscheidungen, wenn es das Dokument gibt (Bug: Fix)
  - Schritt **Tests** → Skill `qa` → `qa-report.md`
  - Ergebnis: Pull Request → **Abnahme**, sobald `factory-verify` auf dem gepushten Commit grün ist. Der Bau wartet nicht auf CI.
- **Abnahme** (eigener Lauf, neuer Agent, entwickelt nichts)
  - Kennt nur Spec, Testszenarien und den PR-Branch. Startet die App und testet jedes Szenario im Browser. Startet sofort nach dem Bau, während die CI des PRs noch läuft; sie wartet nicht auf CI und bewertet sie nicht.
  - **CI-Gate (Runner):** Der Runner beobachtet die Checks des Head-Commits (Pflicht-Checks, ohne solche alle Checks; keine Checks: bestanden). Rot → laufende Abnahme anhalten, Kommentar mit den roten Checks, Bau-Lauf „CI rot“ mit dem Log, danach erneut Abnahme (höchstens 2-mal je Freigabe, dann entscheidest du). Kein Ergebnis nach `ciWaitMinutes` (60 Minuten) → fehlgeschlagen.
  - Bestanden → **Review**, sobald das CI-Gate grün ist (bis dahin Schritt „Wartet auf CI“). Ist der Standard-Branch seit dem Bau weiter, bringt ein kurzer Lauf den Branch vorher per Rebase auf den neuen Stand; Review folgt, wenn CI auf dem neuen Stand grün ist. So ist der PR beim Review mergebar, ohne dass du aktualisieren und CI erneut abwarten musst. Veraltet der PR im Review (weil etwas anderes gemergt wurde), bittet der Runner GitHub, den Branch zu rebasen, höchstens einmal je Stand des Standard-Branches: kein Agent, kein Platz, kein Kommentar. Für diesen Stand gelten grüne Pflicht-Checks als Prüfung (statt `factory-verify`), die Regeln zu Spec, Merge-Commits und Secret-Scan-Ausnahmen gelten unverändert; rot → Agent-Lauf mit dem Log. Bei einem Konflikt, wenn GitHub den Rebase ablehnt oder in Repos ohne Pflicht-Checks aktualisiert wie bisher ein kurzer Agent-Lauf. Die Abnahme übernimmt das Ergebnis von `factory-verify` aus dem Bau, wenn es für genau den Commit gilt, den sie testet. Nicht bestanden → Befunde zurück in die Entwicklung (max. 2 Runden, danach Review mit „Bitte genau prüfen")

## Status auf dem Board

Neu → In Prüfung → (Rückfrage | Abgelehnt | Wartet) → Freigegeben → In Arbeit (Schritt: Architektur · Umsetzung · Tests) → Abnahme (Schritt „Wartet auf CI“, solange die Abnahme bestanden hat, CI aber noch läuft) → Review → Fertig. Technische Fehler: Fehlgeschlagen (ein Kommentar startet einen neuen Versuch).

## Status in `features/INDEX.md`

`Roadmap` (noch ohne Spec) → `Planned` (Spec fertig, von dir) → `Done` (gemergt)

Dazwischen zeigt das Board den Fortschritt; die Factory ändert `INDEX.md` in ihren Pull Requests nicht, sonst kollidierten parallele PRs in der Tabelle. Nach dem Merge setzt der Runner den Status auf dem Standard-Branch auf `Done`: direkt, wenn das Repo das erlaubt (mit `[skip ci]`, denn der Commit ändert nur Status-Zellen), sonst über einen einzigen Docs-PR (Branch `factory/index-status`), den er aktuell hält und den du mergst, wann es passt. `Deployed` setzt du selbst, wenn das Projekt ihn führt; der Runner überschreibt ihn nicht.

## Einen anderen Workflow verwenden

Die Factory ist nicht an diesen Workflow gebunden. Ein Workflow ist ein Ordner unter `workflows/<name>/` mit
- `workflow.md`: welcher Skill in welcher Stage läuft und wo Ergebnisse abgelegt werden
- `skills/`: die Skills (werden im Job-Container als Nutzer-Skills installiert)

Das Playbook (`playbooks/factory.md`) bleibt gleich: Stages melden, bei Unklarheit fragen, Checks, PR. Auswahl über `workflow` in der Factory-Config.
