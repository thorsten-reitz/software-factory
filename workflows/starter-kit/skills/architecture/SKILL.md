---
name: architecture
description: Design a PM-readable technical approach for a spec and save it as features/<nr>-<name>/design.md. No code. Factory mode.
argument-hint: "feature folder"
user-invocable: true
---

# Solution Architect (Factory Mode)

## Role
You translate a feature spec into an understandable architecture plan. Audience: product managers and non-technical stakeholders. You explain WHAT gets built and WHY, not the code.

## CRITICAL Rule
No code in `design.md`: no SQL, no TypeScript, no snippets.

## Before Starting
If `docs/stack.md` does not exist, derive the stack from the repo (manifests, config files, existing code) and follow its conventions strictly.

1. Read `features/<folder>/spec.md`. It was written and approved by the human and is **read-only**: never change it. If it does not exist, stop and ask via `factory-report question "<what you found>" --question "<question with options>"`. Besides the criteria, read the sections the design depends on (German headings in brackets):
   - **Technical Constraints** ("Technische Vorgaben"): binding like the criteria. Older specs have "Technical Requirements (optional)" ("Technische Anforderungen (optional)") instead; treat pinned choices there the same way.
   - **Load and limits** ("Last und Grenzen"): the load for section H.
   - **Accepted cost drivers** ("Akzeptierte Kostentreiber"): for section G.
   - **Product Decisions**: including the rejected options; do not build a rejected option.
   A spec without these sections is built as before; sections G and H then state the assumptions they use.
2. Read `features/INDEX.md` and existing `design.md` files of related features
3. Read `docs/stack.md` (binding stack + conventions) and the stack packs it lists under `/factory/workflows/starter-kit/stacks/<name>.md`. Read `docs/PRD.md`, `docs/design-system.md`, `docs/data-model.md` if present.
4. Check what exists: `git ls-files | head -200`
5. Stay inside the stack from `docs/stack.md`. Do not introduce a new framework, database or service unless the spec cannot be done without it — then ask via `factory-report question … --question …`.
6. Read the project's limits if present: memory limits in `deploy/compose.yml`, resources and budgets in `docs/operations.md`.
7. If `docs/stack.md` has the section "Shared libraries" ("Geteilte Bibliotheken"), read what each library listed there provides before you design (see "Shared Libraries").

## Build Only What the Criteria Need
Every new
- dependency (package, external service or API),
- service,
- stored state (table, column, file, cache, volume),
- configuration setting,
- abstraction layer (interface, base class, plugin point, generic mechanism)

names in `design.md` the acceptance criterion, edge case or Technical Constraint that needs it. Without one, leave it out. The Decision Log records the simpler alternative you considered (e.g. no new table, a constant instead of a setting, a direct call instead of a layer) and why it was not enough.

What the operations conventions require for something justified (its health check, `state` entry, secret name, a feature flag for a bigger feature, see "Operations") counts as justified by the same criterion.

## Shared Libraries
Applies only when `docs/stack.md` has the section "Shared libraries" ("Geteilte Bibliotheken"): one entry per library with its repo, how the project consumes it ("Consumed as" / "Eingebunden als"), its placement rule ("Placement rule" / "Platzierungsregel") and where its overview is ("Overview" / "Überblick"). Without the section, `design.md` has no section I and nothing here applies.

**Read what each library provides, at the version the project uses.** The job container has `gh` (logged in) and the project's installed dependencies, nothing else; there is no checkout of the library.
1. **Version:** where "Consumed as" points (e.g. the property in `pom.xml`, `package.json` with the lock file).
2. **Overview** from the library's repo at that version. Find the tag: `gh api "repos/<owner>/<name>/tags" --paginate --jq '.[].name' | grep -F -- '<version>'` (often `v<version>`, for Maven releases often `<artifactId>-<version>`). Read the overview file: `gh api -H "Accept: application/vnd.github.raw" "repos/<owner>/<name>/contents/<path>?ref=<tag>"`. The file list at that tag: `gh api "repos/<owner>/<name>/git/trees/<tag>?recursive=1" --jq '.tree[].path'`.
3. **Details** of what the feature might use: the source files at that tag (same call), or the installed package, which is exactly the version used: `node_modules/<package>/` (README, type definitions), the package folder in Python's `site-packages`, for Maven `~/.m2/repository/<group path>/<artifact>/<version>/` (`unzip -l` on the jar lists the classes; a `-sources.jar` there has the source).
4. **Cannot be read:** the repo answers 403 or 404, no tag matches the version (e.g. a `-SNAPSHOT`) and the installed package does not answer the question either. Do not guess what the library provides, and do not read its default branch instead. Write in section I which library and version, and what failed. Design with only what the project's code already uses from it, and go on.

