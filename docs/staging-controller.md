# Prepare and retire a release rehearsal

[#287](https://github.com/thorsten-reitz/software-factory/issues/287) adds an optional staging worker to the [private rehearsal record](rehearsal-record.md). It runs on an independent controller. Restarting or rolling back the installation under test leaves the browser record, worker, journal and independent witness available.

## Try the whole cycle locally

Use Node 24 in an isolated checkout. This command starts a temporary controller with one approved recording, a synthetic operator and the local worker.

```sh
node scripts/workspace-rehearsal-demo.ts 0 owner stage-local
```

1. Open the printed loopback link, select the release check and open **Isolated staging**. Review the baseline, candidate, target, synthetic data, disposable repository, network, six component digests, original checks, time, storage, expiry and cost ceiling.
2. Confirm the rollback version and choose **Request staging** once. You can leave the page while the worker runs. Use **Refresh evidence** or reopen the run from **My Work**, **Projects → Delivery** or **Factory Admin → Release rehearsals**. No shell, token transfer, server configuration or manual evidence entry is needed per run on an installed controller.
3. Inspect **Confirmed steps**. Verify the hold, drain, encrypted backup, upgrade, restart, independent observation, fenced restore, rollback, one eligible Legacy pickup and teardown. The release record receives the upgrade, recovery and rollback facts. A simulated pickup does not satisfy the separate live Legacy exercise. Domain review and release approval remain independent.
4. To try an interrupted browser reply, replace `stage-local` with `stage-lost`. Only the request is queued in this scenario. Refresh to reconcile the saved request, then request cancellation. The `stage` scenario also leaves the worker stopped. A recorded cancellation request is distinct from confirmed cleanup.

The [local provider](staging-local.md) uses disposable records and ephemeral keys. Its installs are simulated. The demo has a fixed identity, binds to loopback and stops with Ctrl+C. Restarting this demo creates a different temporary controller. Test restart durability with the automated controller fixture or a persistent isolated controller.

## Onboard a controller once

Keep this service off production and off the candidate. Use the same **dedicated controller account** for the workspace and its private data, with an additional supplementary group granted only to the worker unit for pool access. Do not put this group on the login account or the web service. Keep credentials and deployment clients off the web service. The [request-only boundary](decisions/admin-page-only-writes-requests.md) also applies when the candidate is unreachable.

1. Install a separate controller workspace and its persistent private data at `/var/lib/software-factory`. Initialise and retain the independent [action witness](action-history.md). Keep both private across upgrades and controller restarts. Register the project, release delivery, disposable repo, its linked projects and source readers. Assign the operator in the rehearsal source. The user must also be an allowed operator with current project editing grants on every linked repository.
2. In the controller's protected configuration, enable `rehearsalController` and register `stagingProfiles` as an array of [reviewed profiles](../runner/staging-contract.ts). Each profile has a unique ID, positive revision and unique `staging-` target. Use the [recording example](../runner/staging-fixture.ts) or the [pool onboarding procedure](staging-pool.md). Pool operation requires a staging deployment, separate pool approval, an isolated boundary, a synthetic fixture and a staging-only credential reference. A reference is a name. Never supply keys or environment contents.
3. Have the release preparation process register the exact manifests and original CI names for a candidate. Reuse the reviewed profile across runs of that release. A changed candidate, policy, destination, credential reference or limit needs a new profile revision and approval. Use UTC epoch milliseconds for `expiresAt`, positive `storageMiB`, `maxMinutes` from 1 to 1440 and `maxCostCents` in EUR cents. A local recording requires a zero ceiling. Neither provider follows a branch or a floating tag.
4. Use the [#286 collector contract](rehearsal-evidence.md) to register a fresh run UUID, workspace generation, delivery revision, current audience, policy and exact approved manifests. Supply the prior installed inventory and successful required CI receipts for this candidate. Reuse the approved target and profile. This is a host integration, with no browser upload or settings editor. The controller matches these inputs again at pickup. A local run must be a recording. The pool adapter requires a separately approved staging run.
5. Install Node 24 at `/usr/bin/node` and the reviewed code at `/opt/software-factory`. Review the opt-in [service unit](../deploy/software-factory-staging.service) with the operator before enabling it on this controller. The unit expects `software-factory-controller`, an isolated `software-factory-staging` group and the existing private data and witness paths. It reads only the fixed controller config path. Its private local recording root is separate from controller data. Do not install a candidate service, Docker socket, runner credentials or production backups there. Keep normal factory installations unchanged.

For the Linux pool, the pool owner provides the approved broker and independent observer. Both must survive candidate downtime. They enforce immutable artifact selection, bounded costs, isolated routing, ownership and expiry even if the controller is down. Without those services use the local simulation. Neither onboarding nor this change grants infrastructure, publication or spending authority.

## What survives a restart

The public service accepts a request UUID, version, subject, operation, the exact preview confirmation and explicit rollback consent for start. It never calls the provider. The [worker](../runner/staging-worker.ts) rechecks actor, policy, project, grants, CI and the profile. A witnessed lease serialises each step. A stable operation ID survives lease replacement. The worker reads the provider before dispatch. A confirmed result is reused, active work waits, and only a definitive absence permits the same operation to be submitted.

The controller compares the protected queue, reservations, reports, sessions, approvals, grants, witness and pickup counts across observations. A separately held restore is never promoted. The [version guard](supervised-compatibility.md) recognises only the two pinned 0.6 source commits for rollback. New supervised readers still require a reviewed 0.7 inventory. The older reader needs both an effective pause and independent policy denial before any unrelated Legacy work resumes.

| Situation | Recovery |
| --- | --- |
| Lost browser reply | Refresh the run. Check the request and its owner before considering another request. |
| Candidate or controller restart | Restart the same controller service against its original journals. Wait for the lease to expire. Let the worker reconcile the original ID. |
| Cancel, expiry or withdrawal | The next worker cycle stops new work. Keep the original profile available for retirement only. Check fence, temporary credential revocation and removal separately. |
| Unknown effect or cleanup failure | Inspect the original claim with the pool operator. Confirm the resource and owner, then request reconciliation. A fenced operation can only be observed. Leave unknown or foreign resources alone. |
| Corrupt journal or missing witness | Stop the worker and fence at the pool. Preserve the original directories and use the matched recovery point. Never delete an intent or reset a witness. |

Retain the original controller ID through teardown. Keep a retiring profile in the pool registry until cleanup is confirmed. Maintain a separate pool inventory and expiry monitor. A missing receipt is never proof of absence. Keep the controller's private request, progress and receipt records after the disposable installation is gone. The existing journal allows 256 entries of up to 2 MiB per stream. Plan archival and a fresh controller namespace before exhausting the run directory. Do not rotate a live controller out from under outstanding work.

## Verification, upgrade and rollback

```sh
node --test runner/staging-*.test.ts runner/supervised-compatibility.test.ts runner/workbench-release-upgrade.test.ts runner/rehearsal-record.test.ts
```

CI uses local recording and a synthetic pool peer. Linux adds private Unix socket framing and browser tests with keyboard and pointer, English and German, light and navy, reduced motion and 200% text. Verify two successive runs on the same disposable controller, dropped replies, lease replacement, revocation, changed state, failed cleanup and no extra allocation. The protected release summary excludes staging details.

**Live evidence remains pending.** After separate authorisation, repeat two clean runs on the installed controller against the isolated target. Interrupt the first provisioning reply and restart the controller. Compare actual process and job digests, v0.6.2 upgrade and downgrade, v0.6.0 compatibility, holds, single pickup, restored state, credentials, allocations and final billing with the private receipts. Keep recording and actual results distinct. No production rollout, live cloud calls or repository publication belong in CI.

Upgrade the controller before enabling this opt-in service. Existing records need no migration. Before reverting the controller, stop new requests, reconcile outstanding operations, verify no residual resources and retain the private evidence. Disable the worker, withdraw the profiles and restore the earlier controller version. Reverting controller software does not remove billable resources or retract a completed operation.
