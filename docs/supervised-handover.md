# Reserve a supervised handover

[PROJ-55 / #242](https://github.com/thorsten-reitz/software-factory/issues/242) protects the interval between deciding how to run a specification and learning its GitHub issue number. Only a recording producer on a test or staging installation is supported. There is no production publisher, build permission or change to the [operator console](decisions/admin-page-only-writes-requests.md).

## Interface for #137

First [review and enable this repository](supervised-operations.md). A registered producer alone cannot open intake. Supply the same trusted registry to the handover and pickup hosts. Draining closes new submissions while retaining existing issue reservations.

Use the [host contract](../runner/supervised-handover.ts) with the [synthetic OFF fixture](../runner/supervised-handover-fixture.ts). #137 owns the draft, shared pre-check, preview screen, human confirmation and trusted receiver. The host resolves the signed-in actor, reviewed default branch and current head, approved issue content, grant revision, source records and installation. Never construct the host, evidence or receiver from browser fields.

1. Call `previewHandover`. Show the route, recording status, outstanding prerequisites, required reviews and reason alongside the exact reviewed content from the draft. The scope and policy revision are opaque digests. The host checks the active project lifetime, write access across every linked project, runner trust, optional delivery revision, #179 lineage and both disclosure and access reviews. A held draft has no confirmation. Independent Legacy work retains its existing route.
2. After explicit confirmation, pass only the returned `factory-handover-route/v1` reference to `confirmHandover`. Pass `null` to cancel. The host rechecks the request, reserves the path and writes a protected intent. A final check precedes the call. A known failure before the call can release the reservation. A changed input requires a fresh preview.
3. The receiver gets a request key and exactly the reviewed title, body beginning with the pinned `Spec:` path and configured label. It independently records the request, payload digest, repository name and node ID, issue type, number and node ID. A response, title, label or matching path alone cannot establish identity.
4. For a timeout or restart, call `reconcileHandover` with the archived specification and original registered receiver. It can only observe. The service can finish recording an old result after a head or grant change without renewing the user's authority. Use `handoverRecords` behind the [#195 reader](delivery-handover.md) with independent source, history and destination checks. Reading a link never calls the producer. See [supervised pickup](supervised-pickup.md) for the separate job claim and recovery checks.

## What Legacy may pick up

The [engineering evidence contract](engineering-evidence.md) reads the confirmed binding and its original receipt. It preserves the recording route when linking checks to an issue.

| State | Behaviour in the target repository |
| --- | --- |
| No reservation | Existing Legacy rules apply. |
| Number unknown, including a lost reply | The trusted receiver lists numbers it verified before creation. Only those numbers remain eligible. Newly arriving independent work can briefly wait too. |
| Verified binding | The exact issue stays excluded. Other numbers resume under their usual rules. The same number in another repository is independent. |
| Contradictory observations | Suppress the link, preserve the original exclusion and hold unverified numbers for investigation. A second request for the same feature path cannot republish it. |
| Unverifiable store or witness | Hold admission wherever clearance cannot be proved. A missing issue in the filtered list does not imply closure or preview removal. |

## Verify and recover

Run with Node 24 in an isolated checkout. These tests use temporary data and simulated GitHub and Docker responses.

```sh
node --test --test-name-pattern="#242" runner/supervised-handover.test.ts runner/main.test.ts
node --test --test-name-pattern="#195|#226" admin/main.test.ts runner/workbench-routing.test.ts
```

The tests interleave confirmation, restart and polling at creation, label visibility, binding and acknowledgement. They also cover withdrawn grants, changed inputs, duplicate and contradictory observations, an expired intent, a missing checkpoint, a normal independent launch and blocked retries. The host tests inspect the public payload and private receipts for synthetic confidential values. #130 D1 browser checks belong to #137 because this change adds no interactive control. No real repository, credentials or model are needed.

**Upgrade.** Deploy the reader and runner together before connecting any producer. Existing installations need no migration or new secrets. Verify a known independent issue. Rehearse only on a disposable host with [protected history](action-history.md) already initialised. The repository journal uses a distinct key under `dataDir/workbench-sessions` with up to 256 snapshots of 2 MiB each. Reservation and binding normally use two slots. Capacity checks leave room for pending results.

**Recovery.** Stop writers before restoring matched private snapshots, `action-events` and `action-position`. Verify them against the independent action witness. Never regenerate that witness from a backup. Keep the receiver's observation log and exact reviewed revision. If proof has expired, the receiver has no result, a repository has moved or results conflict, keep the affected work paused and investigate the original request. Never recreate the issue to repair a link.

**Rollback.** Stop handover submissions and pause affected repositories first. Reconcile outstanding requests. An older runner cannot interpret reservations. Keep it away from protected issues until their triggers are removed and no pending publication can make them actionable. Preserve the journal and witness for re-upgrade. Verify normal independent pickup again before resuming.
