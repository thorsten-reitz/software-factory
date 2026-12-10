# The runner writes no code

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `README.md` (Runner), `runner/main.ts` (header comment); amended for #60 by the owner on 2026-12-10 (rebase of a PR in review by GitHub), `runner/ci.ts` (`requestRebase`)

## Context

The runner runs as root, permanently, with the GitHub login and the Claude token. Everything that interprets project content (clone, install, checks, Claude Code) is less predictable and belongs in a disposable container with limits.

## Decision

The runner orchestrates only: it reads issues, starts and evaluates containers, sets labels, board fields and comments, and keeps previews and the incident intake. It never edits project code, runs project commands on the host or commits to a project branch. The one content write it makes is the status cell update in `features/INDEX.md` after a merge, through the GitHub API ([factory-prs-leave-index-alone.md](factory-prs-leave-index-alone.md)).

One exception (#60): for a factory PR in review that is only behind its base, has no conflict and whose repository has required checks, the runner may ask GitHub to rebase the branch (GraphQL `updatePullRequestBranch` with `updateMethod: REBASE` fixed in the request, never MERGE, with `expectedHeadOid`). GitHub creates the commits; the runner runs no git and no project code. The rebased commit must pass the same rules as a build (spec untouched, no merge commits, no secret-scan exceptions), and the repository's green required checks stand in for `factory-verify` on it. Everything else, including any conflict, stays an agent run in a container.

## Alternatives considered

- **Let the runner do small fixes itself (e.g. a rebase in review) with git on the host:** would run git and project hooks as root on the host; the factory starts a short update run in a container instead. Asking GitHub to rebase (above) runs nothing on the host and was accepted for the clean case only.
- **Use the REST endpoint `PUT …/pulls/{n}/update-branch`:** it updates by merging the base into the branch, which [factory-branches-are-rebased.md](factory-branches-are-rebased.md) forbids.

## Consequences

- New behaviour that changes a project repo is a new run mode or phase in a container, not runner code. The GitHub rebase in review is the only exception; widening it needs a new decision.
- The runner stays small enough to reason about as root; project-specific images (`.factory/Dockerfile`) are built with Docker, not run on the host.

## Check

- `git grep -nE '"-X", "(PUT|POST|PATCH)"' -- runner/ ':!runner/*.test.ts'` finds only the writes of `features/INDEX.md` in `syncIndex` and `indexPullRequest`.
- `git grep -nE 'updatePullRequestBranch|update-branch' -- runner/ admin/ ':!runner/*.test.ts'` finds only `runner/ci.ts` (`REBASE_MUTATION` with `updateMethod: REBASE` and no `MERGE`, and the call in `requestRebase`); the test "Rebase durch GitHub: die Methode steht fest auf REBASE" guards the constant.
- `git grep -nE '"git", .*"(commit|push)"' -- runner/ ':!runner/*.test.ts'` finds nothing.
