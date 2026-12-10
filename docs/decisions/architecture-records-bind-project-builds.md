# Architecture records in force bind project builds, only the human replaces one

**Status:** in force
**Date:** 2026-12-10
**Source:** #53 (commit `f053cc5`); `workflows/starter-kit/workflow.md` ("Architektur und Entscheidungen"), `local-skills/to-factory/check-rules.md` (rule 3), `playbooks/factory.md` (phase Build), `workflows/starter-kit/skills/architecture/SKILL.md` and `build/SKILL.md` ("Architecture Document and Decision Records")

## Context

Projects get a `docs/architecture.md` and decision records from `/init` or `/document-architecture`. If the factory read them only as hints, a build could quietly break a rule another feature relies on; if it never updated them, the document would go stale after the first feature PR. Five files must agree on how records are read, written and replaced.

## Decision

In a project repo with `docs/architecture.md`:
- The check, the design and the build read the document and every record whose status is "in force" ("in Kraft"). A record in force binds.
- A spec that cannot be built without going against a record leads to one question on the issue with two options: keep the record and change the approach, or replace it. Only the human chooses "replace"; the build then writes a new record and sets the old one to "replaced by <file>". Records are never deleted.
- The build updates the document and writes the records its Decision Log marks in the same pull request as the code, in the format of `/document-architecture`, and leaves the "As of" line alone. Bug fixes leave the document alone unless they change the structure.
- Without `docs/architecture.md`, the factory creates neither the document nor `docs/decisions/`.

## Alternatives considered

- **Records as hints only:** the document would describe rules the code no longer follows.
- **Only `/document-architecture` updates the document:** it would be stale between check runs, while every agent reads it on every run.

## Consequences

- A change to the record format or the status words must change `/document-architecture`, the check rules, the architecture skill and the build skill together.
- A project feature that conflicts with a record costs one extra round trip on the issue.
- Feature PRs carry document changes; parallel PRs may conflict in `docs/architecture.md` and are rebased like any other conflict.

## Check

- `git grep -c 'in force' -- local-skills/to-factory/check-rules.md playbooks/factory.md workflows/starter-kit/skills/architecture/SKILL.md workflows/starter-kit/skills/build/SKILL.md` counts at least one line in each of the four files.
- `git grep -c 'replaced by' -- local-skills/document-architecture/SKILL.md local-skills/to-factory/check-rules.md workflows/starter-kit/skills/architecture/SKILL.md workflows/starter-kit/skills/build/SKILL.md` counts at least one line in each file: all use the same status words.
