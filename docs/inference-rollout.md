# Enable separately billed Workbench submissions

[Issue #300](https://github.com/thorsten-reitz/software-factory/issues/300) adds optional billing grants to the [installed saved-issue assistant](workbench-installed.md). Leave `admin.inferenceCredentials` absent or false until the host, linked projects and payer are ready. The default installation neither provisions an account nor starts a service.

## What a contributor approves

Select **Live assistance** on a saved issue. Choose the paying account and check the owner type, linked projects, model, destination, audience, sources, expiry and limits. The displayed counters bound calls, source operations, bytes, tokens and time. They are not a price quote. A personal key requires checking the box for this question or edit. Changing the selection, prompt or account clears that approval. A changed offer or saved issue requires a refresh. The checkbox and key are never saved as preferences.

Each new submission has its own request ID. The request-only workspace checks the actor, origin, CSRF token and opaque offer and binds the personal confirmation to that ID. The worker checks the stored decision against the exact message, scope, limits and expiry. Its independently approved source and tool checks still apply. A checkpoint can resume only the same authorised work. Personal retries require fresh input and consent. Choose a new approved submission to use another payer. No label, assignment, scheduled job or handover carries a personal authorisation.

## Roll out on an approved host

1. Record the installed revision and current operator-only registrations. Drain work and take a [verified offline recovery point](workbench-installed.md#back-up-and-verify). Preserve the workspace map, grants, policy, owner decisions and action witness. Keep assistance off while changing the installation. Use the matching Admin, assistant and credential service versions. The existing engineering runner and Legacy jobs need no new credentials.
2. Review the [Infisical setup and operating boundary](inference-vault.md). Follow the [credential service setup](inference-credentials.md#operator-handoff) for the two encrypted credentials, unit, assistant drop-in, proxy and explicit flag. Keep the private policy file under the assistant directory. Start with `{"version":1,"personalKeysAllowed":[],"accounts":[]}` in a root-owned regular file named `inference-accounts.json`, mode 0600. Preserve an existing policy on upgrade. No secret value belongs in that file.
3. Confirm the HTTPS route reaches only the dedicated service. Verify that an unauthenticated request, a non-member and a forged login cannot read or change a key. Confirm the normal Admin and runner units have no new credential assignments. Confirm the Caddy mount sees only the management socket and the dispatch socket is inside its private runtime directory. Stop if any direct access bypasses authentication. Use test identities and synthetic data in isolation. Real enrolment, infrastructure changes and live provider qualification need separate authorisation.
4. Reuse a qualified, active [direct Messages deployment](model-deployments.md). Obtain the current base registration through `assistant_check --active` in the [isolated check unit](workbench-registration.md#check-the-candidate-offline). Provision only the approved [personal or shared version](inference-vault.md#obtain-the-reviewed-version) and apply the [account policy](inference-accounts.md). Each billing grant pins the base revision, receiver and key version. It never adds deployment members.
5. Run `assistant_check --active` again. A funded registration has its own catalogue revision, safe account label, owner type, projects, deadline and opaque version. Select only the intended registrations in the issue profile. Obtain [independent approval from every linked project](workbench-installed-authority.md). The original operator route remains available only if separately listed and approved. Its qualification covers the protocol and model capabilities. It does not establish that a separately billed key is accepted or has credit.
6. After approval restart the isolated assistant with its drop-in. Follow the [assistant activation checks](workbench-installed.md). Check the payer projection first, including a prohibited project. Remove a grant and refresh. The old offer must be unavailable. Keep real model calls, paid tests, publication and deployment outside the offline rehearsal.

## Check a charge or recover from a hold

A collected turn shows the original payer and the confirmed actions. Use the session reference and action witness to investigate an uncertain result before resubmitting. The private checkpoint binds the user, issue, task, approval, deployment ID, account ID and `attribution.funding` to the witnessed steps. The latter contains the opaque submission reference, owner type, consent decision, expiry and credential version. The operator usage projection remains aggregated. Treat the checkpoint as private work content.

The assistant requests a credential over a private, authenticated socket only at model dispatch. Each operation rechecks the approved account, actor and pinned destination. The service resolves only the pinned version and rechecks the grant after the vault read. The assistant then repeats the synchronous action checks before provider handoff. An unavailable service, changed version, timeout or revocation has no fallback. Local preview remains available. On a confirmed provider spending limit the assistant records a witnessed version hold and requests a vault hold. The local hold survives a missed acknowledgement.

- For an outage, restore the service and verify state before making a new submission. For an unknown delivery, reconcile the provider receipt and local witness first. Never infer failure from a lost reply.
- After rotation or exhaustion, reconcile the balance, obtain a fresh version and renew the grant and issue approval. A new version cannot resume the old authorisation. After departure remove membership and withdraw affected grants. Revoking factory access cannot recall an in-flight request or revoke the key at its provider.
- On an independent job, the resolver requires a matching mandate and separately authorised shared account. This release adds no unattended transport. The installed assistant socket rejects jobs. Native runtime sign-in and GitHub credentials remain outside this path.

## Roll back

Withdraw the new grants, stop new work and drain the assistant. Record unresolved operations. Follow the [proxy disable procedure](inference-credentials.md#operator-handoff), confirm the deny rule for old tabs and stop and disable the credential service. Stop the assistant, remove only its inference drop-in and reload systemd. Restore the reviewed operator-only profile and previous compatible release with assistance off. For versions predating this policy file, move it into protected offline custody outside the assistant registry before using the old backup command. Verify the witness and existing approvals before resuming operator-only work.

Preserve the owner journals and credential versions separately. The offline factory recovery point binds and includes the validated billing policy and private checkpoints. It excludes the vault, channel secret, key-management journal and bootstrap identity. Restoring an archive grants no new authority. Keep changed or unreconciled versions held and never roll back a revocation.

## Reproduce the acceptance checks

Run from the checkout with Node 24. Linux with Chrome and the repository CI prerequisites exercises the browser and proxy cases.

```sh
node --test runner/inference-*.test.ts runner/workbench-installation.test.ts \
  runner/workbench-installed-host.test.ts runner/workbench-registration.test.ts \
  runner/workbench-service.test.ts admin/main.test.ts
```

| Coverage | Evidence |
| --- | --- |
| AC-1, AC-5, AC-6 and D3 | [Resolver](../runner/inference-accounts.test.ts) checks linked projects, principals, scope, withdrawal, destination and delegated mandates. |
| AC-2 and D1–D3 | [Workbench controls](../runner/inference-consent-browser.test.ts) and [enrolment](../runner/inference-credentials-browser.test.ts) cover keyboard, pointer, English, German, light, navy and enlarged text. Secret entry and approval intentionally reset on refresh. |
| AC-3, AC-4 and D2–D4 | [HTTP boundary](../runner/inference-credentials.test.ts) and [isolated Infisical double](../runner/inference-vault.test.ts) cover stale and duplicate operations, lost responses, membership, storage isolation and redaction. |
| AC-2, AC-4, AC-5 and D4–D6 | [Installed worker and private channel](../runner/inference-funding.test.ts) exercise dispatch, receipt verification, restart, key changes, exhaustion, lost acknowledgements, review and retry. [Recovery](../runner/workbench-installation.test.ts) checks the encrypted archive and credential exclusion. |

Production OAuth, actual Infisical and provider acceptance, live spend and deployment are deliberately outside these tests. There is no animation or new engineering runtime to qualify.
