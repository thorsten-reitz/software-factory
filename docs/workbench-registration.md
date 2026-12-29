# Qualify an installed Workbench model

For the operator workflow see [Admin > Models](model-deployments.md). This page covers the underlying single-provider file format and the separate CLI measurement. After an Admin activation or withdrawal use `assistant_check --active` for owner review. The `--check FILE` command inspects only that file.

The assistant starts with no offers. Installing the service, preparing a candidate and checking the registry make **no model calls**. This pilot uses the [Messages adapter](../runner/anthropic-model.ts) and its existing host-controlled search, read, citation and edit checks. It has one operator-managed credential. Do not set a Workbench API key in the shell, factory config, runner environment or admin.

## Prepare one private candidate

Store a single JSON object in `/etc/software-factory/assistant/candidate.json`. The example below is unqualified. Use a root-owned directory with mode 0700 and regular, unlinked files with mode 0600. Set the exact staging installation target, deployment ID, account reference, account label, allowed GitHub logins and credential version. Check the funding account against the account that owns the credential.

```json
{
  "deploymentId": "pilot-haiku-55",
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
```

The adapter fixes the HTTPS endpoint, protocol version, prompts and response schemas. Each call has a 30 second timeout and a 65,536 byte cap in each direction. Session limits apply independently. Output limits are integers from 1 to 4096 tokens.

| Exact model | Accepted settings in this pilot |
| --- | --- |
| `claude-haiku-5-5` | `maxOutputTokens`, `thinking: "disabled"` and one of `low`, `medium`, `high` for `effort` |
| `claude-haiku-4-5-20251001` | `maxOutputTokens` only |

