# Only trusted comments count

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `README.md` ("Sicherheit und Grenzen"), `runner/issues.ts` (`isTrusted`, `isFactoryComment`, `humanCommentsSinceFactory`), `runner/prompt.ts` (`buildPrompt`)

## Context

Factory repos can have commenters the owner does not control. A comment can restart a run, answer a question or request changes, and its text goes into the agent's prompt. Comment markers carry the issue's state; a forged marker could steer the runner.

## Decision

- A human comment starts a run or counts as an answer only if its author is the factory's own login (the server's `gh` user) or listed in `config.json` → `allowedUsers` (case-insensitive).
- Comments by others reach the agent only as "Comment hidden: … is not authorized".
- Markers `<!-- software-factory:… -->` and `<!-- software-factory-needs: … -->` count only in comments by the factory's login; incident issues count only if the runner created them.

## Alternatives considered

- **Everyone with access may answer:** simplest, but any commenter could steer an agent that holds the owner's tokens.

## Consequences

- New code that reads comments or issue bodies for decisions must go through these functions.
- Title and body of a labelled issue are not filtered by author; this is listed as a known risk (architecture, section 9).

## Check

- `git grep -nE "isTrusted|isFactoryComment" -- runner/ ':!runner/*.test.ts'` finds the two predicates and every place that reads comments for a decision (`lastFactoryMarker`, `reworksSinceApproval`, `humanCommentsSinceFactory`, `waitingFor`, `buildPrompt`, `launch`, `syncPreviews`, and in `runner/ci.ts` `ciReturnsSinceApproval` and `specPath`), and `startTriage` in `runner/triage.ts`, which accepts a triage request only from a trusted login (#79).
- `node --test runner/main.test.ts` passes, including the tests for hidden comments and for markers from other accounts ("Marker von fremden Accounts", "Gefälschte Marker").
