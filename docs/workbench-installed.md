# Run the saved-issue Workbench assistant

[#292](https://github.com/thorsten-reitz/software-factory/issues/292) connects the [routing gate](workbench-routing.md), [FOSS decisions](foss-assistance.md), [pinned sources](workbench-sources.md), [model adapter](workbench-model.md), [conversation inbox](workbench-conversation.md) and [recovery](workbench-recovery.md). Start with assistance off. No installation, upgrade, reboot or ordinary factory restart opts in a project. The following procedures are for an independently approved, isolated staging installation.

The [admin](../admin/workspace-installed.ts) reads actor-scoped capabilities and reviewer tasks over a private Unix socket. It writes requests to the existing protected inbox. The [assistant service](../runner/workbench-service.ts) alone claims work and can send to the approved provider. It rechecks the actual bytes and records outcomes. The engineering runner has no dependency on the assistant. A conversation cannot create an issue, write to GitHub, build or publish. Keep independently submitted Legacy work on its existing gate.

The setup below describes the original Anthropic pilot. For the separate [IONOS cited Ask pilot](ionos-workbench.md), use the same disabled installation and follow its own credential, qualification, shared payer and owner review steps. Live IONOS qualification remains pending.

For personal request history, monthly project and offering totals and offline statement reconciliation, see [Model usage and direct costs](workbench-usage.md).

## Install disabled

1. Confirm that `workbenchAssistant` is absent or has `"enabled": false` in `/etc/software-factory/config.json`. Record `sudo factory-admin workspace routes` and the previously installed release. Preserve the workspace map, policy settings, mandates and engineering credentials. A `test` deployment is recording-only and holds Legacy across the host.
2. On the standard root-managed installation, confirm Bun supports `--no-env-file`, systemd supports encrypted credentials and the data and witness paths match [the unit](../deploy/software-factory-assistant.service). Follow [protected action history](action-history.md#install-or-upgrade) to provision the independent witness. Check that `/var/lib/software-factory` and the separately mounted `/var/lib/software-factory.action-witness` are root-owned directories with mode 0700. The default jobs directory setup can leave its parent at 0755. Secure both roots before starting writers or capturing a backup.
3. From the checkout as the service account, run `/root/.bun/bin/bun run --no-env-file scripts/action-history.ts init` **only on a fresh, empty installation** with the witness mounted and empty. Expect `empty` at sequence zero. On an existing host run **verify only**. Investigate any missing history and never initialise over old state.
4. Check the active workspace, adopted FOSS policy for every linked project and a saved issue. Run `/root/.bun/bin/bun run --no-env-file scripts/action-history.ts verify`. Require verified or pruned history with no pending or overdue work before enabling. Install the optional assistant unit and [admin drop-in](../deploy/workbench-issue-reader.conf) as root. There is no enable target. The runner, admin and normal backup units do not start the assistant.
5. Check that no other admin drop-in assigns a runtime directory. Keep engineering keys under the masked credentials directory or mask their actual paths with additional `InaccessiblePaths=` directives on the assistant and measurement units. The unit masks the example App keys and the engineering token directory. Prepare that directory before starting jobs. Schedule one admin restart for the reader while assistance is still disabled. Leave the runner and its [original checks collector](original-checks.md) running.

```sh
cd /opt/software-factory
install -o root -g root -m 0644 deploy/software-factory-assistant.service /etc/systemd/system/
install -d -o root -g root -m 0700 /etc/software-factory/assistant
install -d -o root -g root -m 0700 /var/lib/software-factory/run-tokens
install -d -o root -g root -m 0755 /etc/systemd/system/software-factory-admin.service.d
install -o root -g root -m 0644 deploy/workbench-issue-reader.conf /etc/systemd/system/software-factory-admin.service.d/
systemctl daemon-reload
systemctl restart software-factory-admin.service
test -S /run/software-factory-admin/workbench-issue.sock
systemctl is-active software-factory-assistant.service
```

Expect `inactive` (nonzero exit). Confirm the editor works and the operator sees assistance off. The standard host trusts root and its installed code. The unit isolates credential delivery and process environments. It cannot protect against hostile root. Limit root, sudo and access to the checkout, service directories and socket accordingly.

The [private reader](../admin/workspace-issue-check.ts) reopens one issue through the existing admin GitHub connection before **each** model call. It checks the actor, workspace, repository and issue identities, the exact content revision and completion state. Only a yes or no crosses the socket. No prompts or source text go to the reader. A missing socket, incomplete read, timeout or mismatch holds the turn. Verify the reader after each admin upgrade. A model list change needs no service restart.

## Enable and check

For the [Admin model registry](model-deployments.md) start with empty lists, the reviewed presets and the approved staging opt-in. Qualify and activate the draft in Admin before preparing the issue profile. Keep contributor access held until the independent owner review below is complete.

1. Obtain separate approval for the host, model qualification and spend. The paying operator sets and verifies the applicable provider account or workspace spending limit first. Use the host's secure provisioning process for the encrypted systemd credential `workbench-api-key` in `/etc/credstore.encrypted/`. Keep the key out of factory config, arguments, environment files, registry, shell history, logs, data and backup roots. Only the assistant and its isolated qualification instance receive it. Never reuse an engineering credential.
2. Follow [qualification and registration](workbench-registration.md). The initial target is `claude-haiku-5-5` with thinking explicitly disabled. Rehearsal #233 cannot qualify it. This pilot uses only direct Anthropic Messages and an operator-owned account. Keep the list empty until measurement and review succeed.
3. Follow [saved-issue owner review](workbench-installed-authority.md) for the actor, versioned access snapshot, exact issue, classified public or synthetic pins, limits, expiry and model summaries. Use the operator-maintained snapshots only while current. Withdraw access as soon as it changes. Only the contributor's own saved draft can supply selected text. A credential scan can miss confidential information entered by hand. Review this residual risk with owners.
4. Compare the example below with the isolated host. Use the actual installation target, current generation and GitHub logins. Keep any existing mandates and policy switches intact. The matching `agentExecution` block shown here is an example for a new staging host. Apply the opt-in atomically only after approval.

```json
{
  "agentExecution": { "deployment": "staging", "target": "off-east", "mandates": [] },
  "workbenchAssistant": {
    "enabled": true, "provider": "anthropic", "deployment": "staging", "target": "off-east",
    "projects": [{
      "id": "off-engine", "generation": "11111111-1111-4111-8111-111111111111",
      "members": ["off-contributor"]
    }]
  }
}
```

5. Start only `systemctl start software-factory-assistant.service`. Check its state and `sudo factory-admin workspace routes`. Compare the engineering rows with the baseline. Check **Admin → System → Workbench assistant** and the authenticated operator's `/api/status` response. Inspect offered models and account labels, rejected entries, witnessed input and output tokens per model, unknown usage, currently held turns and the latest error seen by this process. Missing usage needs reconciliation. A fresh process can rediscover holds. The witness remains authoritative.
6. Through normal sign-in, open the saved issue and select **Live assistance**. Check the [project default and session choice](workbench-project-choice.md). Verify the deployment, operator, processing locations, account, audience, source revisions, selection, destination, remaining limits and confidentiality notice before sending. Refresh as a second user. No personal model preference is stored. These checks need no live question.

| If held | Check first |
| --- | --- |
| Off, recording or invalid | Opt-in, deployment, target, project generation and member list |
| Service unavailable | Check both units and the private sockets at `/run/software-factory-assistant/workbench.sock` and `/run/software-factory-admin/workbench-issue.sock`. Keep editing locally. |
| Changed issue | Check the reader socket, GitHub read access and the open issue's exact revision. Re-pin and obtain new owner approval for a changed issue. Check the witness before starting a new question. |
| Credential, registration or qualification | Encrypted credential name and version, list permissions, model settings, exact approval and expiry |
| Policy, access or stale offer | Map, ownership, grants, saved version, source pins and current approvals. Reopen the issue. |
| Content or scanner | Remove prohibited material. Restore the scanner before trying again. Never bypass a hold. |
| Spending limit | Leave the draft in place and contact the payer. Check provider usage before authorising any further call. |
| Usage unavailable | Check the witness and the private session directories. Preserve `agent-limits` alongside `workbench-sessions` after receipt pruning. Reconcile against the provider report before treating a missing total as settled. |

## Change, disable and recover

Accepted edits stay bound to the original approval. Before a planned change of payer, model or key, undo any accepted suggestions on drafts you intend to reuse with another registration. Once that approval is withdrawn, the pilot withholds the old turn and blocks reuse of its accepted text. Local editing remains available. Never delay an emergency revocation to finish this step.

- **Change the list.** Validate a separate `models.next.json`, review each new exact revision and update owner approvals. Atomically replace `models.json`. Refresh status and signed-in views. Remove a model and confirm that its existing session cannot send again. Independent valid entries remain usable without a restart.
- **Disable.** Set `workbenchAssistant.enabled` to `false` atomically. Stop just `software-factory-assistant.service` and verify it is inactive. The service drains on termination. Check the witness for operations already claimed. A transmitted request cannot be recalled. Confirm the UI reports off, local editing still works and the independent Legacy rows match. Keep the unit stopped across upgrades.
- **Rotate the key.** Disable first. Reconcile existing sends. Replace the encrypted credential, increment the version and repeat measurement, registration and owner review. Verify that the prior entry and offer are rejected even when the displayed model name is unchanged. Only then repeat enablement.
- **Recover.** Follow [the checkpoint procedure](workbench-recovery.md). A restart invalidates unclaimed requests. Explicitly resume only a verified checkpoint on the same valid registration. A changed model, deployment, setting or account needs fresh authority and an explicit selection of transferable text. A missing reply remains uncertain. Compare the independent connection record, witness and provider usage before deciding how to proceed. Never replay it automatically.

## Back up and verify

Use a separate maintenance window on the small staging host. Disable assistance, drain all ordinary jobs and fence manual writers. Stop the backup timer and wait for any backup to finish. Require inactive `software-factory`, `software-factory-admin`, `software-factory-assistant`, `software-factory-backup` and `software-factory-backup.timer`. These extra stops apply only to the offline snapshot.

The [offline command](../scripts/workbench-backup.ts) uses the existing signed, encrypted supervised recovery point. It captures the private data tree including session records, the separate witness and the registry. Keep only `models.json`, `profiles.json`, `owners.json` and optionally `candidate.json` in the private registry. Keep all three roots owner-only. A link, suspected secret, additional registry entry, changed snapshot or oversize input holds capture. Job archives alone cannot recover these records.

Use separately protected PEM paths in `FACTORY_ARCHIVE_SIGNING_KEY` and `FACTORY_ARCHIVE_RECIPIENT` for capture, then `FACTORY_ARCHIVE_IDENTITY` and `FACTORY_ARCHIVE_VERIFY_KEY` for verification. Use a fresh absolute archive path and an absent verification directory below a private parent, outside the captured roots. Store the printed reference and sequence independently.

```sh
cd /opt/software-factory
/root/.bun/bin/bun run --no-env-file scripts/workbench-backup.ts capture /secure/points/pilot-01.sfa
reference='<independently recorded reference>'
/root/.bun/bin/bun run --no-env-file scripts/workbench-backup.ts verify /secure/points/pilot-01.sfa "$reference" /secure/points/check-01
```

Require a verified **held** copy. Compare history, session counts and outstanding effects with the current witness and bindings. Verification cannot activate a copy or recover the key. Do not overwrite a newer witness or restore over live data. Resume only the previously active ordinary services and timer. Leave assistance off pending a separate decision.

## Upgrade and roll back

Before upgrading from v0.6.2, record the routes, disable assistance, drain work and take the applicable verified recovery point. Keep legacy data and witness intact. Use the normal reviewed release process. Compare routes, editor, operator status and ordinary job eligibility before considering the optional unit. No model or policy is activated by migration.

For rollback, disable and stop the assistant first. Reconcile all outstanding claims and preserve the current data, witness and approvals. Restore the prior reviewed code and configuration with assistance absent or disabled. Remove only the pilot's `workbench-issue-reader.conf` drop-in, reload systemd and restart admin. Confirm the reader socket is gone. Keep the optional assistant unit stopped or masked. Do not ask older code to process live decisions. Recheck ordinary editing and independent Legacy eligibility. Reopen supervised work only on compatible code with verified current authority.

## Automated evidence

Run from the repository root with Node 24. Linux CI uses Chrome and the local HTTP receiver. The Windows fixture uses HTTP over a named pipe. All inputs and credentials are synthetic.

```sh
node --test runner/workbench-installation.test.ts runner/workbench-service.test.ts runner/workbench-issue-check.test.ts runner/workbench-installed*.test.ts runner/workbench-registration.test.ts runner/workbench-session-store.test.ts runner/workbench-release-upgrade.test.ts runner/action-history-verified.test.ts admin/main.test.ts
```

| Criteria | Reproducible checks |
| --- | --- |
| AC-1, AC-2, D2, D5 | [Installation](../runner/workbench-installation.test.ts) and [process tests](../runner/workbench-service.test.ts) cover separate admin, assistant and runner processes, stopped service, malformed settings, absent key, competing listeners, protected backup and independent Legacy eligibility. |
| AC-3, AC-4, D3, D4 | [Registration](../runner/workbench-registration.test.ts), [authority](../runner/workbench-installed-host.test.ts) and [issue reader](../runner/workbench-issue-check.test.ts) cover current access, exclusions, changes before pickup and between calls, owner decisions, scans, exact delivered bytes, usage and invalidation. |
| AC-5, D1 | [Browser](../runner/workbench-installed-browser.test.ts) and [admin](../admin/main.test.ts) exercise choices, disclosures, citations, follow-up, edits, acceptance, rejection and undo. Both English and German run at 200% text with pointer input in light mode and keyboard input in navy. |
| AC-6, D2–D4 | Process tests exercise independent review, revocation, stale requests, restarts, spend refusal, interrupted and unknown outcomes, verified resume and explicit transfer. |
| AC-7, D5, D6 | Installation, registration, process, [upgrade](../runner/workbench-release-upgrade.test.ts) and [history](../runner/action-history-verified.test.ts) tests cover the procedures above. At 1,000 witnessed receipts, 100 warm eligible Legacy gates averaged **1.372 ms per check** on Windows with Node 24.14.1. The diagnostic reports each new run. The file-read assertion guards #258 independently of machine speed. |

Repository-write, build, publication and deployment checks for the assistant do not apply because it has no such actions. Live provider behaviour, real sign-in, systemd isolation on the pilot host and an independent Legacy PR need separate staging evidence.

## AC-8 staging checklist — pending separate approval

- [ ] Obtain explicit approval for a new isolated host, provider account and spend, exact measurement, disposable repository, live exercise and Legacy PR publication. Verify the provider spending cap first. Keep the qualification run separate from AC-8 and CI.
- [ ] Record release, installation, map, policy and registration revisions, operator and owner decisions, account label, start time and baseline usage. Use only public or synthetic material. Verify unit isolation, effective credential mounts, logs, diagnostics, job environment and encrypted recovery point. Capture assistant-only outgoing connection times and destinations independently, without secrets or bodies.
- [ ] Check both private sockets and their parent permissions. Confirm the admin reader can resolve the approved issue through its own GitHub identity. Change the issue after submission but before pickup and verify zero provider connections. Refresh pins and approvals before proceeding.
- [ ] In this one installation use normal sign-in and the normal services. On a saved issue check the disclosure, ask, inspect an exact cited passage, follow up, request two edits, accept one, reject the other and undo. Verify the second account's narrower access. Check the saved draft and absence of assistant repository writes.
- [ ] Independently submit an eligible Legacy issue on the disposable repository. Follow it to a tested PR and record the PR and check references. Keep deployment and merge out of the exercise.
- [ ] Submit a prohibited synthetic selection. Record the refusal and compare the witnessed history and outbound connection window. Require zero provider sends.
- [ ] Cut only the assistant network during a send. Preserve the unresolved receipt. Restore connectivity, restart and observe through several polls. Prove no repeat from the witness and connection log. Demonstrate explicit recovery from a verified checkpoint separately if the lost reply cannot be reconciled.
- [ ] Compare calls and observed tokens by model to the provider report over the same account and time window. Identify unknowns, timing gaps and any differences. Keep private evidence protected. Record the result and disable assistance. Production activation requires a separate decision.
