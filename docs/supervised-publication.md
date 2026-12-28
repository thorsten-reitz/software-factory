# Publish a verified implementation

[PROJ-61 / #248](https://github.com/thorsten-reitz/software-factory/issues/248) rehearses publication for a synthetic OFF handover on test or staging. The commit is a real local Git object. An in-memory [recording receiver](../runner/publication-receiver.ts) simulates GitHub. The worker has no credentials or publishing tools. There is no live registration, merge, deployment or change to the [request-only operator console](decisions/admin-page-only-writes-requests.md).

## Host contract

1. Start with an [owned build session](supervised-pickup.md) and a [verified candidate](supervised-build.md). The trusted host resolves the reviewed issue, task revision, phase identities, audience and optional board through the [reporting contract](supervised-reports.md). Pin the default branch at the reviewed specification commit, the feature branch `factory/<issue number>`, the target rules digest, scan requirement and UTC commit time in seconds. A worker cannot supply a patch, remote, ref, URL or verdict to this service.
2. Call [`publishCandidate(host, lease)`](../runner/supervised-publication.ts). The host reconstructs the full tree with a disposable index. It fixes the single parent, builder identity, author and committer time, and message before review. It installs only the new objects in the local store without changing refs, index or worktree. It checks the commit bytes and reachable delta, then repeats the pinned scanner and tests against the commit. The candidate scan covers the approved file view including all edits. A requirement to scan history holds the attempt.
3. Commit, push, PR creation and PR update each need [separate permission](../runner/publication-authority.ts). The host checks the exact payload, original file restrictions, project grants, destination, recipient and required evidence at use time. A protected branch, workflow restriction, moved base, unexpected tip or incomplete view prevents writing. The host generates the PR text with the issue number, a permitted link to the pinned specification and the pending head. No test logs, hidden scenarios or builder prose enter the PR.
4. A confirmed result contains the repository, base and head names and SHAs, PR identity, tree, parent, execution and per-operation receipts. [Engineering evidence](engineering-evidence.md) records each observation for #138 under the original recording route. The result stays `pending` with `tested: false`. [Independent acceptance](supervised-acceptance.md) and required remote checks (#250) must evaluate this exact revision. A changed head invalidates the prior proof.
5. Read `implementationHead` with the current build lease. Pass the same publication receiver as `ReportHost.implementation` and the observed PR to `publishReport`. The report checks the PR again before each write. Complete the build with the confirmed publication reference after reporting. The next acceptance owner can retrieve the same head. A reviewed rework attempt must name the prior PR. Its single parent is the last confirmed head. The new delta must yield the complete verified tree, including any reversions. Only a fast-forward and an update to that same unedited PR are allowed.

## Recovery

The witnessed journal records the payload digest, actor, time, scope, policy and evidence before each operation. Keep the host plan and original receiver available. Reattach through [pickup recovery](supervised-pickup.md) and replay the same request. An existing intent allows observation only.

| Observation | Action |
| --- | --- |
| Denied before intent | Resolve the missing review or grant. Reassess any change to inputs, audience, policy or target. |
| Lost local reply | Verify the exact planned commit, parent, tree and objects. Preserve unreferenced packs until reconciliation. |
| Push confirmed, PR absent | Match the original push receipt and tip, then authorise creation if no creation intent exists. |
| Lost PR reply | Require one original receipt and one matching open PR with the expected identity, author, refs and content. |
| Moved branch, edited PR or ambiguous result | Preserve third-party changes. Compare with the approved revision and obtain a new review before proceeding. Never force or reset a ref. |
| Missing witness, object, receiver or receipt | Stop and reconcile from the original evidence. A fresh recorder cannot establish what an earlier one accepted. |

Preserve the private session history, action receipts, independent witness and local Git objects together. A runner restart can use a retained receiver. Loss of the simulated remote is a hold. Respect the pickup lease and one-hour evidence expiry. A timeout cannot authorise another write.

## Verification and rollout

Run with Node 24 and Git from the repository root.

```sh
node --test runner/publication-*.test.ts runner/supervised-publication.test.ts
```

For the [full rehearsal](../runner/supervised-publication.test.ts), use the pinned Gitleaks binary, digest and Docker settings in [Linux CI](../.github/workflows/session-isolation.yml). The fixture interrupts replies after each operation, changes permissions, audience and refs, preserves a manual edit and verifies one PR through rework. Browser interaction and page loading checks under #130 D1 and D2 do not apply to this runner service.

**Upgrade.** Pause protected pickups and install the build, publication, reporting and pickup modules together. The private publication journal is created on first use. Keep live registrations disabled. Rehearse recovery in isolation and verify an unrelated Legacy job.

**Rollback.** Drain the recordings, reconcile outstanding intents and remove their registration before reverting the runner. Keep protected issues excluded from Legacy. Preserve original evidence and Git objects for recovery. No schema migration, new credential or live rollout is required.
