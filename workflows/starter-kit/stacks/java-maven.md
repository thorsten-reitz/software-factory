# Stack-Pack: Java mit Maven

Gilt, wenn `docs/stack.md` unter „Stack-Packs“ `java-maven` nennt. Gelernt aus off-core, off-engine und off-catalogue. Mit eigenem Postgres zusätzlich `postgres`; Abweichungen davon unter „Tests“.

## JDK-Version
- `.java-version` im Repo-Root enthält die Mindestversion (Standard `21`), genau wie `maven.compiler.release` im Parent-POM. Beide ändern sich nur zusammen; der Enforcer bricht den Build ab, wenn sie auseinanderlaufen:
  ```xml
  <evaluateBeanshell>
    <condition>java.nio.file.Files.isRegularFile(java.nio.file.Paths.get("${maven.multiModuleProjectDirectory}", new String[] {".java-version"}), new java.nio.file.LinkOption[0]) &amp;&amp; new String(java.nio.file.Files.readAllBytes(java.nio.file.Paths.get("${maven.multiModuleProjectDirectory}", new String[] {".java-version"})), "UTF-8").trim().equals("${maven.compiler.release}")</condition>
    <message>.java-version must contain the same Java version as maven.compiler.release (${maven.compiler.release}). Update both together.</message>
  </evaluateBeanshell>
  ```
- Die Checks von factory-pipelines (ab v0.3.1) richten das JDK aus `.java-version` ein. Die Factory baut mit dem JDK aus `.factory/Dockerfile` (unten).
- CI testet auch auf der neuesten LTS (derzeit 25): `java_versions: "21 25"` im Aufruf von factory-pipelines (ab v0.4.0, unten), kein eigener Workflow dafür.

## Maven Wrapper und Netz
- Immer `./mvnw` (Maven Wrapper, `distributionType=only-script`, Maven-Version in `.mvn/wrapper/maven-wrapper.properties`), nie ein systemweites `mvn`.
- Maven Central drosselt viel genutzte CI-Adressen (HTTP 429). Retries in `.mvn/maven.config`:
  ```
  -Daether.transport.http.retryHandler.count=6
  -Daether.transport.http.retryHandler.interval=10000
  ```
  Die Namen gelten ab Maven 3.10 (Resolver 2). Unter Maven 3.9 heißen sie `aether.connector.http.retryHandler.*`, die neuen Namen wirken dort nicht.
- Den Download von Maven selbst macht der Wrapper mit einem einzigen `wget`-Aufruf, der beim ersten Fehler aufgibt. `.mvn/wgetrc` lässt `wget` selbst wiederholen; im `Dockerfile` mit `WGETRC=/src/.mvn/wgetrc ./mvnw …` setzen:
  ```
  tries = 20
  waitretry = 60
  retry_connrefused = on
  retry_on_host_error = on
  retry_on_http_error = 429,500,502,503,504
  ```

## Maven-Cache in CI
factory-pipelines (ab v0.4.0) macht das in `delivery.yml` und `checks.yml` selbst: Cache mit `restore-keys` einschließlich `~/.m2/wrapper`, Retries gegen HTTP 429 über `MAVEN_OPTS` (für Maven 3.9 und 3.10), Download des Wrappers mit bis zu 20 Versuchen. `.mvn/maven.config` und `.mvn/wgetrc` (oben) braucht das Projekt trotzdem, für die Factory und den Docker-Build.

Nur in eigenen Workflows (z. B. einem Gate vor dem Release): `actions/cache` statt `cache: maven` von `actions/setup-java`. Dessen Schlüssel muss exakt passen: Nach jeder POM-Änderung (Versionssprung, Dependabot) lädt der Lauf alles neu und läuft öfter in die Drosselung. Mit `restore-keys` kommt der vorige Stand zurück, und nur Geändertes wird geladen. `~/.m2/wrapper` gehört dazu, sonst lädt jeder Lauf Maven neu.
```yaml
- uses: actions/cache@<sha> # v6
  with:
    path: |
      ~/.m2/repository
      ~/.m2/wrapper
    key: maven-${{ runner.os }}-${{ hashFiles('**/pom.xml', '.mvn/wrapper/maven-wrapper.properties') }}
    restore-keys: |
      maven-${{ runner.os }}-
```

