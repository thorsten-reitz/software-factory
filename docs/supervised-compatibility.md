# Rehearse the supervised engineering upgrade and rollback

The [release exercise](../runner/workbench-release-upgrade.test.ts) starts with a synthetic v0.6.0 installation, changes to v0.7.0 and returns to v0.6.0. It exercises the operator request, hold, queue, job admission and session storage. The [local staging recording](staging-local.md) exercises both v0.6.0 and v0.6.2 through upgrade, recovery and rollback. GitHub, systemd, deployed components and Docker are simulated. Run the following with Node 24.

```sh
node --test runner/supervised-compatibility.test.ts runner/workbench-release-upgrade.test.ts runner/staging-local.test.ts
```

**Real staging verification remains pending after CI.** Use a separately authorised isolated host and a private copy of the [release record](workbench-release-record.md). Record the UTC time, operator, deployment and target, affected repository IDs and an evidence reference at every step. Keep secrets and raw responses out of the record.

## Verify the installation

The [compatibility guard](../runner/supervised-compatibility.ts) recognises [v0.6.0](https://github.com/thorsten-reitz/software-factory/commit/045135e8f873ebed730db1c51a203941be633676) and [v0.6.2](https://github.com/thorsten-reitz/software-factory/commit/f3f9737eba668dcafdd0d2ab86b42593ddfa0278) only at their reviewed commits. Both readers share the pause and Legacy policy checks. The host must also verify the three component digests and protocol at every installation. Neither baseline can run supervised work. Adding another tag requires explicit compatibility review.

1. Compare the reviewed release inventory with the running installation before and after each change. Use `factory-rollout --status`, the full Git commit, the running service revisions and the immutable job image ID. Standard installations run the runner and admin from a shared checkout. Verify both restarted from the reviewed code and record each component’s SHA-256 digest. For containerised services use their running image IDs. Include the exact job image used by the project, including any derived image.
2. For each component record the tag, full commit, digest and supported report protocol. Check the job image’s `org.opencontainers.image.version`, `org.opencontainers.image.revision` and `software-factory.report` labels against the reviewed build. The report protocol must be `1`. A tag, a successful rollout request or a short commit in `release.json` alone is insufficient.
3. Supply the independently reviewed and observed sets to the trusted [compatibility check](../runner/supervised-compatibility.ts). A mixed or unknown reader, digest mismatch or changed capability holds protected pickup. A changed installation needs a fresh review. Keep assistance settings independent.

## Exercise both directions

1. Record original queue, session and attempt IDs, role and policy bindings, credential versions, consumed claims, remaining limits and the latest private history and independent witness positions. Record each unresolved effect, its last confirmed operation, hold and owner. Drain intake, workers and reports. Retain a [consistent recovery point](server-setup.md#select-and-stage-a-recovery-point) and verify restoration in isolation.
2. Follow the [normal rollout procedure](server-setup.md#11b-publish-deploy-and-roll-back-releases) to install the reviewed 0.7 release. Check the inventory again, operator sign-in and rejection of a non-operator. Compare all retained records. Confirm an eligible Legacy issue starts exactly once and a protected item stays held without a compatible runtime. Record the new evidence and any remaining holds.
3. Before switching back, drain again and retain the **latest** records and witness. Check the release notes for irreversible changes. Neither v0.6.0 nor v0.6.2 can interpret the new handover reservations. Evaluate `legacyDowngrade` for **every** affected repository against the pinned rollback set. This rehearsal requires both a repository pause and an existing enforced policy that also blocks direct Legacy admission. If any protected target lacks that independent barrier, keep it on the compatible reader with supervision disabled. Do not force the downgrade.
4. Keep intake held through the change. Repeat the inventory and access checks using the reviewed 0.7 verification code outside the downgraded checkout. Verify the old reader’s denials before releasing unrelated work. Confirm the next eligible Legacy job starts once. Compare the newest queued identities, holds, session lineage, evidence and witness again. Record intervention and recovery actions for each discrepancy and keep affected work held.

Rolling back software cannot retract a sent request, comment, commit, push, PR, disclosure or human approval. It cannot refund consumed budget, clear a claim, reverse a recorded policy change or invalidate somebody else’s copy of the data. Preserve the latest state, reconcile remote effects with their original receivers and recheck grants and decisions before resuming.
