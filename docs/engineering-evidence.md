# Engineering evidence and gate decisions

[PROJ-56 / #243](https://github.com/thorsten-reitz/software-factory/issues/243) defines the exchange between the supervised runner (#225) and delivery controls (#138). It works without a browser or UI service. The supplied receivers and gate resolver use synthetic OFF data. No live jobs, GitHub operations, merges or deployments are enabled.

For the installed decision resolver, direct rejection test and enforcement coverage, see [Decisions at the point of execution](transition-enforcement.md). The offline exchange below remains available as a simulation.

## Follow one revision

1. Resolve the [handover](supervised-handover.md) with [engineeringOrigin](../runner/engineering-origin.ts). It checks the archived specification, typed issue, project lifetime, shared projects, original installation and retained #183 receipt. #242 currently yields a **recording**. A matching commit on Legacy or a recording cannot prove a supervised run.
2. The host supplies [the current context](../runner/engineering-contract.ts) from trusted state. Resolve the job and its owner, exact proposed effect, current rules, builder and expected producer, source, run and attempt for each control independently of incoming reports. Include the delivery ID and revision when linked. Keep the candidate tree or commit, PR identity, base, head, tested merge commit and artefact digest separate. Use full object IDs. An artefact alone says nothing about deployment.
3. A trusted receiver verifies the original result and resolves its private reference. Call [importEngineeringEvidence](../runner/engineering-evidence.ts) to archive a `factory-engineering-observation/v1`. Preserve the producer's raw result code, original digest, start and observation times, validity, exact revision and normalised result. The producing check's run and attempt are distinct from the factory phase, session and attempt. Do not attach logs, hidden examples, bearer links or credentials.
4. #138 receives the current facts and returns a `factory-engineering-decision/v1` from `decide`. It classifies each control as required, optional or excluded. Each exclusion names a reason and the exact scope. Each hold identifies the reasons and next actions. The decision binds the operation, scope, active policy, evidence set and validity window. Publication, review, tested status, merge and release are separate requests.
5. [recordTransition](../runner/engineering-gates.ts) exercises the enforcement point directly. It obtains a fresh decision, rereads the evidence and checks current access before making an exclusive recording. A caller's preview can only narrow the request. An allowed receipt represents permission in the rehearsal. It cannot prove completion of an outward effect. Observation-only coverage returns `unenforced` and creates no claim. Human merge and production approval remain separate.

## What a reader can rely on

| Situation | Result |
| --- | --- |
| Mandatory check succeeds | Only the expected, current, witnessed original can count. Independent acceptance and review require a producer distinct from the builder. |
| Failure, skipped, neutral, cancelled or pending | Each retains its own status. None satisfies a mandatory success requirement. A PR can still be visible for review. |
| Missing check, unavailable source or withdrawn approval | Show missing, unknown with the last observation time when available, or stale respectively. Never substitute an older success. |
| New head, changed rule or rerun | Re-evaluate the exact subject and controls. Keep superseded attempts for authorised history. The tested merge SHA remains distinct from the displayed head. |
| Duplicate or conflict | An identical import is idempotent. Pending work can finish. Contradictory terminal results hold that attempt even after replay. Obtain a new, independently identified run. |

For #139 and #212/#213, call `engineeringHistory` with the authenticated reader. It checks current and original project scope, session and source permissions. Restricted rows do not enter summaries or counts. References are opaque. Recheck access at the owning service before opening an original. Keep `engineeringFacts` and decisions inside trusted services. The [admin console](decisions/admin-page-only-writes-requests.md) gains no execution or evidence-writing endpoint.

## Reproduce the exchange

Run these tests from the repository root with Node 24.

```sh
node --test runner/engineering-origin.test.ts runner/engineering-evidence.test.ts
```

The [shared vectors](../runner/engineering-fixture.ts) put two repositories in the same delivery with identical issue numbers, PR numbers, run identifiers and commit SHAs. The first skips mandatory CI, the second passes. Both model a future supervised run in an isolated host. The tests separately consume a real #242 recording and preserve its route.

After import, request review and release on the first PR. Review is eligible and release is held. Use `first.rerun("ci", "success")`, import again and retry. The new claim succeeds once. The tests also withdraw a review during a decision, lose the scanner, change the head, revoke a shared grant and exercise an unavailable witness. No live credentials are needed. #130 D1 interaction checks belong to the later UI issues because this contract adds no interactive controls.

## Upgrade, recovery and rollback

**Upgrade.** This is an additive host contract. Existing installations need no migration, new credentials or backfill. Rehearse on a disposable host with [protected history](action-history.md) initialised. Do not turn old timeline summaries into observations. Live pickup and integrations are separate work in #244–#250.

**Recovery.** Preserve the original source, private `dataDir/workbench-sessions` snapshots and the matching `action-events` and `action-position` files. The journal is bounded to 256 snapshots of 2 MiB each per handover and typed issue. Capacity or integrity failures hold imports. Snapshots contain private data and need their own retention and backup controls. Pruning a receipt invalidates the proof even if a private copy survives.

Stop writers before restoring a matched backup. Verify against the independently managed witness. Never regenerate it from the restored data. After an interrupted import, replay the exact original to complete a missing receipt. A pruned receipt cannot be recreated by replay. Obtain fresh evidence for an expired or contradictory result. Refreshing a view never submits work.

**Rollback.** Stop the recorder and keep affected transitions paused before reverting to an older runner. Preserve the snapshots and witness for a later upgrade. The older runner cannot enforce these decisions. Verify the prior handover exclusions and independent Legacy pickup before resuming.
