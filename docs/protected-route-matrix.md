# Protected action coverage and release checks

**Protected engineering stays disabled.** The [supervised adapter](agent-mandates.md) records local observations on an isolated test installation. A recorded change means the synthetic receiver accepted a write. No model provider, GitHub publication or deployment is involved. Keep production approvals and human merge decisions separate from these checks.

For Milestone A, run the [Workbench release rehearsal](workbench-release.md) separately on staging. It covers a bounded read-only assistant and an independently submitted Legacy issue. It grants no protected engineering route.

## Recording routes

The [route tests](../runner/agent-calls.test.ts) compare this matrix with the [registered routes](../runner/agent-routes.ts). For each supported combination they remove access after preflight and expect a blocked receipt and zero received bytes. With access restored, the tests match each request and payload fingerprint to the receiver, check the byte count and verify the same descriptor across decision, dispatch and final receipt. Unattended calls must match the original mandate.

| Route | Delegated user | Dependency triage | Scheduled improvement | Expected final receipt |
| --- | --- | --- | --- | --- |
| `source` | Permitted input | Mandated input | Approved summary | Observed source read |
| `model` | Pinned model | Mandated model | Approved summary and model | Observed model call |
| `read-issue` | Current issue | Explicit tool grant | Unavailable | Observed tool read |
| `write-note` | Verified build change | Unavailable | Unavailable | Confirmed tool change |
| `report` | Routine transfer or exact approval | Unavailable | Unavailable | Confirmed transfer |
| `handover` | Transfer and access checks | Unavailable | Unavailable | Confirmed handover |
| `triage` | Unavailable | Derived recommendation | Unavailable | Confirmed transfer to host |
| `improvement` | Unavailable | Unavailable | Proposal derived from approved summaries | Confirmed transfer to host |

The [review tests](../runner/action-reviews.test.ts) distinguish an unused session approval from two separate calls under that approval, for both model and local issue read. A host test double also exercises a continuation and a separately approved exact export. The [shared repository tests](../runner/action-review-shared.test.ts) verify that both projects approve an offline redaction and no publication occurs. These three host operations have no supervised agent route. The [session export](sessions.md) and [recovery](execution-recovery.md) procedures retain their own gates.

The [runtime tests](../runner/agent-gate.test.ts) check that the existing Claude Code image cannot run mandatory or restricted work where the host [enforces policies](security-policy.md#opt-in-step-by-step). Eligible Off and FOSS workflows remain **Legacy**. The recording adapter rejects staging and production, arbitrary hooks and subprocesses, general tool access, approval, merge and deployment. Never enable a live path on the strength of a recording. Verify the actual adapter's authority, pre-dispatch writes, observations and failure recovery independently first.

## Reproduce the checks

Run on Node 24 from the repository root using synthetic OFF data. The [Linux workflow](../.github/workflows/session-isolation.yml) also runs Chrome, Docker and Bun checks. Record skipped tests separately.

```sh
git rev-parse HEAD
node --test runner/agent-calls.test.ts runner/action-*.test.ts runner/agent-gate.test.ts
node --test runner/security-actions.test.ts runner/agent-limits.test.ts runner/execution*.test.ts
node --test runner/security-experiment.test.ts runner/security-adoption*.test.ts runner/workspace-security-browser.test.ts
node --test runner/report-publication.test.ts runner/run-tokens.test.ts runner/main.test.ts admin/main.test.ts
```

For [history verification and deletion](action-history.md), include the independent reference, interrupted pruning, stale restore and failed writes. A missing final receipt requires investigation at the destination. Count only confirmed effects.

Check the audit view in English and German, in light and navy, with keyboard and pointer at 200% text size. Revoke access to one linked project and retry the direct receipt request. It must reveal no detail.

## First release containing the complete epic

The [release checks in #183](https://github.com/thorsten-reitz/software-factory/issues/183#release-verification-for-133) remain pending until the release rehearsal. Keep a private record of each tested revision, image digest, command, result, outstanding hold and recovery step. Use isolated hosts, test accounts and synthetic repositories. Keep the recording installation separate from the legacy test host.

1. **Upgrade from v0.4.0.** Start with representative settings, queued work and a paused session. Record `factory-rollout --status`, install the candidate tag on the rehearsal host and verify the matching runner, admin, base and derived images. Verify [GitHub App reporting compatibility](server-setup.md#rolling-out-host-publication) and the report protocol label on each job image. Test operator sign-in with the workspace disabled by default. Enable it with a reviewed map, then check that changed grants prevent unsafe resume.
2. **Legacy compatibility.** Run one FOSS issue through check, build and acceptance. Inspect the check and acceptance token permissions for read-only access, count each report once and verify acceptance evidence against the intended PR and head. Confirm that a mandatory policy or a session restriction holds the unsupported runtime.
3. **Policy and access.** Compare an automatically covered experiment with a strict project awaiting independent approval. Test the shared repository, revoke a grant and widen a publication audience. Check the receiver for zero bytes on denial. Revoke the triage mandate and verify that separately authorised improvement work still runs in the recorder.
4. **Recovery and rollback.** Use `factory-backup status` and a private `factory-backup inventory` to verify the checkpoint and each required session copy. Inventory excluded host credentials, keys, workspace bindings, policies, journals and recovery state separately. Follow the [staged restore](server-setup.md#select-and-stage-a-recovery-point). Check authorised deletion at the day boundary, indefinite retention at zero, no revived approval and no duplicate effect. Drain active jobs and pending reports before rehearsing a downgrade. Keep incompatible work disabled.
5. **Operator handover.** Review the installation settings, defaults, migration and recovery steps with the operator. Include the [rollback warning](server-setup.md#11b-publish-deploy-and-roll-back-releases) under **Not reversible**. A software downgrade cannot restore pruned details, undo completed writes or safely discard consumed claims.
