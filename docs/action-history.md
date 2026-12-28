# Protected action history

Use the [route matrix](protected-route-matrix.md) to see what can be exercised. Only the isolated OFF recording adapter is supported. A deployment, a successful local recording or an empty journal does not enable live protected work. Leave eligible legacy installations alone. They need no new secret, permission or history initialization.

## Install or upgrade

1. Pause new work and drain in-flight calls, reports and review processing. Upgrade the runner, admin and test host together. Keep a private, consistent recovery point for the host data and verify access to the independent record described below.
2. Review the single top-level setting `actionHistoryDays` in the host configuration. Omission and numeric `0` both keep receipts indefinitely. For example, `"actionHistoryDays": 30` expires each receipt exactly 30 × 86,400,000 ms after its own event timestamp. Use a trusted, synchronized host clock. Negative, fractional, unsafe, quoted and null values stop configuration loading and cannot authorize erasure. A retained receipt never extends authority, a session, a grant or a mandate.
3. Set an absolute, private `dataDir`. The host writes numbered files in `dataDir/action-events` and a current sequence and digest in `dataDir/action-position`. Protect those and the parent directory from other writers. Use a single Linux host with exclusive creation, atomic rename, file and directory sync. Windows fixtures omit directory sync.
4. Provision the independent witness at the absolute path formed by appending `.action-witness` to the resolved data directory. For the default, mount it at `/var/lib/software-factory.action-witness`. Arrange separate administration, storage and backups. The service must be able to list, read, create new files and sync, with previously written files protected against replacement, deletion and rollback. The verifier expects service ownership, private directories (0700) and regular single-link files (0600 or stricter). Check the mount and its protections before starting any writer. The demo creates a local sibling for disposable data. Two ordinary writable directories alone offer no protection against a party that can replace both.
5. Only on a **fresh, empty** installation, with the data directory already present and the witness empty, run the following as the service account from the repository root on Node 24. `FACTORY_CONFIG` selects the host file and defaults to the path shown.

```sh
export FACTORY_CONFIG=/etc/software-factory/config.json
node scripts/action-history.ts init
node scripts/action-history.ts verify
```

Expect `empty`, sequence zero and the reviewed days. Initialization creates a unique origin and matching local position. On an existing installation run **verify only**. Old unanchored `action-events` cannot establish a trustworthy starting point. Preserve them in place with their claims, keep the affected work held and review their provenance separately. There is no automatic conversion or reset. Never clear, move aside or rebuild history to pass initialization.

## Verify a decision

Run `node scripts/workspace-execution-demo.ts 0` and open the printed loopback URL. Select OFF #42, then **Security → Action history → Review receipts → Inspect receipt**. The newest entries show the confirmed model observation, dispatch intent and permission for the same request. Compare the request and attempt fingerprints. A review, unused approval or dispatch intent alone never establishes a call. Check the last confirmed effect separately if delivery is uncertain.

Item readers see safe status and reasons. The timeline and individual redacted receipts require owner or auditor access across all current and original projects. Each request checks identity, workspace revision, item and audience again. A missing original scope prevents detailed inspection. Evidence, source, input and result references are one-way fingerprints. They grant no access to the underlying records. Use the owning service's current authorization check for every evidence read. No transcript or content lookup is provided here.

Console access alone gives no access to project content. Run `node scripts/action-history.ts verify` for installation integrity, counts and any affected sequence range. To inspect interrupted work, append the existing opaque execution reference from [execution recovery](execution-recovery.md). The additional output is limited to status, time, reason, stop request and last confirmed effect. Keep diagnostics private.

## When a change is noticed

The runner and the admin each keep the history they have verified in memory and read only what was added since. The files and the witness remain the only authority. Nothing is written from memory.

| Change to the receipts, the witness or the position | Noticed at the latest |
| --- | --- |
| New receipt from the runner, the admin or the assistant | On the next check in every process |
| File added, removed or renamed, position rolled back, origin or witness replaced | On the next check, including every job gate check |
| Older file overwritten in place | Before the next receipt is written, on the next read of receipts and on the next runner tick. In every process within one minute, on its next check. A job gate check until then answers from the verified copy, never from the changed file. |
| Damage on the storage that leaves size and change time untouched | On the next complete verification |

