# The runner writes no code

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `README.md` (Runner), `runner/main.ts` (header comment)

## Context

The runner runs as root, permanently, with the GitHub login and the Claude token. Everything that interprets project content (clone, install, checks, Claude Code) is less predictable and belongs in a disposable container with limits.

## Decision

The runner orchestrates only: it reads issues, starts and evaluates containers, sets labels, board fields and comments, and keeps previews and the incident intake. It never edits project code, runs project commands on the host or commits to a project branch. The one content write it makes is the status cell update in `features/INDEX.md` after a merge, through the GitHub API ([factory-prs-leave-index-alone.md](factory-prs-leave-index-alone.md)).

## Alternatives considered

- **Let the runner do small fixes itself (e.g. a rebase in review):** would run git and project hooks as root on the host; the factory starts a short update run in a container instead.

## Consequences

- New behaviour that changes a project repo is a new run mode or phase in a container, not runner code.
- The runner stays small enough to reason about as root; project-specific images (`.factory/Dockerfile`) are built with Docker, not run on the host.

## Check

- `git grep -nE '"-X", "(PUT|POST|PATCH)"' -- runner/ ':!runner/*.test.ts'` finds only the writes of `features/INDEX.md` in `syncIndex` and `indexPullRequest`.
- `git grep -nE '"git", .*"(commit|push)"' -- runner/ ':!runner/*.test.ts'` finds nothing.