[Haiku 5.5 defaults to adaptive thinking](https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide). Thinking consumes the output allowance and can require returning signed blocks in tool history. This pilot explicitly disables it and restricts [effort](https://platform.claude.com/docs/en/build-with-claude/effort) accordingly. Each model and setting needs its own measurement. The previous 4.5 rehearsal cannot qualify 5.5.

## Check the candidate offline

Run the [candidate command](../scripts/workbench-candidate.ts) only as a one-shot instance of the assistant on the isolated host. Use the same [encrypted systemd credential](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#LoadCredential=) as the running unit. Keep the credential store outside backups. Never use a pipeline, browser, chat or job to supply the key. The following example assumes an approved installation and a private measurement directory outside the factory data tree. A preflight does not need a network connection.

```sh
dir=/etc/software-factory/assistant
probe=/opt/software-factory/scripts/workbench-candidate.ts
assistant_check() {
  systemd-run --quiet --wait --pipe --collect --unit=software-factory-assistant-check \
    -p LoadCredentialEncrypted=workbench-api-key -p UMask=0077 \
    -p PrivateNetwork=yes -p ProtectSystem=strict -p NoNewPrivileges=yes -p LimitCORE=0 \
    -p ProtectHome=tmpfs -p BindReadOnlyPaths=/root/.bun/bin/bun -p CapabilityBoundingSet= \
    -p "InaccessiblePaths=-/etc/software-factory/secrets.env -/etc/software-factory/credentials -/run/docker.sock" \
    -p "InaccessiblePaths=/var/lib/software-factory/run-tokens -/etc/software-factory/github-personal.pem -/etc/software-factory/policy-reader.pem" \
    /root/.bun/bin/bun run --no-env-file "$probe" "$@"
}
assistant_check --fingerprint "$dir/candidate.json"
```

Record the candidate fingerprint. It covers the complete deployment, account, credential reference, version and private digest, actual destination, encoding, answer rules and tools. It does not grant access.

## Measure only after separate approval

**This step sends synthetic data and spends provider credit.** First obtain explicit approval for the isolated server, synthetic measurement, exact candidate, credential and spend. Set and verify the provider's account or workspace spending limit. This command cannot activate a registration. Keep it separate from the installed-service AC-8 exercise.

Use a fresh marker in a private directory with space for the evidence. The staging target in `agentExecution` must match the candidate. Only the synthetic `engine-team` audience is supported for this exercise. Keep the process's temporary directory on persistent storage so a lost reply can be investigated.

```sh
evidence=/var/lib/software-factory-assistant-measurement
candidate='<reviewed fingerprint>'
systemd-run --quiet --wait --pipe --collect --unit=software-factory-assistant-measure \
  -p LoadCredentialEncrypted=workbench-api-key -p UMask=0077 \
  -p ProtectSystem=strict -p NoNewPrivileges=yes -p LimitCORE=0 -p "ReadWritePaths=$evidence" \
  -p ProtectHome=tmpfs -p BindReadOnlyPaths=/root/.bun/bin/bun -p CapabilityBoundingSet= \
  -p "InaccessiblePaths=-/etc/software-factory/secrets.env -/etc/software-factory/credentials -/run/docker.sock" \
  -p "InaccessiblePaths=/var/lib/software-factory/run-tokens -/etc/software-factory/github-personal.pem -/etc/software-factory/policy-reader.pem" \
  --setenv="TMPDIR=$evidence" --setenv=FACTORY_CONFIG=/etc/software-factory/config.json \
  /root/.bun/bin/bun run --no-env-file "$probe" --measure-staging "$dir/candidate.json" "$candidate" "$evidence/run-01.json"
```

The [fixed four-question rehearsal](../runner/workbench-release-pilot.ts) checks three cited answers, local reads and search, then two exact edit suggestions, acceptance and rejection. It allows at most 16 model calls. It uses disposable local Git objects and no remote repository. Keep the marker, the data directory named in it, the adjacent witness, the call count and the returned `measurement` together. Compare the requests, input and output tokens with the provider report. Check latency, truncation, citations and suggested edits. If the run fails, preserve the marker and reconcile any partial spend before seeking approval for another run. Never reuse a marker.

## Activate or change the list

1. After review, copy the complete `measurement` into the candidate as `qualification`. Add `reviewer` (the reviewing operator's GitHub login) and `expiresAt` (the absolute expiry in Unix milliseconds) inside it. Preserve the measured fields, including the proof bound to the credential. Keep this material private.
2. Prepare `models.next.json` in the same directory as a JSON array of up to eight such objects, with distinct deployment IDs. Check it with `assistant_check --check "$dir/models.next.json"`. Investigate a nonzero exit. The command reports rejected entries and only the safe summaries of valid ones.
3. Use the returned `registrations` in the [saved-issue owner review](workbench-installed-authority.md). A qualification alone permits no project work.
4. Atomically rename the reviewed file to `models.json`. Check it again with `assistant_check --check "$dir/models.json"`, then compare the service status and the signed-in contributor's eligible choices. Adding a different ID preserves independent sessions. Changing a registration or removing it prevents further use of that revision. A new choice needs a new authorised session with explicitly reviewed context.

The service reopens the private list and credential before sending. One malformed entry leaves other valid IDs available. Duplicate valid IDs are withheld together. An unreadable list, missing key, missing test result or changed key can never start a call. A malformed whole file withholds the entire list. Publish the change with a single atomic rename.

To rotate the key, disable assistance, drain and reconcile active requests and stop only the assistant. Rotate the encrypted credential, increment `credentialVersion` and repeat the approval, measurement and owner review for each retained deployment. Restart the assistant to refresh its systemd credential. Verify that old offers fail. To roll back a list change, restore only independently valid and still authorised entries. Leave assistance disabled if the previous model, key or policy has been withdrawn.

## Diagnose a hold

[Anthropic spend limits](https://platform.claude.com/docs/en/api/rate-limits#spend-limits) can return a documented HTTP 400 organisation or workspace response, or a 429 with the [Messages API code](https://platform.claude.com/docs/en/api/http/beta/messages/create) `enforced_spend_limit_reached` or `contract_spend_limit_reached`. Ordinary throttling and malformed requests stay separate. The assistant retains the draft and never retries on its own. Review account capacity with the payer before considering a new session. The factory has no monthly budget ledger. Status reports witnessed token totals per model and counts calls with unknown usage separately.

Run `node --test runner/workbench-registration.test.ts` for offline checks. They include invalid settings, stale offers, credential changes, missing usage, provider caps, private attribution and the measurement command's default refusal. The tests confer no live qualification.
