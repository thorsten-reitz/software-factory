# Factory branches are rebased, never merged

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; fixed limit in `playbooks/improve.md`; `playbooks/factory.md` ("Updating the branch"), `runner/build-check.ts` (`checkBuild`, `mergeCommitsOnBranch`), `README.md`

## Context

Many project repos allow only rebase merges; a merge commit on a factory branch makes the PR unmergeable there. The branch also has to stay verifiable: `factory-verify` proves a result for exactly one pushed commit.

## Decision

A factory branch `factory/<n>` is brought up to date only by rebasing onto the default branch and pushing with `--force-with-lease`, or, for a PR in review without conflicts, by GitHub's rebase at the runner's request (`updateMethod: REBASE`, #60); never `git merge`, `git pull` without `--rebase`, or GitHub's merge update. The runner rejects a build whose branch has merge commits by the factory. Merge commits or other commits by others after the verification do not fail the build: the runner starts a `reverify` run that rebases them away and verifies again. Humans are asked not to merge the default branch into factory branches.

## Alternatives considered

- **Merge the default branch into the branch:** simpler for conflicts, but leaves merge commits that rebase-only repos refuse.

## Consequences

- Update runs (`update`, `reverify`) and every skill that updates a branch use the rebase recipe of the playbook.
- The factory keeps PRs in review current itself (once per default-branch SHA: GitHub rebases a PR that is only behind, an agent run resolves a conflict), so humans have no reason to merge.

## Check

- `git grep -n "mergeCommitsOnBranch(" -- runner/build-check.ts` finds the check in `checkBuild`.
- `git grep -nE "git (merge|pull)\b" -- playbooks/ workflows/ image/` finds only the prohibition in `playbooks/factory.md` ("Never use `git merge`").
