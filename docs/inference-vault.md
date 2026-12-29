# Provision the inference vault

Use this procedure only on an approved installation of the [credential service](inference-credentials.md). The [account policy](inference-accounts.md) separately grants spending authority. Keep the operator credential, GitHub, backups and native runtime sign-in separate. No provider call, live vault check or deployment is part of the offline test.

## Prepare a dedicated Infisical project

1. Choose a dedicated project and environment. Create empty folders `/personal` and `/shared`. Disable imports, automatic rotation and approval queues for service writes. The credential service must be the sole writer to `/personal`. The account custodian manages `/shared`.
2. Create a dedicated [Universal Auth identity](https://infisical.com/docs/documentation/platform/identities/universal-auth) for this environment. Grant it read access to secret metadata and values for both folders. Grant create, update and delete on `/personal` only. Prohibit access to all other credentials. A contributor needs no Infisical access. Keep the Infisical instance, its administrators and the installed root-managed service inside the trust boundary.
3. Use the host's sealed credential provisioning process to install `inference-infisical` for the [credential unit](../deploy/software-factory-inference-credentials.service) only. The decrypted systemd credential is a JSON object with two string fields, `clientId` and `clientSecret`. Do not use a shell argument, environment variable, factory config, project file or Admin form to deliver credentials. The unit uses `LoadCredentialEncrypted=` and reads only from its credential directory.
4. Prepare root-owned `/etc/software-factory/inference` and `/var/lib/software-factory-inference` directories with mode 0700. Keep both and the encrypted credentials outside the factory data and backup roots. Replace `/etc/software-factory/inference/infisical.json` atomically with a regular file, mode 0600. The HTTPS origin must directly serve the API. Redirects fail closed. This example has an intentionally unusable destination.

```json
{
  "url": "https://vault.invalid",
  "projectId": "replace-with-inference-project-id",
  "environment": "production"
}
```

The [adapter](../runner/inference-infisical.ts) uses the Infisical v4 [read](https://infisical.com/docs/api-reference/endpoints/secrets/read), [create](https://infisical.com/docs/api-reference/endpoints/secrets/create), [update](https://infisical.com/docs/api-reference/endpoints/secrets/update) and [delete](https://infisical.com/docs/api-reference/endpoints/secrets/delete) endpoints. Require responses with the exact project, environment, folder, name, resource ID, version counter, visibility flag and comment. Infisical's `shared` secret type identifies an ordinary project secret. Its `personal` type would select a machine identity override. The service instead isolates people using distinct owner-derived names in its private folder. No caller can pass a path, select another identity, follow an import or expand a reference.

## Obtain the reviewed version

**Personal key.** The contributor adds a direct Anthropic API key on [their credential page](inference-credentials.md) and shares only the displayed opaque version and authenticated login with the account reviewer. Validation checks the format and stored version. It cannot prove provider acceptance, ownership of a provider account or available credit. Reject subscription tokens and unrelated key formats. The only supported format here starts with `sk-ant-api03-`.

**Shared key.** Choose `organisation` or `project` and the reviewed `owner.id`. Derive the name offline from the installed checkout. The custodian provisions that one name in `/shared` through the approved secure Infisical workflow.

```sh
cd /opt/software-factory
/root/.bun/bin/bun run --no-env-file runner/inference-vault.ts --name project off-engine
```

After approval for a metadata read, run the helper in a restricted one-shot credential unit. Use the same owner kind and ID. This contacts Infisical and requests hidden values. It never contacts a model provider. Require status `active` before using the returned version.

```sh
systemd-run --quiet --wait --pipe --collect --unit=software-factory-inference-check \
  -p LoadCredentialEncrypted=inference-infisical -p UMask=0077 \
  -p ProtectSystem=strict -p NoNewPrivileges=yes -p LimitCORE=0 \
  -p ProtectHome=tmpfs -p BindReadOnlyPaths=/root/.bun/bin/bun -p CapabilityBoundingSet= \
  -p PrivateTmp=yes -p PrivateDevices=yes \
  -p "InaccessiblePaths=-/etc/software-factory/secrets.env -/etc/software-factory/credentials -/run/docker.sock" \
  -p "InaccessiblePaths=-/var/lib/software-factory -/etc/software-factory/github-personal.pem -/etc/software-factory/policy-reader.pem" \
  /root/.bun/bin/bun run --no-env-file /opt/software-factory/runner/inference-vault.ts --status project off-engine
```

A 64-character opaque version binds the service origin, location, owner name, resource ID and version counter. It contains no key material or key digest. A change behind the same label or a delete and recreate requires fresh account approval and a new submission. Only a dispatch that passes the separate authority checks can obtain the pinned key from the private channel. The service checks current metadata before reading the value and verifies the version and local holds again before release.

## Recover and roll back

The [vault](../runner/inference-vault.ts) keeps an append-only journal per owner in `/var/lib/software-factory-inference`. The folder name identifies the same opaque owner scope as in Infisical. Each claim records that scope, time, operation, request ID and expected version. Completion records the outcome and any new version. A non-secret operation marker in the Infisical comment enables recovery after a missing reply. Never edit that comment or reset the history to replay a request.

| Observed state | Action |
| --- | --- |
| Lost reply | Check status, including after restart. A matching operation marker and new version confirm a write. A missing secret confirms a pending deletion. Retries of a completed request return its outcome without another mutation. |
| Unavailable | Restore the service, machine credential and vault connectivity. Recheck status before attempting a new operation. No key is cached and there is no operator fallback. |
| Held or still pending | Withdraw the affected grant. Verify the Infisical audit log and pending writes against the private journal. Retry the status check after confirming the write. If it cannot be reconciled, revoke the provider key, stop the service and preserve the evidence. Only after ruling out delayed writes may an operator retire that secret and archive its entire journal outside the active directory. Require fresh enrolment and approval. |
| Exhausted | Reconcile spending with the provider and confirm new limits. Replace the personal key through self-service or rotate the shared key in Infisical. Review the new version and grants before a new submission. A restart or an edited label cannot clear the old version's hold. |
| Withdrawn or departing owner | Withdraw grants and workspace access, revoke the key in the service and retire it at the provider. Infisical history and provider revocation have their own retention and access rules. |

For rollback withdraw affected grants, stop new submissions and follow the [service shutdown procedure](inference-credentials.md). Preserve the journal, including exhaustion markers, alongside the corresponding Infisical state. After state loss or an inconsistent restore, keep grants disabled until keys are rotated, versions reviewed and new submissions approved. Never restore a shared or personal key into the operator credential slot.

Run `node --test runner/inference-vault.test.ts` with Node 24. The isolated double covers separate principals, current-version reads, manager errors, tampered replies, concurrent operations, exhaustion, lost acknowledgements, restart and marker scans. Browser interactions and provider error handling belong to the credential page and dispatch suites respectively.
