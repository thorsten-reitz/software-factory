# Operate supervised engineering for one repository

Supervision starts **disabled**. Use this procedure on an isolated test or staging host with recording receivers. The release contains no live registration. The [operator console](decisions/admin-page-only-writes-requests.md) continues to write requests only. The host resolves the authenticated operator, installation and current private registry. A project owner cannot activate a runtime through a workspace link.

## Review the change

1. Finish repository adoption (#136) and verify the GitHub repository ID and all linked project generations, including shared projects. Supply the [host registry](../runner/supervised-activation.ts) with current capability revisions, target-specific credential version, grant revision and expiry. Obtain the reviewed and observed [component inventories](supervised-compatibility.md) independently. The registry must omit any unavailable capability. Keep credentials in their existing secret store.
2. Call [previewSupervision](../runner/supervised-operations.ts) with the trusted host, exact repository name and proposed mode. Check the operator allowlist, deployment, target, project list, effective policy revisions, registration digest, credential expiry, image IDs, Legacy eligibility and assistance status. Compare the existing and protected work counts with the current session and worker inventory. Investigate missing information or an unexpected change. A blocked preview supplies no confirmation.
3. After operator review pass only the returned confirmation to `confirmSupervision`. It recomputes the plan and commits the reviewed change in the same witnessed queue as pickup. On a lost response inspect the current mode and journal before doing anything else. A concurrent claim, changed input or superseded confirmation requires a new preview. Retain the review digest, actor, time and queue version privately.
4. Supply the same registry to [handover](supervised-handover.md) and [pickup](supervised-pickup.md). Check an authorised user and a denied user. Verify a protected item stays held with the worker removed and an eligible Legacy item in another repository still starts once. Confirm a mandatory-policy job cannot run via Legacy. Test assistance independently.

| Requested mode | New work | Existing work |
| --- | --- | --- |
| Enabled | Only confirmed handovers on the reviewed target may enter supervision. | Preserve existing session IDs, limits, roles, reviews, receipts and issue reservations. Recheck each claim and operation. |
| Draining | Close intake and new starts. Revoke unstarted leases. Block new report, commit, push and PR effects. | Preserve queued attempts. Allow an existing worker to finish a confirmed result or reconcile its own effects. An expired lease needs the original session and a fresh ownership check. |
| Disabled | Keep protected intake closed. | Require drain first. Active work and unresolved transmissions hold the change. Queued items remain protected, including after restart. |

No mode transfers work between routes. Changing an image, policy, grant or runtime cannot silently rebind a pending attempt. Recover the reviewed installation or resolve the hold with the responsible owner. Never loosen policy or discard a reservation to get a job moving.

## Drain, reconcile and cancel

Use `pickupView` for a scoped item in #139. It resolves current project, session and source permissions. Check the phase, attempt, last confirmed result, next actor and effect sequence. Keep the original private event, checkout, receiver and operation IDs available. The [recovery reader](../runner/supervised-reconciliation.ts) distinguishes these states.

| Effect | Operator action |
| --- | --- |
| Proposed | No dispatch claim exists. During drain leave it unsent. A subsequent operation requires current authority. |
| Dispatched | An intent consumed the claim. A crash may have interrupted delivery or recording. Inspect the receiver before assuming either outcome. |
| Unknown | The reply was lost or the receiver could not confirm the exact effect. Keep the claim consumed and hold further actions. |
| Observed | Check the confirmed prefix against the actual Git object, remote branch, PR or report. An edited or missing result requires investigation. |

For an uncertain issue use `reconcileHandover`. For an existing attempt use [reconcilePublication](../runner/supervised-publication.ts) or [reconcileReport](../runner/supervised-reports.ts) with the current lease and the original approved inputs. These calls only reconcile previously dispatched operations. Recheck the exact destination, content, receiver state, policy and approvals. Run the check twice and compare commit, push, PR, report and start counts. A lost push reply must never cause another push or an automatic PR.

Request cancellation through the existing stop mechanism (#110). A pending stop blocks ordinary work. Keep the stop file while a dispatch is uncertain. Reconcile with the original service, then let the runner record the stop before removing the request. If the receiver remains unavailable or a grant was withdrawn, leave the item held. Never mark a transmission successful based on a log message.

## Take and verify a recovery point

1. Drain intake, reconcile where possible, stop writers and independently verify the writer fence. Record the queue version, outstanding holds, consumed effects, current grants and policy bindings. Check retention and witness health (#182, #183). Use a private data root, a separate private registry root and the independent history witness.
2. Use [captureSupervisedBackup](../runner/supervised-backup.ts) with the existing archive keys. The bounded rehearsal includes the complete private data tree (queue, sessions, workspace, approvals, effects and history), registry and witness. Pin the configuration, policy, grant and credential versions independently. Recover actual credentials separately from the approved secret store. Unsafe files, apparent secrets, concurrent changes or exceeding the 80 MiB file budget fail the capture. Do not omit records to fit.
3. Protect the signed encrypted archive. Keep its latest digest, sequence and independent witness in separate custody. Call `restoreSupervisedBackup` with the expected digest, verification keys and a new private staging path. Verify the current independent witness and bindings. Compare counts, original session IDs, pauses and holds. Repeat against the same directory to verify identical bytes. Never overwrite an interrupted restore.
4. Keep the restored installation fenced by `.activation`. The rehearsal has no promotion step. The restored witness copy cannot replace the independent authority. A missing witness, stale backup, changed credential version, pruned approval or consumed claim cannot authorise a retry. Use the [existing recovery process](server-setup.md#select-and-stage-a-recovery-point) for any separately authorised cutover.

## Upgrade, rollback and verification

Follow the [0.6.0 upgrade and downgrade rehearsal](supervised-compatibility.md). Retain the latest state through rollback. Older readers require independent enforceable holds on every protected repository. Software rollback cannot retract a disclosure, issue, comment, pushed commit or PR, reverse a human decision, refund usage or make a consumed claim available again.

Run the following offline with Node 24 and Git. Linux CI adds the pinned scanner and container tests for the [lost push and PR acknowledgement](../runner/supervised-publication.test.ts).

```sh
node --test runner/supervised-operations.test.ts runner/supervised-reconciliation.test.ts runner/supervised-backup.test.ts runner/supervised-compatibility.test.ts runner/workbench-release-upgrade.test.ts
```

The synthetic OFF exercises use two repositories, queued, paused, running and uncertain work, denied access and replacement runtimes. No browser interaction or loading state is added, so D1 and the browser portion of D2 do not apply. CI cannot verify a real image change. Record the actual versions, digests, operator checks, backup scope, holds and recovery actions during separately authorised staging. Follow the [integrated OFF journey](off-journey.md) for #252.
