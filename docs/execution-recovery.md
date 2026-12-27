# Stopping and recovering protected work

Open **My Work**, select the issue and open its security panel. **Protected work** lists only attempts linked to this item and project. Each entry has a status time, a correlation reference, the last confirmed effect and the next step. Related attempts share the first part of the reference. Give the operator the full reference. Keep the private queue, source material, session identifiers and credentials on the host.

| What you see | What to do |
| --- | --- |
| Queued | Wait for the runner to check the next step and any cooldown. |
| Blocked | Follow the reason. Use [review](action-reviews.md) for a pending approval. A stale decision requires fresh evaluation. |
| In flight | Wait for the destination. A stop may interrupt the call, but the destination may already have accepted it. |
| Outcome unknown | Ask an operator to check the destination. Do not repeat the action. |
| Stopped | Review the last confirmed effect. A stop prevents more calls in this session and its descendants. |
| Confirmed | All steps have receipts. An observation confirms a read or call. Only a confirmed change counts as a write. |

The registered work owner can choose **Stop work** and **Confirm stop**. Escape cancels the confirmation. The server checks the current item, project, workspace membership, operator trust for the acting account, owner and displayed state again. A stale panel must be refreshed. After a lost response the panel reads the current state once. An outstanding effect remains visible until resolved, even if the stop succeeded. Project membership alone grants no operator recovery controls. The operator console remains request-only.

## Host contract

[Execution runner](../runner/execution-runner.ts) consumes the [action and source checks](security-actions.md), [session limits](agent-limits.md), [job mandates](agent-mandates.md), [review desk](action-reviews.md) and local policy adoption history. The protected receiver is the **test recording adapter only**. It cannot run a model, execute a shell, obtain a live token, publish a PR or deploy. Existing eligible Off and FOSS work remains explicitly legacy. Mandatory policy, enrolled executions and restricted continuations stay out of the unmediated Claude Code runtime.

1. Register the session on the trusted host. Construct `executionRunner(host)` with a current configuration loader, clock, private queue catalogue, action lookup, resource grants, policy inputs and lineage resolver. Keep it alive for scheduler rechecks. Rebuild the catalogue after restart from the trusted host registry. Never accept a plan, parent, initiator, target, checkpoint verdict, proof or fresh session declaration from the agent or browser.
2. Use `queue(key)` once per attempt. The private key identifies a host record. Keep the item, initiator or independent job, correlation and ordered step names stable for this work. Each new attempt and unfinished request needs a distinct identity. An independent job retains the exact approved mandate and installation. A replacement mandate can start its own work. A child has a registered parent and narrower or equal limits. A continuation uses the same session, runtime, model, role, task, head and verified checkpoint. A fresh retry has a new root session and new authority. Prior session approvals and temporary limits do not carry over. Source restrictions still apply. A held or unverifiable registration cannot proceed.
3. Use `recheck()` after policy changes and on the scheduler cycle. The scheduler checks active adapters after adoption. Adoption references prioritise affected entries. Every registered entry is checked even with an empty feed. This operation never dispatches work. Unavailable permissions, changed inputs, expired decisions or a revoked mandate hold the affected attempt. Restoring an old setting cannot restart a held attempt.
4. Use `status(key)`, `reviews(key)` when needed and `dispatch(key)` for the next step. Each dispatch reconstructs scope, bytes, grants, evidence, current policy, target and limits before claiming and again immediately before sending. The logical effect is bound to item, work correlation and stable step name. An exclusive durable claim precedes the ordinary request and exact review claims. The journal links the request to the run, attempt, step and decision. Confirmed steps are skipped on recovery.
5. Use `revoke(key)` to hold an attempt and its descendants. The receiver gets a cancellation signal where supported. A separate process reads durable stops and may conservatively show an active call as unknown. Legacy issuance, renewal, publication and recovery also recheck their own reservations and grants. Keep the [session recovery rules](sessions.md), restore holds and human production gates in force.

## Operator investigation

Use the host registry and the full reference to locate the attempt. Check the protected action journal, review claim and effect history together. A crash before dispatch, timeout, missing receipt or failed result write can all leave an exclusive claim without a known outcome.

- Call `investigate(key)` on the host. It can only read the destination through the configured observer. A matching final receipt must identify the effect, attempt, request binding, time, result and evidence fingerprint. It can confirm an observation or a change. The original audit records stay intact while the activity view uses the reconciled receipt.
- If the destination proves the effect absent **and** prevents late delivery of the prior attempt, record its final absence proof through the observer. Only then can the host register a fresh attempt, rebuild authorisation and request any new exact approval. A proven local stop before send also permits fresh evaluation.
- A timeout, a missing search result, a bare 404 and an operator assertion are insufficient. If the destination cannot prove the outcome, keep the work held. Never delete claims, clear a stop or infer that an earlier write was reversed. Preserve evidence and investigate with the destination owner. Reconcile each step of a partial handover separately.

## Upgrade and rollback

Follow the [upgrade checklist](server-setup.md#upgrading-to-supervised-calls). Drain jobs and outstanding reports before upgrading runner, admin and adapter together. No new credential or configuration switch is required. Use a single trusted local filesystem with exclusive creation, atomic directory rename and directory sync. Preserve the service account's private `execution-runs` and `execution-effects` directories, host registry, workspace grants, policy history, session lineage, `agent-limits`, `action-events` and `action-reviews` as a consistent set. Keep them out of session exports.

After a restore, keep work held until the latest registration, stops, claims, credentials and destination receipts agree. Missing or mixed records need investigation. For rollback, drain again, disable affected starts, schedules, retries and publication, and retain the latest private state. Older versions cannot enforce the new stops or claims. Re-enable affected work only on a compatible runner after reconciliation.

## Verification with synthetic OFF data

Run from the repository root with Node 24. The [session isolation workflow](../.github/workflows/session-isolation.yml) also checks the legacy runtime, Docker boundaries, browser and Bun.

```sh
node --test runner/execution*.test.ts runner/agent-calls.test.ts runner/action-reviews.test.ts
node --test runner/main.test.ts runner/run-tokens.test.ts runner/report-publication.test.ts admin/main.test.ts
node --test runner/workspace-security-browser.test.ts
node scripts/workspace-execution-demo.ts 0 lost-response
```

Open the printed loopback URL, select OFF issue 42 and check the last observed model call. Cancel once and then confirm a stop. The demo discards the first successful stop reply. Verify that the refreshed panel shows the stopped state, unchanged reference and earlier observation. Stop the server with Ctrl+C. Repeat without `lost-response` for the normal path.

| Check | Reproducible evidence |
| --- | --- |
| D1–D2 | Chrome on Linux exercises English and German, light and navy, keyboard and pointer at 200% text size. Check focus, Escape, selection, the lost reply, duplicate submission and recovery. The panel has no editable draft or animation. No row is shown for an empty item. |
| D3–D4 | Scope API and runner tests cover cross-project and direct requests, changed grants, revoked jobs, cooldown, stale checkpoints, a child interrupted mid-call, consent reuse and expiry. Inspect protected references for payload leakage. Ledger workers race on a handover and exercise crashes, missing results, late evidence and a fenced retry. |
| D5–D6 | Run the full workflow against the proposed change and verify the upgrade and rollback procedure above on an isolated installation before rollout. No live provider, publication or deployment is part of this test. [Issue #182](https://github.com/thorsten-reitz/software-factory/issues/182) tracks the change and linked verification. |
