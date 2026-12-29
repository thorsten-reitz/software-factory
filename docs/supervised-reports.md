# Progress and questions on a supervised issue

[PROJ-60 / #247](https://github.com/thorsten-reitz/software-factory/issues/247) rehearses the host publication path with recorded phase outcomes. It uses a synthetic GitHub receiver on test and staging installations. The worker gets no publishing credentials. There is no live integration, rollout or change to the [request-only operator console](decisions/admin-page-only-writes-requests.md). The existing #99 handler continues to serve unrelated Legacy work.

## Host contract

1. Start an [owned pickup](supervised-pickup.md) and register its [isolated session](supervised-checkout.md). Resolve the confirmed handover, active role, task revision, issue identity, repository, current PR and head independently. The host supplies one expected stage and reviewed public projection per sequence. Pin the audience, a distinct recording identity for each phase, and the board project, field and item when applicable.
2. Call [`publishReport`](../runner/supervised-reports.ts) with that host, the lease and a structured v1 proposal carrying the supervised session ID. The [parser](../runner/supervised-report-event.ts) reuses #99 and requires an exact match to the host projection. Only approved plain lines, choices and dependency numbers enter the message. The host adds links, role markers and attempt and publication identifiers. It can link an approved Markdown or text file under `docs/` at the reviewed commit. Arbitrary URLs and worker attachments are refused.
3. The host prepares the exact [effects](../runner/report-effects.ts). A progress message produces one issue comment. A question adds a conditional status label replacement and, when configured, a board change. An acceptance report publishes its PR evidence first. CI and human review gates remain separate. The host verifies each destination independently, including the linked file's identity, revision, bytes and source restrictions. It requires current access across every linked project, exact FOSS disclosure evidence and an enforced [#243 decision](engineering-evidence.md) covering the precise effect. A recording can only authorise a rehearsal.
4. The service records intent in the private witnessed journal and repeats the checks at the receiver boundary. It confirms a write by observing a unique original reference and matching the key, author, full payload and destination. It archives the observation separately from permission to send. Each returned effect has an observed reference or an explicit held or uncertain state. The host keeps the original approved request and event for reconciliation. Shared evidence contains digests instead of message text.
5. Read `pickupView` for the existing work item. The optional `report` field gives the safe status and next actor to a reader with the required source, session and project access. An unanswered question goes to the owner. A held or uncertain publication goes to the operator. Progress and an answered question keep the current worker responsible. Only the phase owner can submit the corresponding final result with `completePickup`.

For an opted-in build or acceptance job, [compare the planned and observed impact](review-reports.md) through the private review field. Only the existing approved projection reaches GitHub.

## Answer a question

Resolve the original question reference and the single observed human reply through the host. Check the current workspace permission to answer across the shared repository and the runner's trusted identity list. The host independently reviews the response and returns the fingerprint of the exact request and reply through `reviewedAnswer`. Call `continueReport` with the original event. An edit, competing answer, changed source or missing permission prevents continuation. The host revalidates before each status change and resumes the same objective, attempt and session. Answer text stays at the source. This operation cannot approve a result or start another job.

## Verification

Use Node 24 and Git in an isolated checkout. No GitHub token, model or external service is needed.

```sh
node --test runner/supervised-reports.test.ts runner/supervised-report-event.test.ts runner/report-authority.test.ts runner/report-receiver.test.ts
node --test runner/report-publication.test.ts runner/report-cli.test.ts runner/report-text.test.ts runner/supervised-pickup.test.ts runner/engineering-evidence.test.ts
```

The [OFF road fixture](../runner/supervised-reports.test.ts) interrupts each accepted comment, label and board change before the reply is saved. Compare the original payload digests and receiver references before and after reattachment. Exercise the changed audience, withdrawn grant, hidden scenario, expired review, moved head, human override, conflicting receipt and missing journal suffix. [Linux CI](../.github/workflows/session-isolation.yml) also runs the shell and Docker checks. Browser interaction and loading states under #130 D1 and D2 do not apply to this runner service.

## Upgrade, recovery and rollback

**Upgrade.** Deploy the pickup, evidence and reporting modules together. The journal is created on first use. Existing jobs need no migration. Keep live registrations disabled. Verify that a separate Legacy job can still report and that a protected issue stays excluded from Legacy.

| Interruption | Recovery |
| --- | --- |
| Held before intent | Restore the exact required authority and retry the same event. A new audience, task revision or PR head needs a fresh assessment. |
| Uncertain after intent | Reattach through #244 and replay the same request against the original receiver. Observe only. An absent, changed or ambiguous result stays held even after a timeout. |
| Partial sequence | Confirm the entire observed prefix, then recheck the next effect. Preserve human changes and reconcile conflicts before proceeding. |
| Damaged or exhausted journal | Stop writers and preserve the protected snapshots, action history, independent witness and original receiver evidence together. Investigate before restoring a consistent set. Never delete a checkpoint to retry. |

The rehearsal keeps the simulated remote state in memory, independently of the runner's on-disk journal. Tests retain that receiver across runner restarts. Loss of the receiver cannot establish whether a write succeeded.

**Rollback.** Pause affected pickups, reconcile outstanding writes and remove the recording registration before reverting the runner. Retain issue exclusions, claims and evidence. Keep older runners away from protected work and verify an unrelated Legacy report before resuming.
