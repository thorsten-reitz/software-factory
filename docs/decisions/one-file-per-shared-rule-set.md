# One file per rule set that two places enforce

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `image/hooks/protected-paths` (header), `runner/build-check.ts` (`parseProtectedRules`), `image/Dockerfile`, `local-skills/to-factory/check-rules.md` (header)

## Context

Two rule sets are enforced in two places each: the protected paths (git hooks in the job and the runner's build check) and the check rules (the server's check phase and the local pre-check in `/to-factory`). Copies drift: a hook that allows what the runner rejects costs a full build, a pre-check that differs from the server lets a spec through locally that the factory then asks about.

## Decision

Each rule set lives in exactly one file, read by both places:
- `image/hooks/protected-paths`: read by `image/hooks/factory-hook` in the job and by the runner at start (`PROTECTED_RULES_FILE`). Patterns use only syntax that means the same in POSIX ERE and JavaScript.
- `local-skills/to-factory/check-rules.md`: appended to the job's playbook by `image/Dockerfile` and read by `/to-factory` from its skill folder.

## Alternatives considered

- **Each place keeps its own copy:** easier to read in place, but copies drift.

## Consequences

- A new protected path or check rule is added to the shared file only, never to the hook, the runner, the playbook or the skill.
- These two files are deliberate cross-block dependencies (architecture, section 2).
- After a change, both the job image and the runner need `factory-rollout`.

## Check

- `git grep -n 'gitleaksignore' -- runner/ ':!runner/*.test.ts' image/hooks/factory-hook image/bin/` finds nothing: the patterns live only in `protected-paths`.
- `git ls-files '*check-rules*'` lists exactly `local-skills/to-factory/check-rules.md`; `grep -n check-rules image/Dockerfile` finds the copy into the playbook.
