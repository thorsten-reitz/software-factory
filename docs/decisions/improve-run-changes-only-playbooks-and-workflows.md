# The improvement run changes only playbooks, workflows and check rules

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `playbooks/improve.md` (step 3 and limits), `runner/improve.ts` (`maybeImprove`), `image/improve.sh`

## Context

The improvement run is an agent that proposes changes to the factory itself, based on the metrics and run summaries. Changes to the runner, the job image or the scripts affect security and every project at once, and are hard to judge from run statistics.

## Decision

The improvement run may change only files under `playbooks/` and `workflows/` and `local-skills/to-factory/check-rules.md`, at most three improvements per PR, each backed by at least two cases from the data. It never changes `runner/`, `image/`, `scripts/` or configuration, never weakens the limits listed in `playbooks/improve.md`, and always ends in a PR in the factory repo (or an issue when nothing is worth changing), which the human merges. It reads `runs/` and `metrics.jsonl` read-only.

## Alternatives considered

- **Let it change any file:** could rewrite its own guard rails; code changes go through issues and the normal factory flow instead.

## Consequences

- Improvements to code found by the run become issue proposals in its PR text, not code changes.
- The decision records in this folder are among the limits it must not weaken.

## Check

- `grep -n "Erlaubt sind nur" playbooks/improve.md` finds the allowed paths; `grep -n "Keine Änderungen an" playbooks/improve.md` finds the forbidden ones.
- `git grep -n '/data/runs:ro' -- runner/improve.ts` finds the read-only mount in `maybeImprove`.
