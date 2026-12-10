# Design: <PROJ-ID> <Feature Name>

**Spec:** [spec.md](spec.md)

**Architecture impact:** none / Building blocks: …; Data and state: …; records: new `docs/decisions/<ID>-<slug>.md`, replaces `docs/decisions/<file>`
<!-- Only if docs/architecture.md exists; otherwise delete the line above. -->

## A) Components
```
Page
+-- Section
|   +-- Element
```

## B) Data Model
Each entry has:
- …

Stored in: …

## C) Technical Decisions
- **Decision:** reason in plain words (needed by AC-…)

## D) Dependencies
- No new packages / `<package>`: purpose (needed by AC-…)

## E) Backend Needed?
No / Yes, because …

## F) Operations
- **New dependencies → health check:** none / `<component>` (critical yes/no)
- **New state → `state`:** none / …
- **New secrets (names only):** none / `…`
- **Feature flag:** none / `<flag-name>`, off in production at first
- **Changed limits:** none / `deploy/compose.yml`: … because …

## G) Cost drivers
- **AC-…:** why it shaped the design · listed in the spec / **not listed**, cheaper variant: …

## H) Consequences
At the load from the spec (or assumed: …):
- **Memory:** … (limit: …)
- **Response time:** …
- **Storage growth:** …
- **Running cost:** none / …

## I) Shared code
<!-- Only if docs/stack.md lists shared libraries; otherwise delete this section. -->
**<library> `<version>`** (read from: tag `<tag>` / installed package)
- **Reused:** `<what>` (needed by AC-…) / nothing
- **Candidate to move** (built here although the placement rule fits): none / `<what>`: why it was built here
- _Or instead:_ **Could not be read:** <what failed>; designed with only what the code already uses from it

## Decision Log
- **Decision:** … | **Simpler alternative:** … | **Why not enough:** … (YYYY-MM-DD)
<!-- A decision that binds later features ends with: → record docs/decisions/<ID>-<slug>.md (only if docs/architecture.md exists) -->

