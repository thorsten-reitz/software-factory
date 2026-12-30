# Claim a supervised handover

[PROJ-57 / #244](https://github.com/thorsten-reitz/software-factory/issues/244) lets the runner claim one attempt for a [confirmed handover](supervised-handover.md). The worker records starts on test and staging installations. It has no checkout, model, credentials, network client or publication channel. The normal runner starts with no worker registrations. Nothing in this change enables live engineering work.

## Host contract

For a [reviewed contributor-device handover](local-claude-code.md), offer the local route before scheduling a factory attempt. Both routes share one witnessed queue. A local claim blocks pickup until a verified return or acknowledged stop. The first local claim requires a v3-capable queue reader.

Follow the [repository activation and drain procedure](supervised-operations.md) before accepting work. The worker registration names the reviewed installation capability. The worker revision still identifies the exact phase profile. A missing, disabled or incompatible registration holds the attempt.

1. Supply a trusted [pickup host](../runner/pickup-scope.ts) for each reviewed item. Resolve the original receiver, actor, immutable default-branch specification, current permissions across linked projects, approvals and policy through #242. The [engineering origin](engineering-evidence.md) must still match the observed repository and issue identities, installation and retained receipt. The host independently inspects the open issue, label and dependencies. Its reviewed phase decision binds the handover, policy, dependency digest, worker revision, expiry and any predecessor. Keep these inputs private to the host.
2. Call [`signalPickup`](../runner/supervised-pickup.ts) for a poll, webhook, retry or restart. Only the signal type comes from the transport. A duplicate finds the same request. Dependencies and clarification can clear while the attempt waits. A changed decision, head or grant cannot replace the reviewed inputs. Investigate the discrepancy before resuming.
3. Pass the registered hosts to the runner tick. The scheduler shares capacity with existing work and observes pauses, stop requests, limits and migration drain. A successful claim returns an owner token to the worker. Only its digest is stored. The host rechecks authority after session enrolment and immediately before the durable start. The optional start notification can be lost without losing the start.
4. Use `completePickup` with the current lease, a typed outcome and a result digest. Only confirmed results advance the sequence. A reviewed build must name the passed check, and acceptance must name the passed build. An explicit rework decision after an unsuccessful outcome links a new attempt to its predecessor. A retry alone cannot do that. The recording proves no live gate, publication or deployment. See [isolated engineering tools](supervised-checkout.md) for the checkout adapter. When using [supervised reports](supervised-reports.md), the final report must also be confirmed and match the outcome.
5. Use `pickupView` behind authenticated workspace, session and source checks. It returns the actual route, next actor, attempt and last confirmed outcome. Requested, claimed, running, held and confirmed are distinct. An absent or inaccessible item has no view. Reads neither start work nor extend a lease. The [operator console](decisions/admin-page-only-writes-requests.md) continues to write requests only.

## Recovery

| Observation | Runner behaviour and operator action |
| --- | --- |
| Restart before claim | Poll with the same reviewed host. The witnessed request retains its original attempt and session. |
| Owner lost before start | Wait for the 60-second lease, capped by the reviewed expiry. Revalidate and reclaim the same attempt if capacity permits. A superseded token cannot start or complete it. |
| Start acknowledgement lost | Count the running recording against capacity even without a registration. After lease expiry, verify its session checkpoint and reattach using the [recovery rules](execution-recovery.md). If the replacement owner also disappears, the runner waits for operator investigation. The trusted host can call `claimPickup` to reattach explicitly. Never dispatch another start. |
| Operator stop, closed issue or withdrawn label | Record the stop. Keep a pending protected stop request until it can be recorded. A late label, retry or completion cannot undo it. |
| Changed authority or missing runtime | Keep the item on hold. Check the reviewed inputs, host registration and current grants. Keep the original route reservation. Other eligible issues in the same repository can still use Legacy. |
| Unknown occupancy or damaged history | Hold new admissions. Stop writers and verify the private snapshots and action history against the independent witness. Never delete a checkpoint to free a slot. |

## Verification and rollout

Run the [synthetic OFF fixture](../runner/supervised-pickup-fixture.ts) with Node 24 in an isolated checkout. No live credentials are needed.

```sh
node --test --test-name-pattern="#244" runner/supervised-pickup.test.ts runner/supervised-pickup-race.test.ts runner/main.test.ts runner/run-tokens.test.ts
```

The tests race two processes, restart around claim and worker start, replay stale completions, withdraw access, change dependencies and inspect scoped views. They exercise late Legacy containers, credential renewal, retry and delivery, and complete an independent Legacy job in the same repository using simulated GitHub and Docker responses. #130 D1 and browser loading states do not apply because this slice adds no interactive surface.

**Upgrade.** Update all runner processes together before registering a recording host. Verify an independent Legacy issue first. Existing installations need no new secrets or data conversion. Use a disposable installation with [protected history](action-history.md) initialised. The installation queue and per-session bindings use separate keys under `dataDir/workbench-sessions`. The queue allows 256 snapshots of up to 2 MiB each and reserves room for outstanding starts and results. A full queue refuses further admissions. It has no automatic rotation.

**Restore.** With writers stopped, restore matching private snapshots, `action-events` and `action-position`. Verify against the original independent witness and the #242 receiver observation. Never recreate the witness from the restored data. Keep unresolved items paused.

**Rollback.** Stop submissions, pause affected repositories and drain or cancel recordings. Preserve the queue, handover journal, session bindings and witness. Keep older runners away from protected items until their triggers and pending deliveries have been reconciled. Verify ordinary pickup before resuming.
