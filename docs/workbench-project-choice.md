# Choose a model for a saved issue

[PROJ-80](https://github.com/thorsten-reitz/software-factory/issues/303) adds a project default and a choice for one new Workbench session. Start from a saved issue with an [installed assistant](workbench-installed.md). Choosing a deployment sends no question and gives no new access. **Local preview** and manual editing remain separate.

## Before sending

Open **Assistant → Live assistance**. Check the project name and the reason shown beside **Model for this session only**.

| What you see | What to do |
| --- | --- |
| **Project default** | The exact deployment and payer are available to you for this issue. Keep the selection or choose a different eligible offer. |
| **Chosen for this session only** | Review the override. **Use project default** restores an available default before sending. |
| **Only eligible choice** | The project has no default. A sole eligible shared choice is selected automatically. |
| Several choices and no default | Choose explicitly. The first row has no special priority. |
| The default is unavailable or the previous offer changed | Review the current offers and choose explicitly, even if only one remains. A replacement with the same model name can have a different operator, account or approval. |
| A personal account | Select it explicitly and confirm the charge for this submission. Recheck consent after changing the offer, mode, prompt or selection. Personal billing is never preselected. |
| No eligible offer | Keep the draft. Use local preview or check access, source approvals, the paying account and deployment eligibility with an owner. Restricted alternatives stay hidden. |

Expand **Provider, sources and limits**. Check the model, deployment, operator, processing locations, account label, approved actions, recipient, audience, source versions, time and usage limits. **Unspecified** gives no evidence of an approved location. Check the actual selected text and instruction. A model limited to **Ask** cannot receive an edit request. The [IONOS pilot](ionos-workbench.md) exercises this restriction with synthetic evidence. Live IONOS qualification is still pending.

An unsent override belongs to this tab. Background refresh keeps it only while the same offer remains valid. If the project default changes while you are writing a prompt for the previous default, review the destination and choose again. A separate tab or a fresh page load before submission resolves the current project choice. After submission, reload to inspect the existing request. A competing tab cannot change its route. After collecting the result, a fresh session returns to the project's current default. No personal model preference is stored.

## Set, replace or clear a default

1. As a current project owner, open an editable saved issue in the project and expand **Manage project default** in the Assistant. Check the named project, especially for a shared repository.
2. Under **Default deployment for new sessions**, choose an approved non-personal registration. Verify the model, deployment, operator and paying account. Use **Set project default** to set or replace it. Use **Clear project default** to remove it, including after withdrawal of the deployment.
3. Wait for confirmation. A queued request is still pending. If the response is lost, use **Check request** to read the original outcome before attempting another change. On a stale or denied result, refresh and verify ownership, approvals and the latest list. Keep the saved draft.
4. Reopen as a contributor. Check which options that person can use. A project's choice can be unavailable to an individual contributor or for one particular source. Changing a default affects new sessions only. To stop further sends, withdraw the relevant registration or permission.

The owner list comes from [activated deployments](model-deployments.md) with an approved issue profile in the project and a project member in scope. [Account grants](inference-accounts.md), [saved-issue owner approvals](workbench-installed-authority.md) and [deployment restrictions](deployment-eligibility.md) are independent. The default names an exact activation and payer variant. A changed activation, grant version or key can invalidate it. A continuous project keeps its preference across workspace revisions. A deleted and recreated project starts without one.

The installed pilot still requires the adopted FOSS profile and source permissions across all linked projects. Each offer is filtered for the actual contributor, task, payer, saved issue and contributing evidence. A preference cannot relax Strict EU, Self-hosted, source restrictions, expiry, review requirements or session budgets.

## Resume or change an active choice

Follow [session recovery](workbench-recovery.md) and the [continuation rules](workbench-continuation.md). A verified checkpoint can **Resume session** only with the same valid registration, settings and payer. Access or registration withdrawal blocks further sends. For an unknown delivery outcome, preserve the reference and follow [operator investigation](workbench-investigation.md). A refresh never resends a call.

To change a route when recovery permits it, open **Set up a retry**, inspect **New session settings** and review the destination and payer. Choose **Transfer nothing** for a fresh selection and instruction. **Transfer this text** requires independent release by both routes and sends only the reviewed selection and displayed instruction. A personal account at either end requires omission. Using a personal target requires new billing consent. Confirm with **Request new session**. The linked session receives fresh authorisation and retains applicable restrictions. Credentials, old grants, prior decisions, native history, transcripts and private experiments stay behind.

## Service, evidence and recovery

- The [assistant service](../runner/workbench-service.ts) supplies private, actor-scoped offers and project metadata over the [read-only bridge](../runner/workbench-bridge.ts). The [workspace](../admin/workspace-model-default.ts) exposes only eligible matches. A fresh submission to `/workspace/conversation` carries the selected opaque offer in `x-workbench-offer`. The [worker](../runner/workbench-conversation-worker.ts) checks the exact offer again under the dispatch claim. A changed preference can invalidate a stale form for a new request. The session's authority stays pinned independently of the preference.
- [Admin only writes requests](decisions/admin-page-only-writes-requests.md). A scoped `POST /workspace/model-default` queues a signed command containing project, expected version, request ID and opaque choice or `null`. The corresponding GET includes the original request ID. Only that owner can reconcile the result. The [private inbox](../runner/workbench-defaults-inbox.ts) shares the [request mechanism](../runner/workbench-request-inbox.ts) with deployment management. The two use separate directories and signatures. The assistant rechecks the current owner, project generation, map revision, host scope and eligible activation. A request expires after 60 seconds.
- The [decision store](../runner/workbench-defaults.ts) uses witnessed checkpoints. Inspect the private outcome, actor digest, project scope, policy revision, time, request ID and request digest. Replaying an identical request returns the recorded decision. An altered request cannot reuse its ID. A missing or damaged latest checkpoint holds the decision. Preserve the evidence and investigate before restoring a consistent snapshot.

**Rollout.** Keep assistance disabled during the upgrade. Reconcile pending requests and take a [protected backup](workbench-installed.md#back-up-and-verify). Preserve the private data directory, including `workbench-default-requests` and its bindings, `model-deployment-requests`, `workbench-sessions`, the Admin signing secret, active workspace and history, together with the separate action witness and approved registry. Upgrade Admin and the assistant together. No initial preference or configuration migration is needed. Run the offline checks below. On an independently approved host, inspect the owner and contributor views before enabling any billable operation.

**Rollback.** To revert one preference, clear it or reselect a still-approved registration. To revert software, stop new submissions, disable assistance, reconcile pending changes and deliveries and stop the assistant. Restore compatible Admin and assistant versions together. Keep assistance off until those versions can honour the active restrictions, outstanding sessions and withdrawals. Preserve the original receipts and backups. Do not reset the witness or remove individual checkpoints. Verify local editing and independent engineering gates before resuming.

## Offline verification

Use Node 24 and local Git from the repository root. The fixtures use synthetic registrations, accounts, project maps and controlled receivers. Linux with Chrome exercises the browser cases. Other hosts can run the portable view tests.

```sh
node --test runner/workbench-defaults.test.ts runner/workbench-choice*.test.ts admin/workspace-assistant-view-tests.ts
node --test runner/model-deployment-inbox.test.ts runner/ionos-deployments.test.ts
```

| [#130](https://github.com/thorsten-reitz/software-factory/issues/130#shared-acceptance-criteria-for-every-slice) | Reproducible evidence |
| --- | --- |
| D1 · Interaction | [Browser checks](../runner/workbench-choice-browser.test.ts) exercise English and German, light and navy, pointer and keyboard, 200% text and reduced motion. [Portable views](../admin/workspace-assistant-view-tests.ts) cover selection, reset and refusal. |
| D2 · Resilience | [Installed checks](../runner/workbench-choice.test.ts) cover two tabs, restart, no eligible route and preserved drafts. The portable views reconcile a lost reply. |
| D3 · Authority | [Owner checks](../runner/workbench-defaults.test.ts) cover AC-1 and AC-3 across projects, owner loss, stale requests and recreated projects. |
| D4 · Evidence | [Decision checks](../runner/workbench-defaults.test.ts) inspect witnessed receipts and damaged history. [Recovery checks](../runner/workbench-choice-recovery.test.ts) cover AC-4 and AC-5 across two accounts and changed authority at dispatch. |
| D5 · Compatibility | [Deployment requests](../runner/model-deployment-inbox.test.ts) and [controlled IONOS tests](../runner/ionos-deployments.test.ts) cover independent activation, original request handling and Ask-only enforcement. |
| D6 · Completion | AC-2 and AC-3 use the same model on two hosts in the browser fixture. Operations are confined to saved issues and preferences. Live qualification, billable calls, repository writes, engineering jobs and deployment are outside this verification. |
