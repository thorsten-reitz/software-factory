# Design: <PROJ-ID> <Feature Name>

**Spec:** [spec.md](spec.md)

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

## Decision Log
- **Decision:** … | **Simpler alternative:** … | **Why not enough:** … (YYYY-MM-DD)
