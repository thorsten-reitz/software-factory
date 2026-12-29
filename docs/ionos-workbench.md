# Qualify cited Ask on IONOS

**Live qualification for [#301](https://github.com/thorsten-reitz/software-factory/issues/301) is pending.** The automated tests use a controlled receiver. A staging run needs separate approval. Keep the assistant off or use an independently approved existing deployment in the meantime.

This pilot covers one saved issue, one shared paying account and **Ask**. In Workbench, select **Live assistance**, choose the IONOS offer and check the destination, model, payer, sources, audience, limits and expiry. Select saved text and ask a question. Open each citation to compare its passage with the source. **Suggest edits** is hidden for IONOS and the service refuses edit submissions before sending. **Local preview** keeps its separate prompt and edit controls. No other provider gains or loses edit capability.

## What the operator reviews

The [IONOS binding](../runner/ionos-model.ts) connects the [Chat Completions codec](../runner/openai-chat.ts) to the existing [Workbench model interface](workbench-model.md). The host sends only the screened bytes to `https://openai.inference.de-txl.ionos.com/v1/chat/completions`. Compare the provider's [Mistral Small 24B reference](https://docs.ionos.com/cloud/ai/ai-model-hub/models/llms/mistral-small-24b) and [tool calling guide](https://docs.ionos.com/cloud/ai/ai-model-hub/how-tos/tool-calling) with the actual staging account before approval.

- The only model is `mistralai/Mistral-Small-24B-Instruct`, policy pair `ionos/mistral-small-24b`, destination `ionos-chat`. The direct adapter pins temperature zero and disables streaming and parallel tools. Only `maxOutputTokens` is configurable, from 256 to 4096 and no higher than the preset. Each call permits 30 seconds and 65,536 bytes in each direction.
- A response must supply measured usage and either a cited answer or one proposed `read` or `search`. The host authorises and performs each operation. The session allows at most two corrections within its existing budget. Refusal, withdrawal, cancellation or an uncertain delivery must stop the attempt. There are no redirects, automatic resends or alternative receivers.
- The protocol supplies no residency or operator evidence. Keep the [#302 restrictions](deployment-eligibility.md) in force. The assistant cannot launch jobs, publish or change policy. [Admin only writes requests](decisions/admin-page-only-writes-requests.md). The assistant rechecks the actor, registration and authority.

## Stage a draft without sending

1. Preserve the current release, reviewed files, settings, witness and [encrypted recovery point](workbench-installed.md#back-up-and-verify). Install matching service and Admin builds with assistance disabled. Follow [IONOS-only startup](ionos-installation.md) for the separate `workbench-ionos-key` systemd credential, private reader and optional `"legacyEngineering": false`. Keep existing authorised Claude engineering separate. Use one selected assistant provider per installation.
2. Use root-owned regular files under `/etc/software-factory/assistant`, mode 0600, replaced atomically. On a fresh host start with empty arrays in `models.json`, `profiles.json` and `owners.json`. Keep IONOS out of the legacy `models.json`. Do not overwrite existing grants or profiles.
3. Review the following **expired** `model-presets.json` example. Replace the illustrative model revision with the verified revision, set the reviewed expiry in Unix milliseconds and confirm the operator, processing locations, target, payer, credential version and members. The example makes no claim about current infrastructure. Never put a URL or key in a preset.

```json
[{
  "id": "ionos-ask",
  "providerName": "mistralai/Mistral-Small-24B-Instruct",
  "modelRevision": "2025-06-25",
  "operator": "ionos",
  "locations": ["DE"],
  "expiresAt": 1,
  "template": {
    "deployment": "staging",
    "target": "off-east",
    "provider": "ionos",
    "protocol": "chat-completions",
    "runtime": "direct",
    "model": "mistral-small-24b",
    "settings": { "maxOutputTokens": 2048 },
    "audience": "engine-team",
    "account": "off-ionos",
    "accountLabel": "OFF shared pilot",
    "members": ["off-contributor"],
    "credentialRef": "workbench-ionos-key",
    "credentialVersion": "v1"
  }
}]
```

Once the isolated staging host is approved, confirm `agentExecution` and `workbenchAssistant` name the same staging target. Use the [installation opt-in](workbench-installed.md#enable-and-check) with provider `ionos`, current project generation and exact member list. Keep contributor access held. As an `admin.users` operator, open **Admin → Models**, create a separate deployment (here `off-ionos-east`) and save the draft. Review the model, account, destination and three-question preview. Saving or inspecting a draft performs no model call.

## Live evidence checklist for AC-5

**Stop here until separately authorised.** The following compatibility test can spend money. The request is for the fixed synthetic suite only. A live Workbench question after onboarding requires its own approval.

- [ ] Record written approval, operator, spending limit verified with the payer, target, deployment ID, draft revision, model name and revision, settings, recipient, credential version and UTC start. Use only the approved isolated staging installation and `engine-team` audience.
- [ ] In **Review test**, verify the [fixed selection, questions and two guides](../runner/workbench-pilot-input.ts) and the maximum **12 model calls**. Confirm charges and run once. Check the endpoint criterion from `ends`, the follow-up about disconnected loops from `coverage` and the search for `match` citing both guides. The [exercise](../runner/workbench-release-pilot.ts) checks host reads, reopened passage revisions and byte ranges, observed operations and an unchanged draft.
- [ ] Open **Revision and evidence** in Admin. Compare the results with the Ask portion of [#292](https://github.com/thorsten-reitz/software-factory/issues/292). Record UTC finish, outcomes, measured input and output tokens, confirmed sends, provider usage reconciliation, reviewer, expiry and the protected test reference. Identify suite `ionos-ask/v1`, mode `live`, destination `ionos-chat`, tested Ask and unavailable Edit. Retain references privately without keys, raw prompts, excerpts or provider responses. The temporary synthetic workspace is removed.
- [ ] On failure or interruption leave the draft inactive. Inspect the same request, witness and provider records. Unknown usage stays unknown. Never repeat an uncertain request automatically. Require fresh approval for a new test. Simulated results (`mode: "test"`) and [#233](https://github.com/thorsten-reitz/software-factory/issues/233) Anthropic evidence cannot qualify IONOS.
- [ ] Only after successful live review choose **Activate tested revision** for that exact draft. Capture the activation reference separately. Activation alone gives no user access. Edit remains unavailable pending an independent test of offsets, exact replacements, acceptance, rejection and undo on the exact revision and explicit capability enablement.

## Bind the payer and authorise the issue

Use the [offline assistant check helper](workbench-registration.md#check-the-candidate-offline) with **only** `LoadCredentialEncrypted=workbench-ionos-key` in place of its Anthropic binding. Keep `PrivateNetwork=yes`, the protected paths and the same host configuration. Run [scripts/workbench-candidate.ts](../scripts/workbench-candidate.ts) through that helper. The three inspections below perform no measurement. Keep results private. Stop on rejected entries, a missing target or a nonzero exit.

1. Run `assistant_check --account-targets` after activation. Copy the matching target's `id`, `label`, `version`, `deploymentId`, `registration`, `deployment`, `target`, `provider`, `model`, `destination` and `audience` unchanged into the shared grant. The opaque version and **base** registration are distinct. Never derive either from the key.
2. Obtain payer and project approval for the exact repository, complete set of linked projects, lowercase members and validity window. Use a linked project or the active workspace organisation as owner. IONOS rejects personal grants and unattended mandates. The [funding check](../runner/inference-funding.ts) requires the shared grant even with the optional Anthropic vault service (`admin.inferenceCredentials`) off. A missing, expired, revoked or exhausted grant leaves no IONOS offer.

This **expired** `inference-accounts.json` example uses two different placeholder digests. Use the actual target and reviewed times before onboarding. Preserve any unrelated [accounts](inference-accounts.md).

```json
{
  "version": 1,
  "personalKeysAllowed": [],
  "accounts": [{
    "id": "off-ionos",
    "label": "OFF shared pilot",
    "owner": { "kind": "project", "id": "off-engine" },
    "version": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "repo": "off-demo/engine",
    "projects": ["off-engine"],
    "members": ["off-contributor"],
    "mandates": [],
    "deploymentId": "off-ionos-east",
    "registration": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "deployment": "staging",
    "target": "off-east",
    "provider": "ionos",
    "model": "mistral-small-24b",
    "destination": "ionos-chat",
    "audience": "engine-team",
    "validFrom": 1,
    "expiresAt": 2,
    "revoked": false,
    "exhausted": false
  }]
}
```

3. Run `assistant_check --active`. Copy the complete **funded** summary from `registrations` into the saved issue's `profiles.json` entry. Check the owner type, project scope, expiry and base registration in its funding summary. Run `assistant_check --eligibility` and review the matching funded Ask target. For applicable restrictions supply [complete deployment facts](deployment-facts.md). Strict EU requires proven EU processing and operator controls including onward services. Managed IONOS does not satisfy Self-hosted. Combining the two requires both. Every contributing scope narrows the decision, including sources used through tools, summaries or earlier answers.
4. Follow the [installed owner procedure](workbench-installed-authority.md) for `FOSS-ASSISTANT:2`. Require `FOSS:1` for every linked project. Each project's authenticated owner must inspect the exact profile, pass access review and adopt disclosure. Verify the ACL digest, actor, saved issue revision, source pins, permissions, expiry and budgets. In the example, each source's handling must permit `ionos-chat` and `engine-team`. No previous Anthropic approval carries over.
5. Keep the [FOSS pilot](foss-assistance.md) limited to pinned public or synthetic sources in the same repository and project, with no watched or managed inputs. Only the contributor's own question and selected saved text have the free-input exception. Scan the composed bytes including tool results and prior turns. A finding or unavailable scanner holds the send. Keep customer and confidential information out, including text typed by hand. Enforce the profile's turn, tool, byte, time and token limits independently of provider spending limits.
6. Check **Admin → System** and sign in as the intended contributor. Verify the Ask offer and citation scope without submitting. Check a denied user sees no private choice. A change to access, sources, deployment, payer or eligibility must hold the next affected operation, including resume. Preserve the draft, reconcile previous sends and start a freshly approved session for a changed route. Never substitute a provider.

## Withdraw or roll back

Deactivate the deployment in Admin and revoke its payer grant or owner approval as appropriate. For an emergency set `workbenchAssistant.enabled` false first, then stop the service. Reconcile pending work and preserve the witness, decisions, checkpoints and usage before changing files. For rotation replace the encrypted key, increment `credentialVersion`, restart the assistant and repeat qualification, activation, grant review, eligibility and adoption.

For rollback to Anthropic follow [credential rollback](ionos-installation.md#roll-back) and [deployment recovery](model-deployments.md#failures-recovery-and-rollback). Restore the original systemd binding, provider, approved presets, profiles and grants only after checking current evidence and withdrawals. Requalify changed registrations. Older code must never reopen restricted or withdrawn work. Leave Claude-free engineering disabled unless separately provisioned. Verify local editing, provider choice and engineering status before resuming.

## Reproduce offline

Run from the repository root with Node 24 and local Git. The fixtures use synthetic data, controlled receivers and isolated temporary storage. Linux Chrome exercises actual keyboard and pointer input. Other hosts run the portable script checks.

```sh
node --test runner/ionos-*.test.ts runner/inference-consent-browser.test.ts \
  runner/model-deployments-browser.test.ts admin/workspace-assistant-view-tests.ts \
  runner/deployment-offers.test.ts runner/inference-funding.test.ts \
  runner/workbench-installation.test.ts runner/workbench-routing.test.ts
```

| [#130](https://github.com/thorsten-reitz/software-factory/issues/130#shared-acceptance-criteria-for-every-slice) | Evidence and boundaries |
| --- | --- |
| D1 | [Workbench](../runner/inference-consent-browser.test.ts) checks English and German, light and navy, keyboard and pointer at 200% with reduced motion. [Portable controls](../admin/workspace-assistant-view-tests.ts) check prompt separation, local edits and denied submissions. |
| D2 | [Adapter checks](../runner/ionos-model.test.ts) cover AC-1 and AC-2, screened bytes, tool history, malformed replies, refusal, no fallback and lost replies. [Installation](../runner/ionos-installation.test.ts) starts with no qualified model. |
| D3 | [Deployment tests](../runner/ionos-deployments.test.ts) and [offer checks](../runner/deployment-offers.test.ts) cover AC-3, account and project scope, action checks, withdrawal and changed authority. |
| D4 | [Measurement](../runner/ionos-measure.test.ts) and [Admin](../runner/model-deployments-browser.test.ts) separate simulated and live evidence. Inspect actor, scope, policy revision, time and evidence reference privately. |
| D5 | AC-4 covers [startup](ionos-installation.md), the request-only console, unchanged eligible Legacy routes and Anthropic compatibility. Rehearse withdrawal and rollback before enabling a new route. |
| D6 | AC-5 remains open until the live checklist is complete. Record the reviewed change and protected evidence references on [#301](https://github.com/thorsten-reitz/software-factory/issues/301). Edit qualification, engineering integration and production deployment are outside this Ask-only pilot. |
