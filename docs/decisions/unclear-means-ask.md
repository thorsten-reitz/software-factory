# Unclear means ask, not guess

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; fixed limit in `playbooks/improve.md`; `playbooks/factory.md` (rules 2 and 3), `image/bin/factory-report`, `local-skills/to-factory/check-rules.md`

## Context

Agents run unattended; nobody reads the chat. A guess on an open decision produces a PR that builds the wrong thing, which costs a full build and review to find out. A question on the issue costs one comment.

## Decision

When a run meets an open decision it cannot resolve from the spec, the code or the documents, it ends with `factory-report question`, naming the decision and offering two or three concrete options with a recommendation (since #46 as `--option` arguments with `--recommend`, shown as a lettered list). It never asks in the chat (no `AskUserQuestion`, no plan mode) and never waits. The human's answer on the issue is binding; the runner restarts the same phase with mode `answer`, and an answer of just a letter reaches the agent with the text of that option.

## Alternatives considered

- **Build the most likely option and list it under "Assumptions":** still used for small, reversible choices the spec leaves open; for anything that changes behaviour, a wrong guess costs more than a question.

## Consequences

- Every new phase or skill needs a way to end with a question; `factory-report question` requires `--question`.
- The check rules (`check-rules.md`) decide what counts as "unclear" for a spec: one unclear criterion is a question, a fundamentally unbuildable spec a rejection.
- Issues may wait on the human; the board's Question column shows them.

## Check

- `grep -n 'needs --question' image/bin/factory-report` finds the guard for `question` and `rejected`; `grep -n 'needs 2 to 4 options' image/bin/factory-report` finds the guard for the options.
- `git grep -n "AskUserQuestion" -- playbooks/ workflows/` finds only the prohibition in `playbooks/factory.md` (rule 2).