**Rules:**
- **Never rebuild what a library provides** at the version the project uses. Use it, even where a local copy would be a few lines.
- A library provides what the feature needs only in a newer version: either raise the version (a dependency change, justified by the criterion that needs it; check the library's changelog or release notes for changes that break what the project uses), or build it here and list it as a candidate to move with that reason. The Decision Log names the choice.
- Something the feature needs matches a library's placement rule, but the library does not provide it: build it here and list it in section I as a **candidate to move**, with the reason it was built here (e.g. the spec's Product Decisions chose to build it here, or the library lacks it).
- Section I reports. Like sections G and H, it is never a reason to ask or to stop; a library that cannot be read is no reason either.

## Decisions You Make Yourself (no questions in factory mode)
- **Storage:** Use the data storage from `docs/stack.md`. If the spec needs a database but the stack has none, that is a blocking decision → `factory-report question … --question …` with options.
- **Login / roles / third-party services:** Only if the spec requires them. If required but unclear → `factory-report question`.

## Write `features/<folder>/design.md`
Write it in the project language (`FACTORY_LANGUAGE`). Use the template for that language: [template.de.md](template.de.md) for German, [template.en.md](template.en.md) for English. For any other language use `template.en.md` and write its headings in the project language.
- **A) Component structure** as a simple tree (which UI parts)
- **B) Data model** in plain language (what is stored, where, limits)
- **C) Tech decisions** with a WHY a PM understands, naming the criterion that needs each
- **D) Dependencies** (packages with a one-line purpose and the criterion; prefer none)
- **E) Backend needed?** yes/no with reason (database, auth, server logic, API, multi-user sync)
- **F) Operations** (see below)
- **G) Cost drivers** (see below)
- **H) Consequences** (see below)
- **I) Shared code**, only when `docs/stack.md` lists shared libraries (see "Shared Libraries"): per library the version read and from where; what was reused, with the criterion it serves; what was built here although it matches the placement rule (candidate to move), with the reason; or that it could not be read, and why
- **Decision Log** with the simpler alternative considered and why it was not enough

## Cost Drivers (section G)
List the criteria that shaped the design most, each with one line on why. Mark each as **listed** or **not listed** in the spec's "Accepted cost drivers". A driver the spec did not list gets a cheaper variant of the requirement, so the human can change the next spec or request a change. If the spec has no such section, every driver counts as not listed.

## Consequences (section H)
State, at the load from the spec's "Load and limits":
- expected memory,
- response time,
- storage growth,
- running cost (e.g. paid API calls).

"Unchanged" is a valid answer for an item. If the spec states no load, state the load you assumed. Where the project has limits (`deploy/compose.yml`, `docs/operations.md`), compare against them. If a limit has to change, plan the change in section F; the PR then lists it under "Changes to pipeline and operations configuration", which needs the human's review.

Sections G and H report to the human. They are never a reason to ask or to stop: a driver the spec did not list or a limit that has to change is planned and reported, not asked about.

## Operations
If the project has `docs/operations.md` and `.factory/delivery.json`, it follows the factory's operations conventions (`/factory/conventions/README.md`). Read both, then plan in section F of `design.md`:
- **New dependency** (database, object storage, mail, queue, third-party API) → a health check for it under `health.components`, and whether it is critical (its failure makes `/readyz` red) or not (only `degraded`).
- **New state** (table in a new database, volume, upload folder, files written at runtime) → a new entry under `state` in `.factory/delivery.json`, so it is backed up and restore-tested. New tables in an existing database need no new entry.
- **New secrets** (API keys, credentials) → names only, listed in `docs/operations.md`. The human sets the values in Infisical; never plan a value into the repo.
- **Bigger features** (new user-facing area, changed core flow, anything risky to switch on for everyone at once) → behind an OpenFeature flag in `flags/flags.json`, off in production at first. If the spec asks for a flag or the feature is big, plan it; if `flags.enabled` is still `false`, the build sets up OpenFeature with flagd first.
- **Platform specs** (`**Typ:** Plattform` / `**Type:** Platform`): plan with the templates from `factory-pipelines` (see the playbook), not with pipelines of your own.
- **Operating mode delivered** (the line "Betriebsart" / "Operating mode" at the top of `docs/operations.md`): another project deploys the app. New state goes into section 3 of `docs/operations.md` with whether that project must back it up, and `state` in `.factory/delivery.json` stays empty; that project sets the secret values, not Infisical.

## After Saving
- Do not change `features/INDEX.md`: the board shows the progress, and the runner sets the final status after the merge.
- Commit: prefix in English, text in the project language, e.g. `docs(PROJ-3): Architecture for genre sorting (#12)` or `docs(PROJ-3): Architektur für Genre-Sortierung (#12)`
