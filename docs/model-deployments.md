# Manage Workbench deployments in Admin

For organisation, project and personal API keys, use the optional [inference account rollout](inference-rollout.md). The Admin editor continues to manage deployment revisions without access to these keys.

For Strict EU, Self-hosted and scope-specific allowlists, follow the [deployment eligibility procedure](deployment-eligibility.md). Activation alone cannot satisfy a deployment restriction.

[PROJ-76 / #299](https://github.com/thorsten-reitz/software-factory/issues/299) extends the [installed assistant](workbench-installed.md). Use **Admin → Models** to change a deployment while other sessions keep working. The deployment ID stays stable. Every saved draft has its own revision. A model name alone never selects a destination or paying account.

## Prepare the host

1. Upgrade with assistance off and take the [offline recovery point](workbench-installed.md#back-up-and-verify). Verify the action witness. Preserve the private model list, issue profiles and owner identities. Deploy the matching admin and assistant code together. The assistant remains optional. No change to the engineering runner, Legacy routing, unit, service user or credentials is needed.
2. On a new installation prepare the private directory and encrypted assistant credential as described in [registration](workbench-registration.md). Use empty JSON arrays for `models.json` and `profiles.json` until reviewed. Preserve existing files on an upgrade. Existing unambiguous qualified entries appear as active and provide derived presets under `installed:`. They retain their exact #292 approval identities.
3. To offer a new choice, review one entry per eligible model and destination in the optional `/etc/software-factory/assistant/model-presets.json`. Replace the list atomically as root, mode 0600, in the private directory. Use a maximum of 64 presets and 512 KiB. The example is deliberately expired. Verify the real model revision, operator, processing locations, staging host, account and credential version, audience, members, limit and expiry in Unix milliseconds before use.

```json
[
  {
    "id": "pilot-messages",
    "providerName": "anthropic/messages",
    "operator": "anthropic",
    "locations": ["unspecified"],
    "modelRevision": "reviewed-revision",
    "expiresAt": 1,
    "template": {
      "deployment": "staging",
      "target": "off-east",
      "provider": "anthropic",
      "protocol": "messages",
      "runtime": "direct",
      "model": "claude-haiku-5-5",
      "settings": { "maxOutputTokens": 2048, "thinking": "disabled", "effort": "low" },
      "audience": "engine-team",
      "account": "off-pilot",
      "accountLabel": "OFF pilot",
      "members": ["off-contributor"],
      "credentialRef": "workbench-api-key",
      "credentialVersion": "v1"
    }
  }
]
```

The template maps the external provider name to a reviewed [catalogue identifier](security-catalogue.md#restrict-a-model). The template's `provider` and exact `model` form the policy pair. The adapter pins the actual receiver, protocol, options, encoding and limits. A URL in the file or browser is invalid. Use a distinct, informative account label for each payer. Metadata such as `unspecified` makes no claim about data residency. #302 owns those restrictions.

The example above and the four-turn test below use direct Anthropic Messages. For the separate IONOS Chat Completions pilot follow [Qualify cited Ask on IONOS](ionos-workbench.md). It uses a three-question test, a shared account and no edit capability. Live IONOS evidence is pending. Adding a name or discovering an endpoint cannot enable it.

## Review and activate

1. Start the assistant and sign in as a current `admin.users` operator. Open **Models**, choose **Create deployment** or **Edit as draft**, and select a reviewed preset. Check the target, payer, audience, output bound and effort. Use a distinct deployment ID for another receiver. Save and compare with the active revision. Opening, saving and refreshing are offline operations. A rejected draft leaves the current valid deployment intact.
2. **The compatibility test can spend money.** Obtain separate approval and verify the provider spending cap before enabling the matching staging installation and Workbench opt-in. Use only the approved synthetic exercise. Under **Review test**, check the displayed draft, prompts, two source excerpts, destination, account and limits. Confirm the charge explicitly, then run the test once. The service allows at most 16 model calls with 30 seconds and 65,536 bytes in each direction per call. Only the fixed staging audience `engine-team` qualifies. A test installation stays recording-only.
3. Inspect the two capability results, revision, expiry, actors, times and test reference. The four-turn exercise checks cited answers, controlled search and read, exact edits and witnessed usage. The Messages pilot requires both capabilities to pass. A failed or interrupted suite qualifies neither. The service retains the private result and evidence references and removes the temporary synthetic repositories. Use the [separate CLI procedure](workbench-registration.md#measure-only-after-separate-approval) when the full measurement workspace must be retained.
4. Choose **Activate tested revision** explicitly. Compare the revision with **Admin → System** after owner approval. Activation alone gives no project access. From the isolated assistant check unit run `assistant_check --active` using the [offline helper](workbench-registration.md#check-the-candidate-offline). Inspect the rejected count and use only the current summaries in [owner review](workbench-installed-authority.md). The original `--check FILE` ignores the Admin decisions. A changed registration requires fresh owner approval and a new authorised session.
5. **Deactivate** and confirm to block the next send, including a queued turn or follow-up. Already transmitted bytes cannot be withdrawn. No restart or release is needed. Other deployment IDs retain their approvals. With no other draft the editor offers the previous settings as an untested draft when still eligible. Recheck, test, activate and obtain approval again before reuse.

## Failures, recovery and rollback

- When the service is unavailable the operator can refresh. A 202 only acknowledges a queued request. After a lost reply, check the same request ID and the current revision. The UI reconciles the result before offering a retry. A restart never repeats a claimed measurement. Treat any interrupted test as potentially billed. Reconcile provider usage before authorising a fresh test.
- A concurrent edit, denied operator, expired proof, removed preset, changed account, key or receiver prevents the stale decision. Refresh and review the current choices. Resolve duplicate IDs in the private files. During key rotation follow the [credential procedure](workbench-registration.md#activate-or-change-the-list), increment the version and repeat qualification and approval. A service restart is required to reload a systemd credential.
- Keep the original list stable once a deployment is managed in Admin. An Admin activation or withdrawal supersedes that file entry. A conflicting replacement is held. A preset derived from the original file depends on its continued validity. Migrate to an independently reviewed preset before retiring the file entry.
- To revert one deployment, save the previous reviewed settings as a new draft and repeat test, activation and owner review. To roll back the software, disable assistance, stop the assistant, reconcile pending work and capture a fresh encrypted recovery point. Older code reads only `models.json`. Start with an empty list and remove withdrawn or superseded entries from any list restored for the older service. Check every remaining single-provider qualification and owner grant independently before enabling. Preserve the witness and decision history. Never reset the history to undo a withdrawal.

## Interfaces and verification

The [Admin API](../admin/model-deployments-api.ts) reads a safe projection over the private socket. The authenticated, origin-checked POST writes a signed [request](../runner/model-deployment-inbox.ts) under `model-deployment-requests` in the factory data directory. The assistant rechecks identity, installation, request, revision and adapter. It records the claim before measuring. The [registry](../runner/model-deployments.ts) stores decisions in [witnessed checkpoints](../runner/model-deployment-store.ts) with the last 256 results available for direct reconciliation. Older decisions remain in the private history. The protected backup covers these checkpoints and the optional preset file. Never copy the provider credential into either tree.

Run from the repository root with Node 24. Tests use synthetic receivers and need no live account.

```sh
node --test runner/model-deployment*.test.ts runner/workbench-registration.test.ts \
  runner/workbench-service.test.ts runner/workbench-installation.test.ts \
  runner/workbench-installed-host.test.ts runner/workbench-release-pilot.test.ts admin/main.test.ts
```

| Coverage | Reproducible checks |
| --- | --- |
| AC-1, AC-2, AC-4 to AC-7 · D2, D4, D5 | [Registry](../runner/model-deployments.test.ts) exercises two receivers, changed bindings, stale and lost replies, withdrawal, expiry and #292 compatibility. [Measurement](../runner/model-deployment-measure.test.ts) runs the real synthetic exercise against a recording adapter. |
| AC-3 to AC-6 · D2, D3 | [Operator and service tests](../runner/model-deployment-inbox.test.ts) cover denied access, signed requests, socket reads and withdrawal during a conversation. [Installed host](../runner/workbench-installed-host.test.ts) checks every linked project's separate approval. |
| AC-3 · D1, D2 | [Linux Chrome checks](../runner/model-deployments-browser.test.ts) exercise the Admin flow, stale edits, a missing activation response and denied access at 200% in English and German, light and navy, by keyboard and pointer. |
| D5, D6 | [Installation checks](../runner/workbench-installation.test.ts) verify upgrade isolation and protected recovery. No additional live provider, production activation, engineering run or #292 AC-8 staging evidence is part of this slice. |
