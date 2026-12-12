# The factory never merges

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; fixed limit in `playbooks/improve.md`; `playbooks/factory.md` (rule 5), `README.md`, `conventions/README.md` (principles)

## Context

The factory works unattended with the owner's GitHub login, which can merge. A merge puts code on the default branch and, in projects with factory-pipelines, may deploy it. The human's review is the last gate before that.

## Decision

No part of the factory merges a pull request, enables auto-merge or pushes to a project's default branch. The human reviews and merges. The single write to a default branch is the runner's status update in `features/INDEX.md` after a merge (see [factory-prs-leave-index-alone.md](factory-prs-leave-index-alone.md)); it changes only status cells and falls back to a docs PR where branch rules forbid it.

## Alternatives considered

- **Auto-merge after a passed acceptance:** the acceptance is a second agent, not a human; a wrong spec or a shared blind spot would reach the default branch unseen.

## Consequences

A factory GitHub App has no repository Administration permission and is never listed as a bypass actor in a branch ruleset. A protected default branch can receive the feature-index update through the existing docs pull request. A human reviews and merges it.

- No runner code, tool, skill or playbook may call `gh pr merge`, enable auto-merge or push to the default branch.
- The factory keeps a PR mergeable (rebase in review, required checks green) so the human's merge is one click.
- Throughput is bounded by the human's reviews.

## Check

- `git grep -nE "pr merge|merge --auto|enablePullRequestAutoMerge" -- runner/ admin/ image/ scripts/ ops/ setup.sh` finds nothing.
- `git grep -n "gh pr merge" -- playbooks/ workflows/` finds only the prohibition in `playbooks/factory.md` (rule 5).