## `.factory/Dockerfile`
Das Job-Image der Factory hat kein JDK. Die Factory baut und testet mit der Mindestversion:
```dockerfile
FROM software-factory-job:latest
USER root
RUN apt-get update && apt-get install -y --no-install-recommends openjdk-21-jdk-headless && rm -rf /var/lib/apt/lists/*
USER pwuser
```
Ist die Mindestversion nicht 21, das Paket passend wählen.

## Checks in `.factory/setup.json`
```json
"install": "./mvnw -B -q -DskipTests install",
"checks": {
  "format": "./mvnw -B -q spotless:check",
  "verify": "./mvnw -B verify"
}
```
dazu die Plattform-Checks aus `conventions/README.md`.
- **Nur `format` und `verify`.** `verify` kompiliert (mit Error Prone und NullAway), führt Unit- und Integrationstests aus und prüft alle Gates (Enforcer, JaCoCo, Javadoc). Jeder Check läuft in `factory-verify` und in CI. Eigene Checks `lint` (`compile test-compile`) oder `test` (`./mvnw test`) neben `verify` kompilieren und testen also noch einmal: In off-core und off-catalogue liefen die Tests dadurch bei jedem Lauf zweimal.
- `format` bleibt eigener Check: Er braucht keine Kompilierung und meldet Formatfehler in Sekunden.
- `e2e` (Anwendungen mit Test-Umgebung): `./mvnw -B -pl <projekt>-e2e verify`, die Tests gegen `BASE_URL`.
- Ohne Weboberfläche `"preview": false` und kein `dev`.

## Qualität im Build
- **Spotless** mit google-java-format, Version als Property, `<lineEndings>UNIX</lineEndings>`. Formatieren mit `./mvnw spotless:apply`, vor jedem Commit.
- **Error Prone + NullAway** (JSpecify-Modus, `@Nullable` aus `org.jspecify`) über `annotationProcessorPaths` des Compiler-Plugins, alle Warnungen sind Fehler:
  ```xml
  <arg>-XDcompilePolicy=simple</arg>
  <arg>-XDaddTypeAnnotationsToSymbol=true</arg>
  <arg>--should-stop=ifError=FLOW</arg>
  <arg>-Xplugin:ErrorProne -XepDisableWarningsInGeneratedCode -Xep:NullAway:ERROR -XepOpt:NullAway:AnnotatedPackages=<basis.paket> -XepOpt:NullAway:JSpecifyMode=true</arg>
  <arg>-Xlint:all,-processing,-options</arg>
  <arg>-Werror</arg>
  ```
  Error Prone braucht in `.mvn/jvm.config` die `--add-exports`/`--add-opens` für `jdk.compiler` (Liste in der Error-Prone-Doku zur Installation mit Maven).
- **Reproduzierbare Builds:** `project.build.outputTimestamp` im Parent-POM (bei jedem Release neu gesetzt), alle Plugin-Versionen fest als Properties im Parent-POM. Ein Check, der zweimal baut und die JARs vergleicht, lohnt sich nur für veröffentlichte Bibliotheken: Er kostet zwei weitere Builds pro Lauf.
- JaCoCo-Grenzen je Modul setzt das Feature, das den Code bringt.
- Versionen aller Bibliotheken und Plugins als Properties im Parent-POM. Dependabot für `maven`, `github-actions` und `docker`.

## Tests
- JUnit 5 und AssertJ in jedem Modul. Integrationstests (`*IT`) laufen mit Failsafe in `verify`.
- **Kein Docker in der Factory:** Der Job-Container hat keinen Docker-Daemon, Testcontainers läuft dort nicht. Datenbanktests laufen gegen eingebettetes PostgreSQL (`io.zonky.test:embedded-postgres`; es startet nicht als root), Objektspeicher gegen eine Dateisystem-Implementierung derselben Schnittstelle. Echtes Postgres (und z. B. MinIO) gibt es in der Test-Umgebung in CI (`deploy/compose.test.yml`); dort laufen die E2E-Tests und die Migrationen einmal gegen echtes Postgres. Das ersetzt PGlite aus dem Pack `postgres`.
- **Kein Test liest `docs/` oder `features/`.** CI überspringt reine Doku-Änderungen. Ein Test, der z. B. eine Tabelle in `docs/operations.md` mit dem Code vergleicht, liefe bei genau der Änderung nicht, die ihn bricht, und schlägt später in einem fremden PR fehl. Müssen Doku und Code übereinstimmen (Event-Katalog, Fehlercodes), ist der Code die Quelle: Die Doku verweist auf die Klasse oder auf eine Ressource unter `src/`, und der Test prüft diese.
- **Zeit über eine injizierte `Clock`:** Code, der die Uhrzeit braucht, bekommt eine `java.time.Clock` (und Id-Generatoren) übergeben, statt `Instant.now()` oder `System.currentTimeMillis()` selbst aufzurufen. Tests setzen `Clock.fixed(…)` oder eine stellbare Test-Uhr und warten nie mit `Thread.sleep` auf einen Ablauf. Sonst schlagen Tests nur zu bestimmten Zeiten fehl (Ablauffristen, Mitternacht, Zeitzonen) oder werden langsam.
- Zufall mit festem Seed, damit ein Fehlschlag reproduzierbar ist.

