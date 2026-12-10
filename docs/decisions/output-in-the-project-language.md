# Output in the project language, instructions in English

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `README.md` ("Sprache"), `runner/prompt.ts` (`languageRule`), `runner/language.ts` (`projectLanguage`), `runner/strings.ts`, `image/bin/factory-report`, `image/bin/factory-verify`, `image/bin/factory-screenshot`

## Context

Factory projects are written in different languages, while one set of playbooks and skills serves them all. Instructions in the project language would multiply every playbook; output in the language of the instructions would be unreadable for some owners.

## Decision

- Everything people read in a project (issue and PR comments, PR text, commit message text, documents, test scenarios) is written in the project language, `.factory/setup.json` → `language` (BCP 47, default `de`). German and English are fully supported; other languages get English fixed texts and agent output in that language.
- Instructions to agents (playbooks, skills, prompt) are in English. Code identifiers, code comments and commit prefixes are always English.
- The factory language (`config.json` → `language`) is separate and applies only to the admin page, the optional GitHub board and server hints.

## Alternatives considered

- **One language for everything:** simpler, but the owner's projects are in German and English.

## Consequences

- Every new fixed text exists for `de` and `en`: in `runner/strings.ts` (`TEXT`, `BOARD`) or in the `case` on `FACTORY_LANGUAGE` of a tool.
- Every new template comes as `template.de.md` and `template.en.md`.

## Check

- `node --experimental-strip-types -e 'import("./runner/strings.ts").then(m => console.log(Object.keys(m.TEXT.de).sort().join() === Object.keys(m.TEXT.en).sort().join()))'` prints `true`.
- `git grep -n 'FACTORY_LANGUAGE:-de' -- image/bin/` finds the language switch in `factory-report`, `factory-verify` and `factory-screenshot`.
