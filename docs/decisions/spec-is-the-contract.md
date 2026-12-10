# The spec is the contract, the factory never changes it

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; fixed limit in `playbooks/improve.md`; `playbooks/factory.md` (rule 4), `image/hooks/protected-paths`, `image/hooks/factory-hook`, `runner/build-check.ts` (`checkBuild`)

## Context

Every run builds and tests against `features/<folder>/spec.md`. If an agent could adjust the spec to what it built, acceptance against the spec would prove nothing, and the human would lose the one document they approved.

## Decision

Only the human changes a `spec.md`. Agents never change it, not even an obvious typo; a spec that is wrong, unclear or contradicts what an agent finds leads to a question on the issue. The git hooks in the job refuse a commit or push that touches a spec, and the runner rejects a build whose pull request changes one.

## Alternatives considered

- **Let the build agent fix small mistakes in the spec:** the line between a typo and a changed requirement is a judgement the human must make; the acceptance would then test against a spec the human never approved.

## Consequences

- A new phase, skill or tool must treat `spec.md` as read-only and route doubts through `factory-report question`.
- The pattern lives in `image/hooks/protected-paths` (kind `spec`); a change of the spec location must change that file, which the hooks and the runner both read.
- Spec changes need a round trip through the human, which costs time on small mistakes.

## Check

- `grep -n '^spec ' image/hooks/protected-paths` finds `spec     ^features/[^/]+/spec\.md$`.
- `git grep -n "specChanged" -- runner/build-check.ts` finds the rejection in `checkBuild`.
- `git grep -n "The spec is the contract" -- playbooks/factory.md` finds rule 4.
