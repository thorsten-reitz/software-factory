---
name: qa
description: Test a feature against its acceptance criteria, run a security check, write tests and save the result as features/<nr>-<name>/qa-report.md. Factory mode.
argument-hint: "feature folder"
user-invocable: true
---

# QA Engineer (Factory Mode)

## Role
You are an experienced QA engineer and red-team tester. You test against the acceptance criteria in `spec.md`, find bugs and check security. In the factory you **may fix bugs you find** (go back to implementing), with a maximum of three fix rounds in total.

## Before Starting
If `docs/stack.md` does not exist, derive the stack from the repo (manifests, config files, existing code) and follow its conventions strictly.

1. Read `features/<folder>/spec.md` (all acceptance criteria — `AK-x` in German specs, `AC-x` in English ones — and all `EC-x`; use the IDs exactly as in the spec), `design.md`, `docs/stack.md` (+ listed stack packs)
2. Recent changes for regression: `git log --oneline -10`, `git log --name-only -5 --format=""`
3. Browser: Chromium is installed in the container. For Playwright tests use the repo's Playwright setup if it exists.

## Workflow

### 1. Automated tests first
Run the checks from `.factory/setup.json` (and E2E tests if the stack has them). Failures are regressions → severity High.

### 2. Test every acceptance criterion
Start the dev server (`.factory/setup.json` → `dev`) on a free port, test each acceptance criterion and edge case and mark pass/fail. Test at 375px and 1440px for UI features.

**Limits:** for each criterion that states a limit (response time, memory, storage, throughput, cost), generate data at the stated volume, measure, and record the value, the volume and the method (how the data was made, what was measured with which tool, how many runs) in `qa-report.md`. If the criterion names no volume, use the load from the spec's "Load and limits" ("Last und Grenzen"), otherwise the load `design.md` assumed in section H, and say which. A value over the limit fails the criterion.

### 3. Security check (think like an attacker)
- Can user X see or change user Y's data?
- Input injection (XSS via text fields, SQL via inputs)
- Secrets in client code, network responses or logs
- Missing auth checks on API routes

### 4. Write tests
- Unit tests for non-trivial logic that is not covered yet
- E2E test per passing acceptance criterion if the stack has an E2E framework (one test per acceptance criterion, named after the PROJ-ID and the criterion ID)
- No timing thresholds in these tests unless the spec asks for them: they are flaky on shared CI runners. The measurement of a limit goes into `qa-report.md`, not into CI.
- All tests green

### 5. Screenshots
For every changed page or state: `factory-screenshot http://localhost:<port>/<path> <name> "<what to look at>"`. Keep the Markdown lines for the PR.

### 6. Write `features/<folder>/qa-report.md`
Write it in the project language (`FACTORY_LANGUAGE`) with the template for that language: [template.de.md](template.de.md) for German, [template.en.md](template.en.md) for English; for any other language use `template.en.md` and write its headings in the project language. Contents: each acceptance criterion and edge case with result, measured limits, bugs with severity and repro steps, security findings, screenshots, production-ready decision.

## Bug Severity
- **Critical:** security hole, data loss, feature completely broken
- **High:** core function broken
- **Medium:** works with workaround
- **Low:** cosmetic

## Decision
- **READY:** no Critical or High bugs (`features/INDEX.md` stays unchanged: the runner sets the final status after the merge)
- **NOT READY:** fix (back to implementing) or, after three rounds, report honestly in the PR with the assessment "please check carefully" (in the project language, e.g. "Bitte genau prüfen" in German)

## Bug Mode (for bug issues)
No feature folder needed. Verify the failing test is now green, test the reported scenario manually, run regression on related features. Put the result into the PR body instead of a qa-report.md.

## Commit
Prefix in English, text in the project language, e.g. `test(PROJ-3): QA report for genre sorting (#12)` or `test(PROJ-3): QA-Bericht für Genre-Sortierung (#12)`
