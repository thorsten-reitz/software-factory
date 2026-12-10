# Incidents are handed to the factory only by the human

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `runner/incidents.ts` (incident intake comment and `syncIncidents`), `scripts/add-repo.sh`, `README.md` ("Betrieb der Projekte")

## Context

Alerts from healthchecks.io and Grafana become issues with the label `incident`. An alert may be a symptom of an outage, a false alarm or something outside the code; an agent fixing it automatically could make a production problem worse or burn usage on noise.

## Decision

The incident intake opens, comments and closes issues labelled `incident` only. It never sets the label `factory` or a `factory:*` status; whether the factory works on an incident is the human's decision, made by setting `factory` on GitHub or, since #48, with "hand to factory" on the admin board (a trusted login asks, the runner sets the label on that request only). While the factory works on one, the intake comments a recovery once and leaves the issue open. The intake only reads from the monitoring services (no webhook, no GitHub token at a third party). The same holds for `deploy-failed` issues from factory-pipelines.

## Alternatives considered

- **Hand every alert to the factory:** fast for simple failures, but unattended changes in response to production alerts are the riskiest kind of change.

## Consequences

- Any new source of issues (other monitors, pipelines) follows the same rule: its own label, never `factory`.
- `syncIncidents` must keep leaving issues handed to the factory open.

## Check

- `git grep -n "add-label" -- runner/ ':!runner/*.test.ts'` finds only `setStage` and `handToFactory` in `runner/actions.ts` (a board request of a trusted login, #48).
- `git grep -n '"--label", INCIDENT_LABEL' -- runner/incidents.ts` finds the issue creation and the list of open incidents, both with `incident` only.
