# The admin page only writes requests, the runner acts

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `admin/main.ts` (header comment), `runner/control.ts` ("Steuerung durch die Admin-Seite")

## Context

The admin page is reachable from the internet (behind oauth2-proxy) and must keep working when the runner is down. If both the page and the runner changed labels, comments or containers, they could race and leave an issue in a state neither expects.

## Decision

The admin page never changes labels, comments, pull requests or containers. It writes requests into the data folder (`hold.json`, `stop/<container>.json`, `improve-requested`, `triage/requests/<repo>__<pr>.json` since #79, `actions/requests/<id>.json` for actions from the board since #48); the runner acts on them on its next tick and checks them again. A comment, label or issue that results from a board action is written by the runner with its own login. Rollout and restart run as separate `systemd-run` units, only when no agent run is active, under a hold signal. Since #49 attaching, repairing, pausing, resuming and detaching a repo also run as separate units: fixed scripts (`scripts/add-repo.sh`, `scripts/repo-control.sh`) that change `config.json` through `scripts/lib/config.sh`, with the repo name as a checked argument (`REPO_NAME` and offered by the page), never as shell text. `add-repo.sh` creates labels (definitions, not labels on issues) and GitHub environments in the repo; it changes no issue, comment or pull request. Detaching never stops a container itself: it is refused while a run of the repo is active, and the runner stops the repo's previews. The page reads GitHub only, and its unit gets no `secrets.env`.

## Alternatives considered

- **The page kills a container itself:** the issue would stay `working` with no comment until the runner noticed; the runner already knows how to fail a run with a comment.

## Consequences

- A new admin action is a new request file plus runner code that handles it; the request format is part of the data-folder contract (architecture, section 4).
- Effects show up after up to one `pollSeconds`.
- A new action that changes the server's configuration is a fixed script started as a unit, like rollout and the repo actions; its arguments come from a list the page offered, never from free text.

## Check

- `git grep -nE 'issue", "(edit|comment|close|create)|"pr", "(comment|merge|create)|label", "create|"(kill|rm)"' -- admin/main.ts admin/board.ts admin/page.ts` finds nothing.
- `git grep -n "writeFileSync(" -- admin/main.ts admin/board.ts` finds only `admin/secret`, `admin/action.json`, `hold.json`, `improve-requested`, `stop/<container>.json`, `triage/requests/<repo>__<pr>.json` (`triageRequestFile`) and `actions/requests/<id>.json` (`actionRequestFile`).
- `node --test admin/main.test.ts` passes, including "Aktionen: nur Einträge, die das Board zeigt", which also checks that no route for merging, approving, closing or editing exists, and "Anbinden: nur angebotene Repos …" and "Befehle der Repo-Aktionen …", which check that the repo name reaches `systemd-run` only as its own argument.
- `git grep -n '"systemd-run"' -- admin/` finds only `startAction` and `requestRepoAction` in `admin/main.ts`.
