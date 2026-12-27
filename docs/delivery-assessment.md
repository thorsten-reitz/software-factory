# Assess a release or an outcome

Open **Projects → a delivery → Assessment**. The list stays lightweight. Opening the panel checks the selected plan for the current reader. **Refresh** repeats that check. The last observation time comes from the permitted evidence. Each row has its own result, original reference where available and next step.

| Question | What can confirm it |
| --- | --- |
| Has work progressed? | A verified contribution and its progress record. A merged change or completed session cannot accept a delivery. |
| Was the release published? | A publication record matching the intended repository, release target and any pinned revision or artefact. A draft, request or permission to publish is insufficient. Check each applicable gate, including checks in other repositories. |
| Was it deployed? | A separate deployment record for the specified environment and artefact. A successful publication can still require a deployment. |
| Was the outcome achieved? | Every agreed criterion with its own evidence and any required human decision. A goal may use an existing release as one piece of evidence, or require no software at all. |

**Completed** requires all applicable criteria to be confirmed. **Failed** means an explicit negative result. **Unconfirmed** can mean a check is missing, expired, conflicting, superseded or unavailable. It can also mean the current reader cannot verify the full scope. Do not infer a failure, a hidden count or a need for an exception. **Not required** is available only with a verified inventory of the requirements.

