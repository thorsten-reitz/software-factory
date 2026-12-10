# Architektur: <Projektname>

**Stand:** Commit `<kurzer Hash>` auf `<Standard-Branch>`, JJJJ-MM-TT

Dieses Dokument beschreibt das System, wie es auf dem Standard-Branch ist, keine Pläne. Es bleibt bei etwa 300 Zeilen; ein Thema, das mehr Platz braucht, bekommt eine eigene Datei unter `docs/` und einen Link. Entscheidungen, die spätere Features binden, stehen in [decisions/](decisions/); Entscheidungen eines einzelnen Features in dessen `design.md`. Gepflegt mit `/document-architecture`: Ein erneuter Aufruf gleicht dieses Dokument mit dem Code ab.

## 1. Kontext

_Was das ist, in zwei oder drei Sätzen. Wer es nutzt (Nutzer, Betreiber, andere Systeme)._

```mermaid
flowchart LR
  user["<Nutzerrolle>"] --> system["<Projektname>"]
  system --> neighbour["<Nachbarsystem>"]
```

| Nachbar | Beziehung | Repo / Link |
|---|---|---|
| _<System oder Repo>_ | _nutzt uns für … / wir nutzen es für …_ | _<Link>_ |

## 2. Bausteine

```mermaid
flowchart TD
  a["<Baustein A>"] --> b["<Baustein B>"]
```

Ein Pfeil heißt „darf abhängen von“. Eine Abhängigkeit, die nicht eingezeichnet ist, ist nicht erlaubt.

| Baustein | Pfad | Verantwortlich für | Öffentlicher Teil | Darf abhängen von |
|---|---|---|---|---|
| _<Name>_ | `<Pfad>/` | _<ein Satz>_ | _`index.ts`, Paket `api`, Routen …_ | _<Bausteine>_ |

**Regeln:**
- _Andere Bausteine nutzen nur den öffentlichen Teil eines Bausteins._
- _z. B. nur `<Baustein>` greift auf die Datenbank zu._

## 3. Zentrale Abläufe

### 3.1 _<Name des Ablaufs>_

_Auslöser und Ergebnis in einem Satz. Dateien auf dem Weg: `<Datei>`, `<Datei>`._

```mermaid
sequenceDiagram
  participant u as <Nutzer>
  participant a as <Baustein A>
  participant b as <Baustein B>
  u->>a: <Aktion>
  a->>b: <Aufruf>
  b-->>a: <Ergebnis>
```

_2–4 Abläufe, jeder mit einem Diagramm._

## 4. Daten und Zustand

| Was | Wo | Eigentümer (schreibt) | Gelesen von |
|---|---|---|---|
| _<Daten>_ | _<Tabelle / Volume / Datei / Browser-Speicher>_ | _<Baustein>_ | _<Bausteine>_ |

_Backup und Wiederherstellung: siehe [operations.md](operations.md)._

## 5. Schnittstellen

### Angeboten

| Schnittstelle | Art | Für wen | Definiert in |
|---|---|---|---|
| _<Name>_ | _HTTP-API / CLI / Bibliotheks-API / Ereignis / Dateiformat / Health-Endpunkt_ | _<andere Repos, Nutzer, Betreiber>_ | `<Datei>` |

### Genutzt

| Schnittstelle | Art | Genutzt von | Wofür |
|---|---|---|---|
| _<Name>_ | _Bibliothek / Dienst / API_ | _<Baustein>_ | _<Zweck>_ |

## 6. Querschnitt

- **Fehler:** _wie Fehler gemeldet und behandelt werden, z. B. ein Fehlerformat für die API_
- **Logging:** _Bibliothek, Format, wohin die Logs gehen_
- **Sicherheit:** _Authentifizierung, Autorisierung, woher Secrets kommen_
- **Konfiguration:** _Umgebungsvariablen, Dateien, Standardwerte_
- **Tests:** _Testebenen, Frameworks, was die CI ausführt_

## 7. Betrieb

Siehe [operations.md](operations.md). _Ohne diese Datei: zwei bis fünf Zeilen dazu, wie gebaut und gestartet wird._

## 8. Entscheidungen

| Eintrag | Entscheidung | Status |
|---|---|---|
| [_<ID>-<slug>_](decisions/<ID>-<slug>.md) | _<ein Satz>_ | in Kraft |

_Stack-Entscheidungen: [stack.md](stack.md). Betriebsentscheidungen: [operations.md](operations.md)._

## 9. Bekannte Schulden

| Schuld oder Risiko | Wo | Warum in Kauf genommen | Seit |
|---|---|---|---|
| _<was>_ | `<Dateien>` | _<Grund>_ | _<Feature oder Datum>_ |
