# Restrict where Workbench and engineering can run

[Issue #302](https://github.com/thorsten-reitz/software-factory/issues/302) adds two independent, versioned restrictions. **Strict EU** checks EU processing and an EU operator, plus storage, jurisdiction and operational access. **Self-hosted** checks that the approved entity operates the service itself. Apply both to require both. Each test covers the model, runtime, tools and all onward services, including logs and telemetry. See the [evidence format and country rules](deployment-facts.md).

In the saved-issue Workbench, explicitly select an eligible offer before sending. Check the account and approved actions. Ask and Suggest edits may have different permissions. If no choice qualifies, keep editing or use local preview. A project owner can review the policy privately. The public explanation names no excluded deployment, project or reason for the conflict. A failed or withdrawn choice never selects a substitute. Personal accounts still need [explicit consent](inference-rollout.md).

## Prepare a reviewed policy

The host reads the current workspace map, [signed policy decisions](../runner/security-policy.ts), private source lineage, [active deployments](model-deployments.md) and account bindings. A project owner identifies the required controls. Record the approval through the existing change process and have the operator install the reviewed rules and evidence together. The trusted file is the authority for this additional restriction. Admin only writes requests. There is no endpoint for changing this policy.

The optional host configuration entry is independent of the assistant opt-in and enables no provider or worker.

```json
{
  "deploymentEligibility": {
    "version": 1,
    "file": "/etc/software-factory/deployment-eligibility.json"
  }
}
```

The following synthetic file deliberately holds matching work until facts are supplied. Substitute current workspace IDs. Use a private, regular, unlinked file up to 4 MiB with an absolute path, owned by the trusted host administrator and mode 0600 or stricter on Linux. Replace it atomically. Keep private files out of repositories and job mounts.

```json
{
  "version": 1,
  "rules": [
    { "level": "offering", "id": "roads", "profiles": ["strict-eu/v1"] },
    { "level": "project", "id": "engine", "profiles": ["self-hosted/v1"],
      "selfOperator": "factory-ops", "allowedDeployments": ["example-de", "example-recording"] },
    { "level": "source", "id": "reference-set", "profiles": [],
      "allowedAccounts": ["project-pilot"], "allowedOperations": ["ask"] }
  ],
  "facts": []
}
```

Every applicable rule narrows the same candidate. In this example an engine task in roads needs both profiles. If it also uses the reference set, only Ask on the project account remains possible. Selecting a primary offering or a preferred model changes none of these checks.

| Level | Trusted identifier |
| --- | --- |
| `organisation` | Active workspace organisation ID |
| `offering` | Any offering of any linked project, including secondary offerings |
| `project` | Every project sharing a contributing repository |
| `work-item` | [policyWorkItem(repo, type, key)](../runner/security-work-item.ts) using `issue` and its number, `specification` and its work number, or `file` and the trusted source ID |
| `source` | A private rule alias assigned on the reviewed source as `handling.deploymentRules`, for example `["reference-set"]` |

Use `selfOperator` exactly when the rule requires `self-hosted/v1`. Optional `allowedDeployments`, `allowedRuntimes`, `allowedAccounts` and `allowedOperations` are allowlists. Omission adds no restriction. An empty list blocks every candidate. Operations are `ask`, `edit` and `engineering`. A rule requires at least one profile or allowlist. Even an account-only restriction requires reviewed facts. The service rejects unknown profiles, missing referenced source rules, unresolved workspace selectors and malformed or unreadable configuration.

[Provenance](../runner/security-provenance.ts) unions the source rules of every contributor through excerpts, summaries, redactions, tool output, prior answers and prompts. Removing a visible attachment cannot remove its ancestry. The installed pilot checks the whole reviewed inventory up front. It still rejects watched and cross-repository inputs. A missing trusted inventory holds protected work. Use file rules for individual pinned origins and source rules for restrictions that must travel with derived material.

## Roll out safely

1. Keep assistance off, pause affected jobs and drain existing work. Preserve the last reviewed files, workspace binding, action history, witness, decisions, reservations and checkpoints. Upgrade matching Admin, assistant and runner builds together. With the entry absent and no source rule references, existing host approvals retain their identities.
2. Inspect the private active registrations offline in the assistant's existing protected environment with `bun scripts/workbench-candidate.ts --eligibility`. This reads local registrations and emits target aliases and revision digests. It performs no measurement. Never publish this output. Review the exact target for each operation and account. The active preset's declared operator and processing countries must agree with reviewed facts. Attach exactly one [complete evidence record](deployment-facts.md) per approved target. Follow the independent [engineering procedure](engineering-eligibility.md) for the recorded coding runtime.
3. Review each linked project's policy, access, sources and owner decisions again. Re-adopt any changed source inventory. Retain the [FOSS pilot](foss-assistance.md) limits on public or synthetic inputs, screening, exact releases, recipients, grants, budgets and human review. Eligibility grants no permission to use internal, sensitive, customer or unclassified material. That would require separate managed-source authorisation across every contributing project, including classification, exact payload and purpose, recipient, account, retention and onward handling, evidence of applicable controls, independent approvals and a reviewed adapter enforcing them.
4. Rehearse locally using the fixtures below. Check the empty intersection, then provide approved evidence and select a fresh offer. Change a review while a claim is outstanding and before resume. Verify zero delivery, no account substitution and intact drafts. Only a confirmed outcome counts. Any live qualification, credentials, spending, publication or rollout needs separate approval.
5. Keep the private review versions for the life of the corresponding records. The [resolver](../runner/deployment-eligibility.ts) fingerprints the applicable rules, exact reviewed facts, scopes and policy revisions. Workbench binds this to the offer, source plan, action receipt through the session digest, and checkpoint. A changed decision invalidates previous authority even if the new review also passes. Check the protected history for the actor, time, request, scope, policy and evidence references. Inspect the restricted records privately when reconciling an uncertain result.

Legacy cannot prove its dependencies. A matching organisation, offering or project rule holds Legacy for affected repositories. Item and source rules hold all Legacy routes because they lack a reliable inventory. The manual improvement archive can include detached repositories and stays disabled whenever this configuration is present. Pre-issue drafts have no reviewed deployment in this pilot. Local editing remains available.

## Roll back

Disable assistance, pause affected engineering and stop intake before restoring any files. Preserve outstanding claims and receipts. Reconcile uncertain effects by observation and never replay them. Restore a compatible reviewed policy, evidence and registration set, then repeat the offline checks and review fresh offers. If reverting to code without these checks, keep restricted work disabled, including Legacy. Deleting the configuration or turning off policy enforcement is unsafe as a recovery mechanism. No data migration or credential change is required.

## Reproduce the checks

Run from the repository root with Node 24 and local Git. The tests use synthetic facts, in-memory recordings and a local credential double.

```sh
node --test --test-name-pattern='#302' runner/deployment-*.test.ts runner/engineering-eligibility.test.ts runner/model-deployments.test.ts runner/inference-funding.test.ts runner/workbench-installed-host.test.ts runner/security-actions.test.ts
node --test admin/main.test.ts runner/inference-consent-browser.test.ts
```

| Coverage | Evidence |
| --- | --- |
| AC-1 and AC-4 | [Synthetic profile matrix](../runner/deployment-facts.test.ts) and [preset binding](../runner/model-deployments.test.ts) cover processing, operator, self-hosting, unknowns, expiry and downstream dependencies. |
| AC-2, D3 | [Scope and provenance tests](../runner/deployment-eligibility.test.ts) cover conflicting projects, signed allowlists, derived content and forged targets. |
| AC-3, D1–D4 | [Request boundary](../runner/deployment-offers.test.ts), [installed worker](../runner/workbench-installed-host.test.ts) and [account checks](../runner/inference-funding.test.ts) cover denied and stale choices, interrupted work, changed evidence under claim and no fallback. [Linux Chromium](../runner/inference-consent-browser.test.ts) exercises English and German at 200% zoom, keyboard on navy and pointer on light. Existing local loading, focus, reduced-motion and draft recovery controls remain in use. |
| AC-5, D5–D6 | [Engineering tests](../runner/engineering-eligibility.test.ts) check handover, pickup, checkout and actual recording dependencies. The installed tests reject internal, customer and unknown classifications. No live endpoint, customer contract, production migration or new Admin write path is exercised. |