## Image (`Dockerfile` im Repo-Root)
- Build-Stufe `eclipse-temurin:<version>-jdk` mit `--platform=$BUILDPLATFORM` (ein JAR für alle Plattformen, Maven nie unter Emulation), `RUN --mount=type=cache,target=/root/.m2 WGETRC=/src/.mvn/wgetrc ./mvnw -B -q -DskipTests package`. Tests und Gates laufen in CI, nicht im Image-Bau.
- Laufzeit `eclipse-temurin:<version>-jre`, Nicht-root-Nutzer, Build-Argumente `GIT_COMMIT` und `APP_VERSION`. Basis-Images per Digest gepinnt (Dependabot hält sie aktuell).
- Speicher der JVM über `-XX:MaxRAMPercentage`, nicht über ein festes `-Xmx`: Das Speicherlimit setzt die Umgebung.

## Weitere JDK-Versionen und Bibliotheken
- **Anwendungen** (`delivery.yml`): `java_versions: "21 25"` unter `with:` im Aufruf. Die Version aus `.java-version` prüft der Job „Checks, Image, Test-Umgebung“; jede weitere bekommt einen Job „Checks (Java 25)“ nur mit `install` und den Checks. Deploys warten nicht darauf, das Image läuft mit der Mindestversion.
- **Bibliotheken und CLIs ohne Image:** `.github/workflows/ci.yml` aus `templates/checks.yml` von factory-pipelines (ab v0.4.0), ebenfalls mit `java_versions`. Version: die gepinnte (Playbook, „Use the templates“), ohne bisherigen Aufruf `$FACTORY_PIPELINES_VERSION`. Pflicht-Checks in der Branch-Regel: `ci / Checks (Java 21)`, `ci / Checks (Java 25)`.
- Beide überspringen reine Doku-Änderungen und schon geprüfte Code-Stände im Job und melden trotzdem Erfolg. Als Pflicht-Check also kein `paths-ignore` und keine eigene Erkennung. Checks, die die JDK-Version kennen müssen, lesen sie aus `FACTORY_JAVA_VERSION`.
- Kein eigener Workflow mit JDK-Matrix daneben, sonst läuft `verify` doppelt. Projekte mit eigener Matrix (off-core, off-engine, off-catalogue) stellen beim Wechsel auf factory-pipelines ab v0.4.0 um und passen die Pflicht-Checks der Branch-Regel an.

## Releases
- Veröffentlichen (Maven Central, Image in GHCR, lauffähiges JAR, GitHub Release) über die Release-Komponente von factory-pipelines (ab v0.4.0): `.github/workflows/release.yml` aus `templates/java-release.yml` in der Version, die das Projekt schon aufruft (`secrets:` genau wie in der Vorlage, ab v0.4.1 die beiden App-Secrets namentlich statt `secrets: inherit`), `.factory/release.json` nach `templates/release.example.json`, Einrichtung nach `java-release/README.md` (Umgebung `release` mit Pflicht-Freigabe, Tag-Regel ohne Bypass, Secrets, GitHub App). Keine eigenen Release-Skripte, im POM kein `maven-gpg-plugin` und kein `central-publishing-maven-plugin`: Signieren und Hochladen macht die Komponente.
- Vor dem ersten echten Tag ein Probelauf mit `vX.Y.Z-rc.1`; er findet fehlende Secrets, Rechte und Umgebungen, ohne etwas auf Maven Central zu veröffentlichen.
- Fix forward: Tags werden nie verschoben oder gelöscht. Scheitert ein Release vor der Freigabe oder in der Komponente, folgt die nächste Patch-Version (Runbook in `java-release/README.md`).
- Eine Plattform-Spec für Releases gibt es noch nicht; das Release ist ein Feature des Projekts mit eigener Spec.
