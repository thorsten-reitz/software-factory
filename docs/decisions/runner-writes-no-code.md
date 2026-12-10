# The runner writes no code

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `README.md` (Runner), `runner/main.ts` (header comment); amended for #60 by the owner on 2026-12-10 (rebase of a PR in review by GitHub), `runner/ci.ts` (`requestRebase`); amended for #68 by the owner on 2026-12-10 (bump of the factory-pipelines version), `runner/pipelines.ts`

## Context

The runner runs as root, permanently, with the GitHub login and the Claude token. Everything that interprets project content (clone, install, checks, Claude Code) is less predictable and belongs in a disposable container with limits.

## Decision

The runner orchestrates only: it reads issues, starts and evaluates containers, sets labels, board fields and comments, and keeps previews and the incident intake. It never edits project code, runs project commands on the host or commits to a project branch. The one content write it makes is the status cell update in `features/INDEX.md` after a merge, through the GitHub API ([factory-prs-leave-index-alone.md](factory-prs-leave-index-alone.md)).

One exception (#60): for a factory PR in review that is only behind its base, has no conflict and whose repository has required checks, the runner may ask GitHub to rebase the branch (GraphQL `updatePullRequestBranch` with `updateMethod: REBASE` fixed in the request, never MERGE, with `expectedHeadOid`). GitHub creates the commits; the runner runs no git and no project code. The rebased commit must pass the same rules as a build (spec untouched, no merge commits, no secret-scan exceptions), and the repository's green required checks stand in for `factory-verify` on it. Everything else, including any conflict, stays an agent run in a container.

Second exception (#68): for a new release of `pipelinesRepo` the runner may write the bump of the pipelines version itself, through the GitHub API, without clone, container or agent. Only a mechanical replacement: the tag `vX.Y.Z` in `uses:` references to that repo's workflows and actions in `.github/workflows/`, the version in its schema URLs in `.factory/*.json`, and in `factoryRepo` the one line `conventions/pipelines-version`; nothing else in any file, never to an older version, never a SHA, branch or major-tag pin. Only on a branch `factory/pipelines-<version>`, as one commit created through the Git database API, and only through a pull request that the human merges; the factory never merges it and runs neither the CI gate nor an agent on it. The runner runs no git and no project code. Applying the release's upgrade steps stays the human's (or an issue's) work.

## Alternatives considered

- **Let the runner do small fixes itself (e.g. a rebase in review) with git on the host:** would run git and project hooks as root on the host; the factory starts a short update run in a container instead. Asking GitHub to rebase (above) runs nothing on the host and was accepted for the clean case only.
- **An agent run per pipelines bump:** a container and a Claude run for a text replacement a pure function does exactly; costs a slot and tokens per repo and release, and an agent could change more than the version. Rejected by the owner for #68.
- **Use the REST endpoint `PUT …/pulls/{n}/update-branch`:** it updates by merging the base into the branch, which [factory-branches-are-rebased.md](factory-branches-are-rebased.md) forbids.

## Consequences

- New behaviour that changes a project repo is a new run mode or phase in a container, not runner code. The GitHub rebase in review and the pipelines bump are the only exceptions; widening either needs a new decision.
- The bump changes files under `.github/workflows/`, so the server's `gh` login needs the scope `workflow` (it has it, `docs/hostinger-vps-setup.md` step 5).
- The runner stays small enough to reason about as root; project-specific images (`.factory/Dockerfile`) are built with Docker, not run on the host.

## Check

- `git grep -nE '"-X", "(PUT|POST|PATCH)"' -- runner/ ':!runner/*.test.ts'` finds only the writes of `features/INDEX.md` in `syncIndex` and `indexPullRequest`, and those of the pipelines bump in `runner/pipelines.ts` (`ghHub.commit`, `ghHub.setBranch`).
- `planBump` and `bumpText` in `runner/pipelines.ts` are pure functions; the tests "Bump: alle Workflow-Aufrufe und Schema-URLs, sonst nichts …" and "Bump: kein Aufruf, keine Änderung; nie eine ältere Version …" guard what the replacement may touch.
- `git grep -nE 'updatePullRequestBranch|update-branch' -- runner/ admin/ ':!runner/*.test.ts'` finds only `runner/ci.ts` (`REBASE_MUTATION` with `updateMethod: REBASE` and no `MERGE`, and the call in `requestRebase`); the test "Rebase durch GitHub: die Methode steht fest auf REBASE" guards the constant.
- `git grep -nE '"git", .*"(commit|push)"' -- runner/ ':!runner/*.test.ts'` finds nothing.
