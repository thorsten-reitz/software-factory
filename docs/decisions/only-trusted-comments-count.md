# Only trusted comments count

The [GitHub App comment trust decision](github-app-comment-trust.md) supersedes this record for migrated repositories. The legacy behavior still applies to owners using the server's `gh` login.

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `README.md` ("Sicherheit und Grenzen"), `runner/issues.ts` (`isTrusted`, `isFactoryComment`, `humanCommentsSinceFactory`, since #48 `boardComment`, `speakerOf`), `runner/prompt.ts` (`buildPrompt`)

## Context

Factory repos can have commenters the owner does not control. A comment can restart a run, answer a question or request changes, and its text goes into the agent's prompt. Comment markers carry the issue's state; a forged marker could steer the runner.

## Decision

- A human comment starts a run or counts as an answer only if its author is the factory's own login (the server's `gh` user) or listed in `config.json` → `allowedUsers` (case-insensitive).
- Comments by others reach the agent only as "Comment hidden: … is not authorized".
- Markers `<!-- software-factory:… -->` and `<!-- software-factory-needs: … -->` count only in comments by the factory's login; incident issues count only if the runner created them.
- Since #48 the runner posts comments for actions a human took on the admin board. Such a comment starts with `<!-- software-factory-board: <login> <request id> -->` and ends with a line naming that login. It speaks for the named login: it counts as an answer exactly when the factory's login wrote it (marker at the very start) and the named login is trusted, and it is hidden from the agent like any untrusted comment otherwise. The marker is not a status marker. In a comment by any other account it means nothing; the comment counts as that account's own. Text from the board never carries HTML comments, so it cannot add a marker of either kind.

## Alternatives considered

- **Everyone with access may answer:** simplest, but any commenter could steer an agent that holds the owner's tokens.

## Consequences

- New code that reads comments or issue bodies for decisions must go through these functions.
- Title and body of a labelled issue are not filtered by author; this is listed as a known risk (architecture, section 9).

## Check

- `git grep -nE "isTrusted|isFactoryComment|speakerOf|boardComment" -- runner/ ':!runner/*.test.ts'` finds the predicates and every place that reads comments for a decision (`lastFactoryMarker`, `lastFactoryComment`, `reworksSinceApproval`, `humanCommentsSinceFactory`, `waitingFor`, `buildPrompt`, `launch`, `syncPreviews`, and in `runner/ci.ts` `ciReturnsSinceApproval` and `specPath`), `startTriage` in `runner/triage.ts`, which accepts a triage request only from a trusted login (#79), and `execute` and `commentAction` in `runner/actions.ts`, which accept a board action only from a trusted login and post each comment only once (#48).
- `git grep -n "BOARD_MARKER_RE" -- runner/issues.ts` finds the marker anchored at the start of the comment and read only from the factory's login.
- `node --test runner/main.test.ts` passes, including the tests for hidden comments and for markers from other accounts ("Marker von fremden Accounts", "Gefälschte Marker", "Board-Kommentar zählt nur vom Login der Factory").
