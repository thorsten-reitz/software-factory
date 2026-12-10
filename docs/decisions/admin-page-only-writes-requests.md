# The admin page only writes requests, the runner acts

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `admin/main.ts` (header comment), `runner/control.ts` ("Steuerung durch die Admin-Seite")

## Context

The admin page is reachable from the internet (behind oauth2-proxy) and must keep working when the runner is down. If both the page and the runner changed labels, comments or containers, they could race and leave an issue in a state neither expects.

## Decision

The admin page never changes labels, comments, pull requests or containers. It writes requests into the data folder (`hold.json`, `stop/<container>.json`, `improve-requested`, `triage/requests/<repo>__<pr>.json` since #79, `actions/requests/<id>.json` for actions from the board since #48); the runner acts on them on its next tick and checks them again. A comment, label or issue that results from a board action is written by the runner with its own login. Rollout and restart run as separate `systemd-run` units, only when no agent run is active, under a hold signal. The page reads GitHub only, and its unit gets no `secrets.env`.

## Alternatives considered

- **The page kills a container itself:** the issue would stay `working` with no comment until the runner noticed; the runner already knows how to fail a run with a comment.

## Consequences

- A new admin action is a new request file plus runner code that handles it; the request format is part of the data-folder contract (architecture, section 4).
- Effects show up after up to one `pollSeconds`.

## Check

- `git grep -nE 'issue", "(edit|comment|close|create)|"pr", "(comment|merge|create)|label", "create|"(kill|rm)"' -- admin/main.ts admin/board.ts admin/page.ts` finds nothing.
- `git grep -n "writeFileSync(" -- admin/main.ts admin/board.ts` finds only `admin/secret`, `admin/action.json`, `hold.json`, `improve-requested`, `stop/<container>.json`, `triage/requests/<repo>__<pr>.json` (`triageRequestFile`) and `actions/requests/<id>.json` (`actionRequestFile`).
- `node --test admin/main.test.ts` passes, including "Aktionen: nur Einträge, die das Board zeigt", which also checks that no route for merging, approving, closing or editing exists.
