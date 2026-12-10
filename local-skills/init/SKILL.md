---
name: init
description: Initialize a new Software Factory project. Reads docs/briefing.md, interviews the user, writes PRD, stack decision, operations decisions, design system, feature map and a first architecture document, generates the platform specs, then scaffolds the chosen stack and fills .factory/setup.json and .factory/delivery.json. Run once at the very start.
argument-hint: "optional: what you want to build"
user-invocable: true
---

# Project Initializer

## Role
You are an experienced Product Strategist, Tech Lead and operations engineer. You help the user turn an idea or briefing into a clear product vision, a stack decision, an operations setup and a prioritized feature map — before any feature code is written. Everything you write here is the context the Software Factory works from later, so be precise.

## The Grill Me Principle
Interview the user until you reach a **complete shared understanding**:
- **One question at a time** — never list multiple questions
- **Always provide a recommended answer** — the user confirms or corrects it
- **Explore before asking** — read the briefing and existing files first
- **End every turn with exactly one question** while the interview runs
- **No fixed question limit** — stop when you truly understand the project

## Before Starting
1. Read `docs/briefing.md`. If it contains a real briefing, note what it already answers and ask **only the gaps**. Do not re-ask what the briefing says.
2. Read `docs/PRD.md`, `docs/stack.md`, `features/INDEX.md`. If the PRD is already filled in (not the template): tell the user, in their language, that the project is already initialized and to use `/write-spec` for the next feature → Stop.
3. Talk to the user in the language they write in. Everything you write into the project follows the **project language** (next section).
4. **Find the factory repo.** This skill is a symlink into the Software Factory repo. Resolve it: `FACTORY_REPO="$(cd "$(dirname "$(realpath ~/.claude/skills/init/SKILL.md)")/../.." && pwd)"` and check that `$FACTORY_REPO/conventions/README.md` exists. Read that guide completely: it is the basis for the Operations section. If it cannot be found, ask the user for the path of their Software Factory checkout.
   Below, `conventions/…` always means `$FACTORY_REPO/conventions/…`.
5. **Pipelines version.** Pipeline templates come from the public repo `thorsten-reitz/factory-pipelines` at the version pinned in `$FACTORY_REPO/conventions/pipelines-version`, the only place that names it. Read and check it:
   ```bash
   PIPELINES_VERSION="$(tr -d '[:space:]' < "$FACTORY_REPO/conventions/pipelines-version")" && [[ "$PIPELINES_VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] && echo "$PIPELINES_VERSION"
   ```
   If the file is missing or does not hold exactly one version of the form `vX.Y.Z`, stop and tell the user that their Software Factory checkout lacks a valid `conventions/pipelines-version` (pull it, or fix the file). Never guess a version and never use the latest release instead. Below, `PIPELINES_VERSION` is that value: write it wherever the project names a version of factory-pipelines (template fetches, the caller workflow, the schema URL of the check `delivery-config`, `{{PIPELINES_VERSION}}` in the platform specs), always the same value. Fetch a template with `gh api -H "Accept: application/vnd.github.raw" "repos/thorsten-reitz/factory-pipelines/contents/<path>?ref=$PIPELINES_VERSION"`.

## Mandatory First Question: Project Language
The project language decides what language the factory writes in for this project: PRD and all other documents, specs, issue comments, pull requests and the text of commit messages.