The normal installation has **no live evidence provider** until [#138](https://github.com/thorsten-reitz/software-factory/issues/138). Unsupported checks stay unconfirmed. Only the offline demo below installs the synthetic provider. An assessment cannot launch work, approve publication, release code, change security policy or deploy anything.

## Review a decision

The named delivery owner or a project owner can decide when eligible. The host checks current project roles, every shared repository grant, access to the evidence, the policy revision and any separation from the initiator, service and preparer. An auditor remains read-only. A criterion can require a person through the plan or through host policy.

1. Check the subject, time and supporting records. **Open release delivery** takes you to the original release and focuses the matching evidence. Use Back to return.
2. Where offered, **Accept** or **Refuse** the specific criterion. The permitted history shows the actor, choice and time. Only the eligible deciding person can withdraw their current decision. Withdrawal leaves the criterion awaiting a new decision.
3. After an interrupted response, use **Try again**. This reuses the same request ID. After a reload, inspect the current history before deciding. A stale plan or changed evidence requires a fresh assessment.
4. **Reopen** rechecks completion and retains the previous assessment privately before starting the next assessment revision. Changing a target or criterion also starts a new assessment. A rename preserves the assessment. The old evidence cannot automatically confirm a different assessment.

## Reproduce the complete delivery example

Use Node 24 and the disposable loopback demo. It uses isolated OFF data, two offerings, two repositories and one shared project. It makes no calls to real pipelines.

```sh
node scripts/workspace-delivery-demo.ts 0 owner assessment
```

1. Follow the printed URL. Under **Validation**, open **Road service release**. **Contributing work** shows two issues. R#7 contributes directly and through a confirmed specification. S#7 also comes through a specification. **Session history** shows three sessions and four attempts. R#7 was resumed and S#7 retried. The older R#4 is unassigned.
2. Open **Assessment**. Look for **Synthetic evidence**, the published validation service at `v2.1.0`, both quality checks and the matching staging deployment. The release is complete. Reopen the same delivery through **Publishing**.
3. Open **Publishing outcome**. Follow the original release evidence and return. The publishing exercise still needs a decision. Accept it, verify completion, then withdraw and inspect the history. Accept again and reopen to see the earlier assessment alongside the new, unconfirmed one.
4. Open **Reviewer training**. The attendance record suffices without a release or deployment. Repeat as `auditor` to inspect read-only access.

| Replace `assessment` in the command | What to exercise |
| --- | --- |
| `lost-decision` | Accept the publishing exercise, then retry the lost response. Exactly one decision appears. |
| `stale-decision` | The target changes during submission. Reload the current plan before deciding. |
| `unavailable-assessment` | The first read fails. Try again and verify the recovered release. |
| `revoke-assessment` | Open the release assessment. After the grant changes, reopen the delivery. The shared repository, its evidence and its sessions disappear. Completion remains unconfirmed. |

```sh
node --test admin/main.test.ts runner/action-review*.test.ts
node --test --test-name-pattern="#197" runner/workspace-security-browser.test.ts
```

The Linux Chrome suite covers keyboard and pointer in English and German, light and navy, at 200% text size including a narrow dialog. Service tests inspect direct requests, account changes during reads, lock-time checks, duplicate decisions, protected records, missing gates, wrong targets and environments, and the single batch read. The [operator boundary](decisions/admin-page-only-writes-requests.md) is unchanged. The protected-effect contract uses an isolated #183 witness. Actual publishing and deployment checks belong to the future producer.

## Interface for #138

The [host interface](../admin/workspace-assessment.ts) consumes the [plan](project-deliveries.md), [contribution paths](delivery-contributions.md), activated project lifetime, current policy decisions, review bindings and authorised observation references. The host injects `QueueSources.assessments`. No HTTP request can install a provider, supply evidence or select synthetic mode.

- Bind the adapter to its data directory. Return one `delivery-evidence/v1` batch from `read(scope)` for the selected plan. Pin the project lifetime, delivery, assessment revision, kind, target and individually identified criteria with `assessmentBinding`. Supply the complete expected requirements independently through the `inventory` digest. The limits are 50 criteria, 200 requirements and 400 observations. Preserve original records at the source.
- Check the exact subject and original identity for each requirement. Use an immutable record reference and evidence digest, observation time, expiry, integrity, active status and explicit result. Distinguish planned requirements from the returned observations. Missing or contradictory observations cannot pass. Only scoped lookups for the required contribution identities are made, batched by repository. No global action or session scan is needed.
- Implement `current`, `access`, `original` and `retained` against indexed, current authorisations and source versions. These synchronous checks can run under the activation lock. Do no network I/O there. Check the entire criterion, including decisions and permitted actors. Deny when an underlying grant is missing. Verify the same original release record before offering its link. Retained snapshots require independent read permission.
- For live repository evidence supply current, non-preview #178 policy decisions for the exact action and all associated projects. Provide the #181 approval binding when applicable. For a protected effect pin its operation, scope, descriptor, original request and projects and include only the scoped #183 proof. An approval without a matching verified observation is insufficient. Never send private receipt fields to the browser.
- Reuse `registerAssessmentContract(name, setup)` in [the contract tests](../admin/workspace-assessment-contract-tests.ts). Provide an isolated release fixture with `publish`, `topology` and `staging`, and an injection adapter that can vary observations without changing the inventory. Run the same wrong-version, missing-gate, conflicting, expired, superseded and wrong-environment cases before connecting a real adapter.

Use `GET /workspace/delivery-assessment?revision=<map>&project=<project>&delivery=<id>` for the private projection. The response separates `progress`, `release`, `deployment`, `outcome` and `complete`, with `criteria`, optional observation times and permitted prior assessments. The work item and original record references are scoped locators. Following one rechecks access.

Use a same-origin POST on the same URL with the supplied `X-CSRF-Token`, a new UUID `requestId`, `criterion`, `stamp` and one offered `choice`. An identical retry returns the current result. A conflicting reuse returns 422. A stale decision returns 412. Recheck the workspace after 403 or 409. Unknown and inaccessible deliveries return 404. A 503 is unconfirmed.

## Upgrade, recovery and rollback

Deploy the matching admin and runner modules together and reload open tabs. No migration, credentials or collector setup is needed. Check that the existing console still opens for operators at `/`, and an authorised member can open `/workspace`. The [workspace remains optional](server-setup.md#enable-the-optional-workspace). Verify an existing plan and the unconfirmed state without a provider.

Preserve the matched [plan and map backups](project-deliveries.md), contribution links and the original provider records. Keep `dataDir/workspace-assessments` private and separate from `dataDir/workspace-synthetic-assessments`. Never copy demo records into a live store. Decisions retain fingerprints of policy, evidence, scope, request and assessment binding with the actor and time. They are independent of the public plan summary and operator requests.

After interruption, check for active writers before following the [workspace lock recovery procedure](workspace-map.md). Restore a damaged index from a consistent protected backup with writers stopped. A staged prior assessment is visible only after its successor plan commits. Recheck grants, provider integrity and the latest assessment before relying on completion. Do not resubmit a release or deployment to repair a view.

For rollback restore the prior admin and runner code, reload tabs and verify plan, contribution and session navigation. Leave the separate assessment directories intact for re-upgrade. Older versions ignore them.
