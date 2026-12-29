# Read model usage and direct costs

[PROJ-82](https://github.com/thorsten-reitz/software-factory/issues/305) adds **My usage** (German **Meine Nutzung**) to the workspace. Select a UTC calendar month and a scope. Use **Refresh** to read the latest evidence. Dates refer to dispatch, even if a later statement supplies the amount. The current month runs through the time of the read.

## Who can see what

| Scope | What appears | Required access |
| --- | --- | --- |
| My requests | Your own sessions, issue, deployment revision, paying account type, operation, attempt, timestamp, outcome and per-request units and charges | Contributor or owner with current access across the linked projects |
| Project | Monthly totals for that accountable project, including scheduled work | Current owner of that project |
| Offering | Monthly totals attributed to that offering | Current owner of every project linked to it |

The [workspace map](workspace-map.md) grants roles by project. Operator status, a primary offering and membership of one project cannot grant offering-wide access. Shared repositories require contributor or owner access across their full scope. A partial report can reflect an inaccessible repository. Removing a project and reusing its ID gives no access to its old requests.

The [Admin endpoint](../admin/workspace-usage-api.ts) accepts only GET on `/workspace/usage`. No parameters selects the caller's current month. Explicit selections use `scope=mine&month=2026-01` or `scope=project&id=off-engine&month=2026-01` (also `scope=offering`). The [assistant](../runner/usage-report.ts) independently resolves the authenticated principal and the active map on the read-only socket. Both services recheck the revision. A new selection, denied read or session change clears old results. Only the selection is retained in browser history. There is no member filter, arbitrary date interval, export or owner drill-down. Small teams may still recognise activity from their knowledge of the project.

## Reconcile a statement

- Expand a session to find the stable request and attempt references. A model turn counts once, including a turn that proposes a tool call. A local read, an unused reservation and a request stopped before dispatch contribute nothing. A new dispatched retry has a new request reference.
- **Measured** input excludes cache reads and writes, which appear separately when reported. Output and other measured units have their own counts. Existing operator statistics and technical caps retain inclusive input. A missing counter is unknown. **Pending** indicates unresolved evidence. **Unavailable** means no measurement was supplied for a settled outcome.
- Charges and credits come from reviewed provider evidence. Amounts stay in their original currency. Only confirmed amounts and credits enter the balance. An estimate carries a shared tariff revision and is superseded by provider evidence. A reported zero is distinct from an absent price. Neither the [usage reservation](../runner/foss-usage.ts) nor token counts establish a price. Subscriptions, local hardware and Legacy CLI estimates stay outside direct spend.
- Use project totals and offering totals separately. Each request has one accountable project. A single linked offering receives the attribution automatically for installed sessions. Multiple links stay visible for navigation. A display default does not decide payment. Ambiguous costs remain in the project and outside every offering until one original link is established by evidence. Never add the project and offering views together.
- A lost reply can be settled for reporting without retrieving the response, retrying the request or changing its [execution state](workbench-investigation.md). An execution investigation alone does not prove units or price.

## Operator procedure

The [evidence reader](../runner/usage-evidence.ts) joins witnessed installed session heads with their execution claims, including old or withdrawn registrations. It uses the workspace revision at dispatch. Direct Workbench calls from the Messages and IONOS adapters supply units when available. Old registrations without an explicit #300 payer type show **Unknown**. The service makes no billing API calls. Until an operator supplies an independently checked amount it stays missing or pending.

Use the [host command](../scripts/factory-usage.ts) with a private, normalised JSON statement. Check the source and request references against the provider statement and protected action history first. Keep the original statement and review in the approved finance location. This import trusts that review and does not authenticate a vendor invoice. Use shared, non-identifying tariff revision codes. Omit raw provider IDs, account identifiers, credentials, prompts, answers and source material. A statement is at most 1 MiB. Store it outside the checkout with mode 0600.

For an existing dispatch, use an adjustment. Replace the synthetic digest with the request reference. Amounts are nonnegative integer millionths, so 1234 represents EUR 0.001234. Use `kind` set to `credit` for a provider credit, or `estimate` with a `tariff` revision for a separately calculated estimate.

```json
{
  "version": 1,
  "observations": [],
  "adjustments": [
    {
      "request": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "charge": { "kind": "confirmed", "currency": "EUR", "micros": 1234 }
    }
  ]
}
```

Adjustments may supply missing units, resolve a pending outcome to `received` or `failed`, or assign a previously unallocated `offering` from the original links. Use full [version 1 observations](../runner/usage-accounting.ts) for other runtime receipts, including a reviewed scheduled mandate. The [synthetic statement](../runner/usage-accounting.test.ts) exercises both user and mandate records. Provide the actual workspace activation UUID, project, repository and all offering links from that activation. Only normalised measurements are supported. Imports cannot authorise execution, change a payer, move an existing allocation or overwrite a confirmed amount. Keep uncorrelated deployment qualification samples separate from project usage.

Run as the service account against the intended private data directory and mounted witness. Use a quiet window with writers stopped for recording. Preview first. For an interrupted import, verify the witness and preview the **same** statement again. An identical replay reports that it is already recorded. Investigate conflicting evidence instead of editing a checkpoint.

```sh
node scripts/factory-usage.ts /private/reviewed-usage.json
node scripts/factory-usage.ts /private/reviewed-usage.json --record
```

## Rollout and rollback

1. Verify the existing [installation and recovery point](workbench-installed.md#back-up-and-verify). Preserve the whole data directory, especially `workspace-map`, `workbench-sessions`, `execution-effects` and `agent-limits`, together with the independent action witness. Statements are separate witnessed checkpoints under `workbench-sessions`.
2. Upgrade Admin and the assistant together. No map migration, provider registration, new API key or change to the FOSS pilot is required. Keep disabled assistance disabled. The report needs the assistant reader. A stopped reader, damaged witness or missing checkpoint yields an unavailable report. An empty verified period is different.
3. Verify the offline checks below. On an approved installation compare one session with its receipt, check another account cannot see it and compare owner totals by currency before importing further evidence.
4. For rollback, stop imports, quiesce submissions and revert both services together. Preserve statements, sessions and witnesses. Check the previous reader can honour the active controls before resuming work. Reverting code does not undo provider charges. Never remove individual records or reset the witness.

## Offline verification

Run under Node 24. Chrome on Linux covers the browser walkthrough.

```sh
node --test runner/usage-*.test.ts runner/workspace-usage-browser.test.ts admin/workspace-usage-view-tests.ts
node --test runner/anthropic-stream.test.ts runner/ionos-model.test.ts runner/inference-funding.test.ts runner/ionos-deployments.test.ts runner/foss-usage.test.ts runner/workbench-session-store.test.ts
```

| [#130](https://github.com/thorsten-reitz/software-factory/issues/130) | Evidence |
| --- | --- |
| D1, D2 | [Browser](../runner/workspace-usage-browser.test.ts) and [view tests](../admin/workspace-usage-view-tests.ts) cover keyboard, pointer, both languages and themes, 200% text, reduced motion, empty, failed, denied, stale and recovered views. There is no editable workspace draft or payment action. |
| D3, D4 | [Service and CLI tests](../runner/usage-report.test.ts) cover AC-1, AC-3 and AC-4, both permission checks, role loss, cross-project denial, replay, missing evidence and reconciliation after restart. |
| D5, D6 | [Accounting tests](../runner/usage-accounting.test.ts) cover AC-2, AC-4 and AC-5 with two currencies, two people, a scheduled job, a retry, credits and fixed-cost exclusions. [Installed receipts](../runner/workbench-registration.test.ts) preserve token enforcement and operator statistics. No live qualification, deployment, chargeback or new budget control is involved. |
