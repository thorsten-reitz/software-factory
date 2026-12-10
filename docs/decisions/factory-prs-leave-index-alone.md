# Factory PRs leave features/INDEX.md alone, the runner sets Done after the merge

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `playbooks/factory.md` (rule 4), `workflows/starter-kit/workflow.md` ("Status in features/INDEX.md"), `runner/feature-index.ts` (`syncIndex`, `markIndexDone`, `indexPullRequest`)

## Context

`features/INDEX.md` is one table for all features of a project. Two factory PRs that both update their row conflict with each other, and a status set in a PR is wrong until the PR is merged.

## Decision

No factory PR changes `features/INDEX.md`. The board shows the progress. After a merge, the runner sets the feature's status cell to `Done` on the default branch: by a direct commit with `[skip ci]` where branch rules allow it, otherwise through one docs PR on `factory/index-status` that it keeps current. It never overwrites `Done` or `Deployed`; `Deployed` is set by the human.

## Alternatives considered

- **Each PR updates its own row:** two parallel PRs conflicted in the table (comment in `runner/feature-index.ts`, "Feature-Status in features/INDEX.md").

## Consequences

- Skills and playbooks must tell agents not to edit `INDEX.md`; new statuses in `INDEX.md` are written by the human or the runner.
- Projects with strict branch rules get an extra docs PR to merge from time to time.

## Check

- `git grep -n "INDEX.md" -- workflows/starter-kit/skills/ playbooks/` finds only reads and the instructions not to change it.
- `git grep -n "skipCi(" -- runner/feature-index.ts` finds the direct commit in `syncIndex`.
