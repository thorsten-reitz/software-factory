# Shared libraries are reused, never rebuilt; the human decides placement across repos

**Status:** in force
**Date:** 2026-12-10
**Source:** #45 (commit `dcc2c7e`); `workflows/starter-kit/workflow.md` ("Geteilte Bibliotheken"), `local-skills/init/SKILL.md`, `local-skills/write-spec/SKILL.md`, `local-skills/to-factory/check-rules.md` (rule 6), `workflows/starter-kit/skills/architecture/SKILL.md` ("Shared Libraries"), `workflows/starter-kit/skills/build/SKILL.md`

## Context

Some projects build on a library they share with other projects (e.g. off-engine on off-core). An agent that only sees the project repo would rebuild what the library already provides, and code that belongs in the library would end up scattered across its consumers. Moving a part into another repo is a product decision the factory cannot make unattended: it needs a spec and a release there.

## Decision

- A project names its shared libraries in `docs/stack.md`, section "Shared libraries" ("Geteilte Bibliotheken"): repo, how it is consumed (with the pinned version), a placement rule and where its overview is. Without the section, nothing of this applies.
- `/write-spec` reads the libraries before the interview and lets the human decide, while they are in the conversation, whether a part that matches a placement rule gets its own spec in the library's repo.
- The factory reads what each library provides at exactly the version the project uses (tag via `gh api`, or the installed package) and never rebuilds it. What it builds here although it matches a placement rule is reported in `design.md` (section I) and the PR as a candidate to move; it never stops for that.
- A dependency on a library part counts as merged only when the version the project consumes contains it; until then the check asks.

## Alternatives considered

- **The factory moves code into the library itself:** would need a spec, a build and a release in another repo without the human.
- **Read the library's default branch:** the project uses a pinned version; unreleased code would be assumed to exist.

## Consequences

- Skills that design or build in a project must read the libraries the same way; a library that cannot be read is reported, not guessed.
- Library specs come first; the project's spec waits for a released version.

## Check

- `git grep -n "Never rebuild what a library provides" -- workflows/starter-kit/skills/architecture/SKILL.md` finds the rule.
- `git grep -l "Shared libraries" -- local-skills/ workflows/` lists `local-skills/init/SKILL.md`, `local-skills/to-factory/check-rules.md`, `local-skills/write-spec/SKILL.md`, `workflows/starter-kit/skills/architecture/SKILL.md` and `workflows/starter-kit/skills/build/SKILL.md`.
