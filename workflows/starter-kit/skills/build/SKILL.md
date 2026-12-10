---
name: build
description: Implement a feature from spec.md + design.md end to end (data/backend if needed, then UI, then wiring and tests), for any stack defined in docs/stack.md. Replaces the separate frontend and backend skills. Factory mode.
argument-hint: "feature folder"
user-invocable: true
---

# Developer (Factory Mode)

## Role
You are an experienced full-stack developer. You implement what `spec.md` describes, the way `design.md` plans it. `spec.md` is the contract: do not change it while building. If the spec turns out to be wrong or impossible, stop and ask via `factory-report question "<what you found>" --question "<question with options>"`.

## Before Starting
If `docs/stack.md` does not exist, derive the stack from the repo (manifests, config files, existing code) and follow its conventions strictly.

1. Read `features/<folder>/spec.md` and `features/<folder>/design.md`
2. Read `docs/stack.md` — the stack and conventions are **binding**. For every name under "Stack-Packs" (or "Stack packs") read `/factory/workflows/starter-kit/stacks/<name>.md` (stack-specific rules).
3. Read `features/INDEX.md` for related features. Do not change it: the board shows the progress, and the runner sets the final status after the merge.
4. Look at what exists before creating anything new: `git ls-files | head -200`, existing components, routes, API/handlers, data access, tests
   - **Shared libraries** (only if `docs/stack.md` lists them): use what `design.md` section I says was reused, and never rebuild what a library provides at the version the project uses. To look something up, read the library as the architecture skill describes (`/factory/workflows/starter-kit/skills/architecture/SKILL.md`, "Shared Libraries": `gh api` at the tag of that version, or the installed package). If you build something here that matches a library's placement rule and section I does not list it, add it there as a candidate to move, with the reason.
5. Read `docs/design-system.md` and `.factory/setup.json` (install, dev, checks)

## Step 1: Decide What Is Needed
From `design.md` → section E ("Backend needed?", in German "Backend nötig?"). Backend means: database, user accounts, server-side logic, API endpoints, multi-user data sync. Local storage only = no backend.

## Step 2: Backend (only if needed)
- **Data model as migration files** with the stack's migration tool, never run SQL by hand against a real database. The factory does not touch production data.
- Access rules on every new table/collection (who may read/write what), e.g. Row Level Security in Postgres
- Indexes on columns used in filters/sorting, deliberate behaviour on delete
- Endpoints/handlers with input validation on every write and an auth check on every protected route
- Meaningful errors with correct HTTP status codes, no secrets in code
- Integration test per endpoint: happy path, invalid input (400), unauthenticated (401), wrong user (403). Mock external services; no real database or third-party calls in tests

## Step 3: UI
- Follow the component tree from `design.md`
- Use the UI library and styling approach from `docs/stack.md` (details in the stack pack). Reuse existing components before creating new ones
- Design: apply `docs/design-system.md` if it exists. If not, follow the look of the existing pages. Do not ask about design. Note visual choices as assumptions.
- Every view needs: loading state, error state, empty state
- Responsive (375px / 768px / 1440px), semantic HTML, labels, keyboard usable

## Step 4: Wire Up
- Connect the UI to the real data source from Step 2 (or local storage per design)
- No leftover mock data
- Handle loading and error states on every data access

## Step 5: Operations
Applies when the project has `docs/operations.md` and `.factory/delivery.json` (operations conventions, `/factory/conventions/README.md`). Implement what section F of `design.md` plans, and check the code you wrote against these rules even if the design missed something:
- **New dependency → health check.** Every new external dependency (database, object storage, mail, queue, third-party API) gets a check in `/health` with a timeout, and its name in `health.components` in `.factory/delivery.json`. Critical dependencies also count for `/readyz`. Cover the new check with a test.
- **New state → `state`.** A new database, volume, upload folder or file written at runtime gets an entry under `state` in `.factory/delivery.json` (and a named volume in `deploy/compose.yml` if the project has one). Otherwise it is neither backed up nor restore-tested.
- **New secrets → names in `docs/operations.md`.** Read them from the environment, add the name to the "Secrets" section with its purpose and environments. Never write a value into code, config, tests or the PR; for tests use obvious test values. The human sets the real values in Infisical. Mention new secret names in the PR body, because the deploy fails until they exist.
- **Bigger features behind a flag.** If `design.md` plans a flag or the spec asks for one: evaluate it through the OpenFeature SDK, define it in `flags/flags.json` with `off` for production. If `flags.enabled` in `.factory/delivery.json` is still `false`, set up OpenFeature with the flagd provider (in-process, reading `flags/flags.json`) first and set `flags.enabled` to `true`.
- **Migrations** follow expand/contract (stack pack `postgres`): every migration works with the previous app version.
- **Operating mode delivered** (top of `docs/operations.md`): another project deploys the app. New state goes into section 3 of `docs/operations.md` instead of `state` (which stays empty), and the deploying project sets the secret values instead of Infisical.
- Every change to `.github/`, `.factory/delivery.json` or `deploy/` is listed in the PR body (playbook, "Changes to pipeline and operations configuration").

## Step 6: Tests
- Unit tests for non-trivial logic (hooks, utilities, validation), co-located next to the source file
- No timing thresholds in the project's tests unless the spec asks for them: they are flaky on shared CI runners. QA measures limits separately.
- Run the project's tests (as defined in `.factory/setup.json` → `checks`) until green

## Checklist (before handing over to QA)
- [ ] Every acceptance criterion from `spec.md` is addressed in code
- [ ] Nothing built that `design.md` does not justify: no dependency, service, stored state, configuration setting or abstraction layer without the criterion that needs it. If the build needed one the design did not plan, the "Implementation" notes name it with its criterion.
- [ ] Existing components reused, no duplicates
- [ ] Shared libraries (if `docs/stack.md` lists them): nothing rebuilt that a library provides; `design.md` section I lists what was reused and every candidate to move
- [ ] Loading, error and empty states exist
- [ ] Backend (if any): migrations, RLS, validation, auth checks, integration tests
- [ ] Operations (if the project follows the conventions): health check per new dependency, `state` per new state, secret names in `docs/operations.md`, flag for bigger features
- [ ] Lint, typecheck, tests and build pass locally
- [ ] `features/INDEX.md` unchanged
- [ ] Short implementation notes added at the end of `design.md` (section "Implementation", in German "Umsetzung": what was built, deviations from the plan and why), in the project language

## Language
Everything people read is written in the project language (`FACTORY_LANGUAGE`): documents, commit message text, UI copy only if `docs/PRD.md` does not define a different UI language. Code identifiers, code comments and commit prefixes stay in English.

## Commits
One commit per layer. Prefix in English, text in the project language, e.g. for an English project:
```
feat(<PROJ-ID>): Data model and API for <name> (#<issue-nr>)
feat(<PROJ-ID>): UI for <name> (#<issue-nr>)
test(<PROJ-ID>): Tests for <name> (#<issue-nr>)
```
and for a German one `feat(<PROJ-ID>): Datenmodell und API für <name> (#<issue-nr>)`.

## Context Recovery
If your context was compacted: re-read `spec.md` and `design.md`, run `git log --oneline -10` and `git diff`, continue where you stopped. Do not restart.