Any mismatch discards the copy and verifies the complete history again. If that fails, the affected work is held. The complete history is also verified when a process starts and once a day, on its next check. `node scripts/action-history.ts verify` always reads everything.

Between complete verifications, a file counts as unchanged if its identity, size, owner, permissions and times are the same. Every check compares them for all files, except a job gate check that finds both folders unchanged and the last comparison less than a minute old. A comparison always rereads files changed within the last two seconds. Change times come from the file system. A witness on another machine needs a synchronized clock, and a mount that caches file attributes delays the third row by its cache time.

Measured on Linux in a container, in milliseconds:

| Receipts | Job gate check | First one after a new receipt | Read an item | Write a receipt | Complete verification |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 0.1 | 2 | 0.6 | 1 | 10 |
| 1,000 | 0.1 | 5 | 3 | 4 | 43 |
| 10,000 | 0.1 | 44 | 37 | 45 | 395 |

## Retention and deletion

The runner checks retention on each tick. Reads filter expired receipts immediately, including activity projections and drill-downs. There is no separate receipt index to purge. A process drops an erased receipt from memory on its next check. To verify a change on an isolated host, pause the runner, run `verify` and review the effective days, retained count and number due. Run `node scripts/action-history.ts prune` and then `verify`. No client can set a cutoff or choose a range. Expect zero due, no pending erasure and a matching increase in the pruned count for newly authorized deletions.

The witness keeps chained commitments, opaque replay and recovery keys and the time, policy and sequence ranges of approved deletions. It retains no copy of the deleted receipt. The host verifies this authorization before removing files. An interrupted deletion or a restored copy with the matching digest stays hidden. Run `prune` again to finish, even if retention has since returned to zero. Keep backups under a separate reviewed lifecycle. Pruning the live host cannot erase independent snapshots.

## Failure and recovery

- A missing witness, damaged range, failed evidence write or unverifiable intent holds the operation. Stop writers, preserve both sides and record the affected range. Inspect the mount, permissions, storage health, clock and configuration. An abandoned `.action-history-lock` prevents further writes. Only after all writers have stopped and the state has been checked may an operator remove that **empty** lock directory. Never remove a claim.
- Restore the latest consistent local position, receipts, `action-reviews`, `agent-limits`, `execution-runs`, `execution-effects` and queue registry together with the private host configuration, workspace, policy pins and adoption state. Inventory these separately from [session recovery](server-setup.md#select-and-stage-a-recovery-point). Keep them out of session exports. Preserve the latest independent witness across restores. Rolling it back with factory data defeats rollback detection.
- Verify before reopening work. If the local copy is older, recover the matching state from trusted copies. A missing proof, unrepairable gap or lost witness requires an ongoing hold. Never synthesize a checkpoint or infer success from missing records. A verified pending prune is the only automatic erasure recovery.
- After a failed final write or lost response, treat the attempt as unresolved. Compare the exact request, attempt and destination with the last confirmed effect. Use the [trusted destination check](execution-recovery.md) to reconcile. Keep ambiguous work held. Pruning or restoring a review folder must never reopen a spent approval or replay a change.

Run `node --test runner/action-history*.test.ts runner/action-lifecycle.test.ts` to rehearse the boundary, tampering, interrupted deletion, stale restore, write failures, role changes and replay safeguards with synthetic data. Record the [first-release rehearsal](protected-route-matrix.md#first-release-containing-the-complete-epic) separately against the candidate tag.

## Not reversible

Pruning permanently removes expired receipt details. Setting retention to zero later cannot recover them. A software downgrade cannot undo external effects, restore consumed approvals or safely discard the independent record. Drain jobs and pending publications, disable affected adapters and preserve all state before a downgrade. Keep restricted work held until a compatible reader and writer verify the current state.
