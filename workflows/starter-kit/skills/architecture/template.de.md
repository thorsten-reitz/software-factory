# Design: <PROJ-ID> <Feature-Name>

**Spec:** [spec.md](spec.md)

**Auswirkung auf die Architektur:** keine / Bausteine: …; Daten und Zustand: …; Entscheidungen: neu `docs/decisions/<ID>-<slug>.md`, ersetzt `docs/decisions/<Datei>`
<!-- Nur wenn docs/architecture.md existiert; sonst die Zeile darüber löschen. -->

## A) Komponenten
```
Seite
+-- Bereich
|   +-- Element
```

## B) Datenmodell
Jeder Eintrag hat:
- …

Gespeichert in: …

## C) Technische Entscheidungen
- **Entscheidung:** Begründung in einfachen Worten (nötig für AK-…)

## D) Abhängigkeiten
- Keine neuen Pakete / `<paket>`: Zweck (nötig für AK-…)

## E) Backend nötig?
Nein / Ja, weil …

## F) Betrieb
- **Neue Abhängigkeiten → Health-Check:** keine / `<komponente>` (kritisch ja/nein)
- **Neuer Zustand → `state`:** keiner / …
- **Neue Secrets (nur Namen):** keine / `…`
- **Feature-Flag:** keins / `<flag-name>`, in production zunächst aus
- **Geänderte Grenzen:** keine / `deploy/compose.yml`: … weil …

## G) Kostentreiber
- **AK-…:** warum es das Design geprägt hat · in der Spec gelistet / **nicht gelistet**, billigere Variante: …

## H) Folgen
Bei der Last aus der Spec (oder angenommen: …):
- **Arbeitsspeicher:** … (Grenze: …)
- **Antwortzeit:** …
- **Speicherwachstum:** …
- **Laufende Kosten:** keine / …

## I) Geteilter Code
<!-- Nur wenn docs/stack.md geteilte Bibliotheken nennt; sonst diesen Abschnitt löschen. -->
**<Bibliothek> `<Version>`** (gelesen aus: Tag `<Tag>` / installiertem Paket)
- **Wiederverwendet:** `<was>` (nötig für AK-…) / nichts
- **Kandidat zum Verschieben** (hier gebaut, obwohl die Platzierungsregel passt): keiner / `<was>`: warum es hier gebaut wurde
- _Oder stattdessen:_ **Nicht lesbar:** <was fehlschlug>; entworfen nur mit dem, was der Code schon davon nutzt

## Decision Log
- **Entscheidung:** … | **Einfachere Alternative:** … | **Warum nicht ausreichend:** … (YYYY-MM-DD)
<!-- Eine Entscheidung, die spätere Features bindet, endet mit: → Eintrag docs/decisions/<ID>-<slug>.md (nur wenn docs/architecture.md existiert) -->