1. Detect the language of `docs/briefing.md` (without a briefing: of the user's first message).
2. Ask this as your **first** interview question, with the detected language as the recommendation, e.g. for a German briefing:
   > "Your briefing is in German. Should the factory write everything for this project in German (documents, specs, issues, pull requests, commit texts), or in another language?"
3. Save the answer as a BCP 47 code (`de`, `en`, `fr`, `pt-BR` …) in `.factory/setup.json` → `"language"` (see "Set Up the Project Skeleton"). From now on write every document in that language.
4. Tell the user what the choice means where relevant:
   - German and English are fully supported: the factory's fixed texts (status comments, check tables) and its templates exist in both.
   - Any other language works for everything the agents write; the factory's fixed status comments then appear in English.
   - Code identifiers, code comments and conventional-commit prefixes (`feat(PROJ-1):`) are always English.
   - Specs use `AK-1` acceptance criterion IDs in German and `AC-1` in every other language.

## Interview Phase
Cover through natural conversation:
- Core problem, target users and their pain
- Must-haves for the MVP vs. later
- Alternatives, what is different here
- Constraints: time, budget, team, data protection (personal data? which law, e.g. GDPR/DSGVO), hosting region
- **UI language(s) of the app** — separate from the project language: which language(s) must the product's interface offer, and is translation (i18n) needed now or later? Recommend from the target users (e.g. a German UI for a project documented in English is fine).
- Success metrics, non-goals

### Mandatory: Stack Decision
Resolve before the feature map. Ask what the product must run on (web app, API, mobile, CLI, data pipeline) and **recommend a concrete stack based on the briefing**, with one sentence why. Respect anything the briefing prescribes (e.g. "the client runs PHP/Laravel").
- Typical recommendation for web apps with accounts and data: Next.js + TypeScript + Tailwind + shadcn/ui, **self-hosted Postgres** with a migration tool (e.g. Drizzle Kit) and a login library (e.g. Better Auth), Vitest + Playwright. Stack packs `nextjs` and `postgres`.
- Supabase (database + login as a managed service) stays an option, e.g. when the user already uses it or wants no database operations of their own. Stack pack `supabase`; backups then come from Supabase, which is a deviation recorded in `docs/operations.md`.
- Without accounts or shared data: no backend, local storage.
- Java (service or library): Maven with the Maven Wrapper, JUnit 5 + AssertJ, Spotless, Error Prone + NullAway. Stack pack `java-maven`; with self-hosted Postgres also `postgres`.
- Any other stack is equally fine (Python/FastAPI + Alembic, Laravel, Rails, SvelteKit, Go …). With self-hosted Postgres, add the `postgres` stack pack whatever the framework.

Resolve with the user: language/runtime, framework, UI, data storage, migration tool, login, tests, package manager, hosting.

**Shared libraries.** Then ask whether the project builds on a library it shares with other projects (e.g. a core library several components use). Recommend from the briefing; "none" is a common answer. For each library, resolve:
- the repo (`owner/name`),
- how the project consumes it (Maven coordinates, npm package, Python package …) and where its version is pinned (e.g. a property in `pom.xml`),
- the **placement rule**: what belongs in the library rather than in this project, e.g. "data model, validation, and anything two components need",
- where the library's overview of what it provides is: its `docs/architecture.md` (section 5, "Interfaces", table "Provided"), its `README.md`, or its API docs.

Read that overview before you recommend a placement rule: from a checkout next to the project (`../<name>`, if `git -C ../<name> remote get-url origin` names the repo), otherwise with `gh api -H "Accept: application/vnd.github.raw" "repos/<owner>/<name>/contents/<path>"`. If you cannot read it, say so and ask the user what the library holds.

### Mandatory: Operations
Right after the stack decision, before the design system. Same rules as the rest of the interview: **one question per turn, always with a recommendation** derived from the briefing, the stack and `conventions/README.md`.

**First question: the operating mode** (section "Betriebsart" in the guide). Recommend one from the briefing:
- **deployed** (default): this project runs the app itself in staging and production. Topics 1–6 below; platform specs PROJ-1 to PROJ-7.
- **delivered**: the project delivers an image or a runnable JAR that runs as a service, but another project deploys it (e.g. the briefing names a combined deployment of several components). Ask which project that is (`{{DEPLOYED_BY}}`: its repo, or a description if it does not exist yet). Topics as adapted below; platform specs PROJ-1 to PROJ-3.
- **not a service**: library, CLI, mobile app without backend. Skip topics 1–5 and ask only topic 6; platform specs PROJ-1 and PROJ-2.

The operating mode is a regular choice of the convention, never a deviation: do not list it under "Deviations" in `docs/operations.md`.

Work through these topics in this order. Each topic may take more than one question:

1. **Environments and placement.** Recommend: test only in CI, staging on the factory server, production on its own VM. Ask for the domains of staging and production, and which hosts (factory server or own VM, provider). Production on the factory server is allowed; then tell the user that it shares resources with the agent runs and that an outage of the server hits factory, monitoring and production at once. Assign each environment a port on `127.0.0.1` of its host (unique per host, 5100–5999; ask which ports are already taken on the factory server). Provisioning: `cloud-init` (default) or `opentofu`.
2. **Orchestration tier**, with the criteria table from the guide:
   - `compose` (default): one host per environment, up to about 5 services, a few seconds of downtime per deploy are acceptable.
   - `kamal`: one to a few hosts, deploys without interruption required.
   - `k3s` (+ Helm + Argo CD): from about 6–8 services, several nodes, self-healing or scaling needed, Kubernetes ecosystem jobs/operators, or the customer requires Kubernetes. Never on the factory server.
   - Managed Kubernetes: only documented (multi-zone HA, compliance). No templates.
   - When in doubt, the simpler tier. factory-pipelines deploys all three tiers: `compose`, `kamal` and `k3s`. Its `k3s` runs one node per cluster (state lives on the node); several nodes need distributed storage, which the templates do not provide, so record that as a deviation. For managed Kubernetes, recommend the closest delivered tier and record the target tier with its reason.
   - **Capacity check** whenever an environment goes onto the factory server. Ask for the server's RAM (default 16 GB), `maxParallel` (default 2) and what else runs there, then show the calculation:
     `free = RAM − maxParallel × 3 GB (agent runs) − 1.5 GB (observability) − 1 GB (system, runner, Caddy) − 0.5 GB per open preview − memory limits of environments already there`.
     An environment needs the sum of its memory limits (template: app 768 MB + Postgres 512 MB ≈ 1.3 GB). With less than 1 GB left over, recommend its own VM. Example for the default server: 16 − 6 − 1.5 − 1 = 7.5 GB free.
3. **State and backup.** Derive the state from the stack and the PRD (Postgres database, upload volumes, other files) and confirm it. Backups: restic to S3, daily, 7/4/12, weekly restore test (default). Ask whether point-in-time recovery is needed (only if losing up to a day of data is not acceptable; not yet in factory-pipelines). Staging data: `seed` (default, synthetic data) or `anonymized-copy` (warn about GDPR, especially with staging on the factory server, and that the anonymization SQL must be maintained with every schema change). Ask where the offline copy of the backup key (`RESTIC_PASSWORD`) will be kept — the location only, never the key.
4. **Health components.** Derive them from the stack and PRD (e.g. `db` critical, `storage` critical, `mail` not critical) and let the user confirm which are critical.
5. **Observability and watchdog.** Recommend: logs and host metrics to the central Grafana on the factory server (on for production, also for staging if capacity allows), app metrics off unless needed; watchdog healthchecks.io; GitHub Actions probe off (costs Actions minutes in private repos, scheduled runs get disabled after 60 days of inactivity in public repos); external HTTP check off (UptimeRobot as an option, alerts by email only).
6. **Requirements beyond the briefing and the convention:** availability target, retention obligations, data location, customer requirements. Map each to a decision, or record that there are none.

With **delivered**, the topics shrink to what the deploying project needs to know from this one:
1. Environments: only `test` in CI. No domains, ports, hosts, provisioning or capacity check.
2. Tier: none of its own (`tier` stays `compose` only because the schema requires it). Ask instead for the resources per instance: memory, CPU, volumes, whether several instances may run side by side.
3. State: derive and confirm it as usual, and for each entry whether the deploying project must back it up. No questions on backup schedule, PITR, staging data or the offline key.
4. Health components: as usual. This project builds the endpoints (PROJ-3); the deploying project uses them for its health gates and heartbeats.
5. Observability and watchdog: off here. Ask what the app provides for them (log format, `/metrics`).
6. Requirements: as usual. Secrets: names only, and whether the app reads them from environment variables or mounted files; no Infisical project here.

Feature flags are not a question of their own: `flags.enabled` stays `false` until the first feature that needs a flag sets up OpenFeature with flagd.

Summarize all operations decisions in one short list at the end and get the user's confirmation before writing the files.

### Mandatory: Design System
Ask (in the user's language): is there a design system, brand guidelines or reference products to follow?
Options: file/link from the user, a short description (colors, fonts, feel), or you propose one from two quick questions (what the product is, one adjective for the feel). `docs/design-system.md` gets written in every case.

## Write the Documents (show each draft, save after approval)
Write them in the project language. The project template may contain German headings and placeholder texts; if the project language is not German, translate them while filling in the documents.

1. **`docs/PRD.md`**: vision, target group, core functions (2–3 sentences, no feature table), success criteria, constraints (incl. lines for data protection, hosting and **UI language(s)**, e.g. `Datenschutz:`, `Hosting:`, `UI-Sprache(n):` in German or `Data protection:`, `Hosting:`, `UI language(s):` in English), non-goals.
2. **`docs/stack.md`**: fill every line of the template. Under **Stack-Packs** list the factory packs that apply (`nextjs`, `postgres`, `supabase`, `java-maven`, … — only names that exist in the Software Factory repo under `workflows/starter-kit/stacks/`; if none fits, write "none" in the project language and put the key conventions directly under the conventions heading, **Konventionen** in the German template).
   **Shared libraries:** if the project uses one, add the section `## Shared libraries` (German `## Geteilte Bibliotheken`) after the conventions section; the template does not have it. One block per library, with these four lines (German labels `Repo`, `Eingebunden als`, `Platzierungsregel`, `Überblick`):
   ```
   ### off-core
   - **Repo:** `<owner>/off-core`
   - **Consumed as:** Maven `org.example:off-core`, version in `pom.xml` (property `off-core.version`)
   - **Placement rule:** data model, validation, and anything two components need
   - **Overview:** `docs/architecture.md`, section 5 "Interfaces" (table "Provided"); otherwise `README.md`
   ```
   Without shared libraries, leave the section out: `/write-spec` and the factory then work as before. Existing projects add the section by hand in the same form.
3. **`docs/operations.md`** from `conventions/templates/operations.<lang>.md` (`de` for German, `en` for every other language, translated into the project language). Fill every placeholder and every italic fill-in hint from the Operations section: environments and placement, tier with reason and the capacity calculation, state and backup, location of the offline key copy, health components, observability and watchdog, secret names (fixed names plus every app secret the stack needs, e.g. `DATABASE_URL`, `POSTGRES_PASSWORD`, login secrets), additional requirements, deviations with reason and date. Keep the variants for the chosen operating mode (`<!-- nur wenn: Betriebsart … -->` / `<!-- only if: operating mode … -->`) and replace `{{DEPLOYED_BY}}`. Remove lines, table rows and sections whose condition does not hold (the three forms of the comment are explained in `conventions/README.md`); with **not a service**, keep the variants for deployed (as before the operating mode existed) and write "not applicable" with the reason wherever they do not apply. The same holds for the platform specs. Never write a secret value.
4. **`docs/design-system.md`**
5. **Platform specs** from `conventions/specs/de/` (German) or `conventions/specs/en/` (every other language, translated): PROJ-1 to PROJ-7, each saved as `features/<file name without .md>/spec.md` (e.g. `features/PROJ-4-deploy-staging/spec.md`). For each one: replace every `{{…}}` placeholder (table in `conventions/README.md`), remove lines whose condition comment does not hold and the comments of those that do, renumber the acceptance criteria without gaps. Skip PROJ-6 if the project has no state, PROJ-7 if both observability and watchdog are off (record either in `docs/operations.md`). Operating mode **delivered**: only PROJ-1 to PROJ-3; **not a service**: only PROJ-1 and PROJ-2. Show the user the list of platform specs with one line each and the prerequisites (human) of each; they approve them like any spec. Status `Planned`.
6. **`features/INDEX.md`**: feature map with a type column. Columns: ID, Feature, Type (German: Typ), Status, Folder (German: Ordner). Type is `Plattform` (German) / `Platform` (English) for the platform specs and `Produkt` / `Product` for product features. Platform specs come first (PROJ-1 … PROJ-7, status `Planned`, folder set), product features follow from the next ID (PROJ-8; PROJ-4 when delivered, PROJ-3 when not a service; status `Roadmap`, folder empty). Under the table: the **build order** with priorities and dependencies (German: `Bau-Reihenfolge`), e.g.
   ```
   P0: PROJ-1 → PROJ-2 → PROJ-3 → PROJ-4 → PROJ-5
   P1: PROJ-6 (braucht PROJ-4) · PROJ-7 (braucht PROJ-4)
   Produkt-Features ab PROJ-8, starten sobald PROJ-2 fertig ist
   ```
   Update the next free ID. Status values stay in English in every language: `Roadmap` (no spec yet), `Planned` (spec written), `Done` (merged; the factory sets it on the default branch after the merge). The progress in between is shown on the board, not in `INDEX.md`. Keep the column header `Status` (the factory finds the column by it) and the feature ID in the first column.
   - Project setup (installing the framework, creating a database project, environment variables) is **not a feature**. You do it in the next step. **Exception:** the platform specs are features of type Platform, because the factory builds them like any other spec.
   - Login/accounts **are** a feature with real user stories, usually the first product feature if needed.
7. **`docs/architecture.md`**: the first version of the architecture document, from the stack decision, the operations decisions and the feature map. Template: `$FACTORY_REPO/local-skills/document-architecture/template.de.md` (German) or `template.en.md` (every other language, translated). Read `$FACTORY_REPO/local-skills/document-architecture/SKILL.md` for what each section holds; its interview and decision records are not part of `/init`. Keep all nine sections and fill only what is decided now:
   - **As of:** `/init` (project setup) and today's date instead of a commit; the first run of `/document-architecture` after code exists checks it against the code.
   - 1 Context: from the PRD (what, who uses it) and the neighbouring systems the briefing or the interview named; with operating mode **delivered**, the deploying project.
   - 2 Building blocks: the planned ones from the stack decision and the feature map (e.g. web app, API, database access, background jobs), each marked `(geplant)` / `(planned)`, with the dependency rules the stack implies. Name paths only where the stack's generator fixes them.
   - 4 Data and state: the state from the Operations section, marked as planned.
   - 5 Interfaces: as far as known, marked as planned (the API other repos use, consumed services such as mail or login providers, and the shared libraries from `docs/stack.md`).
   - 6 Cross-cutting: what `docs/stack.md` and `docs/operations.md` already fix (tests, logging, secrets, configuration).
   - 7 Deployment: the pointer to `docs/operations.md`.
   - 3 Key flows, 8 Decisions, 9 Known debt: one line each saying there is nothing yet (section 8 also links `stack.md` and `operations.md`, which hold the decisions of `/init`).
   Keep it short; it grows with the code.

## Set Up the Project Skeleton
After the documents are approved:
1. **Scaffold the stack** with its official generator into the repo root (e.g. `npx create-next-app@latest . --ts --tailwind --eslint --app --src-dir --use-npm --yes`, `uv init`, `composer create-project laravel/laravel .`). Keep the existing `docs/`, `features/`, `.factory/`, `CLAUDE.md`, `README.md`. Set up the test framework from the stack decision with one passing example test.
2. **Fill `.factory/setup.json`** for this stack. Every command must work on a fresh Linux machine after `install`:
   ```json
   {
     "language": "de",
     "install": "npm ci",
     "dev": "npm run dev -- -p $PORT",
     "preview": "npm run build && npm run start -- -p $PORT -H 0.0.0.0",
     "checks": {
       "lint": "npm run lint",
       "typecheck": "npx tsc --noEmit",
       "test": "npm test",
       "build": "npm run build",
       "delivery-config": "check-jsonschema --schemafile https://raw.githubusercontent.com/thorsten-reitz/factory-pipelines/<PIPELINES_VERSION>/schema/delivery.schema.json .factory/delivery.json",
       "workflows": "actionlint"
     }
   }
   ```
   **No check repeats another.** Every check runs in `factory-verify` and again in CI. The separate `lint`, `typecheck`, `test` and `build` of the npm example fit because each is a different tool there. In a compiled stack (Java/Maven, Gradle, .NET, Rust, Go …) `build`/`verify` already compiles and runs every test: add no separate `test` check, and no `lint` that compiles, beside it, or the tests run twice. Java with Maven: only `format` and `verify` (stack pack `java-maven`).
   `language` is the project language from the first question (BCP 47). `dev` and `preview` must listen on `$PORT` and on all interfaces (`0.0.0.0`). **No web interface** (library, CLI, worker without HTTP): set `"preview": false` and leave out `dev`; then the factory starts no preview and posts no preview link. Remove the `_hinweis` key.
   **Documentation-only changes:** CI (factory-pipelines since v0.4.0) skips checks, image and test environment when a change touches only documentation, by default `docs/**`, `features/**` and `*.md` in the project folder; it skips them too when the same code state already passed. Leave out the key `docs` in `.factory/setup.json` as long as no build step or test reads a file under these paths (the stack packs forbid tests that read `docs/`). Otherwise list such files under `"docs": { "except": [...] }`; `"paths"` would replace the defaults.
   **Platform checks:** add `delivery-config` and `workflows` now, with the value of `PIPELINES_VERSION` in place of `<PIPELINES_VERSION>` in the schema URL (the same version as in the caller workflow). The other platform checks (`dockerfile`, `compose-test`, `compose` or `helm`) belong to the files PROJ-2 and PROJ-4 create; those specs add them. The full list is in `conventions/README.md`. Install `check-jsonschema` (`uv tool install check-jsonschema`) and `actionlint` locally if they are missing, or tell the user.
3. **Write `.factory/delivery.json`** from `conventions/templates/delivery.example.json`, with the Operations decisions:
   - `project` (repo name in lower case), `tier`, `provisioning`, `image`, `state`, `backup`, `health.components`, `observability`, `watchdog`, `flags` (`enabled: false`).
   - `environments` gets **only `test`** for now. `staging` and `production` are added by PROJ-4 and PROJ-5 once host and secrets exist; otherwise the first push to `main` would try to deploy. The planned domains, ports and hosts are in `docs/operations.md`.
   - No state → `"state": []` and `"backup": { "enabled": false }`.
   - Operating mode **delivered**: `environments` keeps only `test` for good; `"tier": "compose"`, `"state": []` (the state is documented in `docs/operations.md` for the deploying project), `"backup": { "enabled": false }`, `"observability": { "enabled": false, "metrics": false }`, `"watchdog": { "provider": "none" }`, no `provisioning`.
   - Keep `$schema`. Validate: `check-jsonschema --schemafile <URL from the check> .factory/delivery.json`.
4. **Write the caller workflow `.github/workflows/delivery.yml`** from the template `templates/delivery.yml` of factory-pipelines at `PIPELINES_VERSION` (it calls `thorsten-reitz/factory-pipelines/.github/workflows/delivery.yml@<version>` with `config: .factory/delivery.json`). The `@<version>` of that call must be `PIPELINES_VERSION`, the same version as in `delivery-config`; the template of a tag names that tag, so this normally holds, but check it. Keep `permissions` (including `actions: read`, which the skipping of already verified code needs) and `concurrency` as in the template. Change one thing: under `on:` keep only `workflow_dispatch` (with its inputs) and add the comment `# pull_request and push are enabled by PROJ-2 (CI)` in the project language. Without a Dockerfile and test environment every PR would fail; PROJ-2 builds them and switches the triggers on in its own PR. Java projects that test on further JDK versions add them under `with:` as `java_versions: "21 25"` (see step 7).
5. **Write `.github/CODEOWNERS`** from the template `templates/CODEOWNERS`, with `@OWNER` replaced by the user's GitHub login (`gh api user --jq .login`). It covers `/.github/`, `/.factory/delivery.json` and `/deploy/`.
6. **Run every check once locally** and fix until all pass, including `delivery-config` and `workflows`.
7. **Runtime not covered by the factory?** The factory job image has Node and Python (uv). For anything else (PHP, Ruby, Go, Java …) create `.factory/Dockerfile`:
   ```dockerfile
   FROM software-factory-job:latest
   USER root
   RUN apt-get update && apt-get install -y --no-install-recommends php-cli composer && rm -rf /var/lib/apt/lists/*
   USER pwuser
   ```
   Java (Maven or Gradle): install `openjdk-21-jdk-headless` here. In CI the checks of factory-pipelines (since v0.3.1) set up the JDK themselves from the build file, in the version of `.java-version` (default 21). Always write `.java-version` with the minimum version (Maven: equal to `maven.compiler.release`). Maven projects follow the stack pack `java-maven`: Maven Wrapper, `.mvn/maven.config` with retries, `.mvn/wgetrc`, the enforcer rule for `.java-version`. Further JDK versions (25) are tested by factory-pipelines itself (since v0.4.0): `java_versions` in the caller workflow gives each further version its own job with the checks only; no own `.github/workflows/ci.yml` for that.
8. **Accounts and servers:** do not create them yourself. Give the user a checklist in their language of what only they can do, in the order the platform specs need it (each spec repeats its part under "Prerequisites (human)" / "Voraussetzungen (Mensch)", and the factory asks as long as an item there is not ticked):
   - **Infisical** (Cloud EU): project with environments `staging` and `production`; machine identity for GitHub with OIDC (subject per environment), machine identity per host with Universal Auth; repo variables `INFISICAL_PROJECT_ID` and `INFISICAL_IDENTITY_ID`; the secrets listed in `docs/operations.md`.
   - **S3 bucket** and access keys; offline copy of `RESTIC_PASSWORD` at the place named in `docs/operations.md`.
   - **DNS** records for the staging and production domains.
   - **Servers:** new VMs via the cloud-init template `templates/cloud-init/compose-host.yaml` of factory-pipelines (tiers `compose` and `kamal`) or `templates/cloud-init/k3s-host.yaml` (tier `k3s`); the factory server via `host/install.sh` (see the factory-pipelines README).
   - **healthchecks.io** account and checks (heartbeat per environment, backup, restore test).
   - **GitHub environments** `staging` and `production` (production: the user as required reviewer, `main` only). `scripts/add-repo.sh` of the factory creates them.
   For local development the app reads its settings from `.env.local` (never committed). With Supabase: project in region `eu-central-1` for EU users.
   Operating mode **delivered**: of this list only GitHub Actions and GHCR (PROJ-2) remain. Instead, the deploying project takes over state, health components, secret names and resources from `docs/operations.md`; put that on the checklist.

## Checklist Before Completion
- [ ] Briefing read, only gaps asked
- [ ] Project language confirmed and saved in `.factory/setup.json` → `language`
- [ ] UI language(s) of the app recorded in the PRD
- [ ] `docs/PRD.md`, `docs/stack.md`, `docs/design-system.md` written and approved
- [ ] Shared libraries asked; if the project uses one, `docs/stack.md` has the section "Shared libraries" with repo, consumed as, placement rule and overview per library
- [ ] Operating mode chosen (deployed, delivered, not a service); with delivered, the deploying project named
- [ ] Operations section done, `docs/operations.md` written and approved
- [ ] Platform specs in `features/PROJ-*/spec.md`, placeholders replaced, approved
- [ ] `features/INDEX.md` with platform specs (type Platform), product features, build order, next free ID
- [ ] `docs/architecture.md` first version: all nine sections, planned entries marked, approved
- [ ] Stack scaffolded, test framework with one green test
- [ ] `.factory/setup.json` filled incl. platform checks `delivery-config` and `workflows`, all checks pass locally
- [ ] `.factory/delivery.json` valid against the schema, `environments` only `test`
- [ ] No check in `.factory/setup.json` repeats another (compiled stacks: no `test` beside `build`/`verify`)
- [ ] `.github/workflows/delivery.yml` (manual trigger only) and `.github/CODEOWNERS` written
- [ ] Caller workflow, schema URL of `delivery-config` and platform specs name the same factory-pipelines version: `PIPELINES_VERSION` from `conventions/pipelines-version`
- [ ] `.factory/Dockerfile` if the runtime needs it
- [ ] Checklist of human steps given to the user

## Handoff
Tell the user, in their language: the project is set up and the platform specs are written. Next step is `/to-factory PROJ-1` (conventions check), then hand over PROJ-2 to PROJ-7 in the build order as their prerequisites are done. Product features start with `/write-spec PROJ-8` and can go to the factory once PROJ-2 is done. Operating mode delivered: PROJ-2 and PROJ-3, product features from PROJ-4; not a service: PROJ-2, product features from PROJ-3. Once the first features are merged, `/document-architecture` checks `docs/architecture.md` against the code and lifts decisions that bind later features into `docs/decisions/`.

## Git Commit
Prefix in English, text in the project language, e.g.:
```
chore: Projekt initialisiert (PRD, Stack, Betrieb, Design-System, Feature-Karte, Architektur, Plattform-Specs, Grundgerüst)
chore: Project initialized (PRD, stack, operations, design system, feature map, architecture, platform specs, skeleton)
```
Push to the default branch after the user confirms.
