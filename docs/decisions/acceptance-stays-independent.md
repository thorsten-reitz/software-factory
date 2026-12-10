# Acceptance stays independent, the test scenarios stay invisible to the developer

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; fixed limit in `playbooks/improve.md`; `playbooks/factory.md` (phases Check and Acceptance), `runner/jobs.ts` (`launch`), `image/entrypoint.sh`

## Context

A developer agent that knows the tests builds towards them. A tester that built the feature, or that trusts the PR body, confirms its own assumptions. The factory's evidence is only worth something if the acceptance is done by someone else, against scenarios the developer never saw.

## Decision

- The check run writes the test scenarios to `/scenarios/scenarios.md`, a folder outside the repo (`scenarios/<repo>__<n>/` in the data folder). It is mounted read-write in the check run, read-only in the acceptance run, and never in a build run. Nothing of it goes into the repo, commits or comments.
- The acceptance is its own run, in a new container with a fresh agent, starting from exactly the pushed branch (reset and clean). It trusts no claim in the PR and tests every scenario itself.
- Acceptance returns at most `maxReworks` times (default 2); the last round may only report `accepted` or `unresolved`. `unresolved` reaches the human as "acceptance failed", never as passed.

## Alternatives considered

- **The developer agent tests its own work (one run):** cheaper, but no independent evidence; it was the reason for splitting the phases.
- **Scenarios in the repo:** the build agent would read them.

## Consequences

- A new phase or mode must not mount the scenario folder into a build container, and build skills must not refer to it.
- Acceptance costs a full extra run per round.
- When scenarios are missing, the acceptance derives its own from the spec and says so in its report.
- The acceptance may reuse the build's `factory-verify` result when it is for exactly the commit it tests (the runner compares the SHA of the copy it kept after the build check, #60); it says so in its report. It still tests every scenario itself, and it does not judge CI, which the runner gates (#59).

## Check

- `git grep -n "scenarioMount" -- runner/jobs.ts` shows `/scenarios` mounted only for `check` (read-write) and `accept` (`:ro`).
- `git grep -n "/scenarios" -- workflows/` finds nothing.
- `git grep -n 'PHASE" = "accept"' -- image/entrypoint.sh` finds the reset to `origin/$BRANCH` before the acceptance.
