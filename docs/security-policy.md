# Resolve security requirements for a workspace action

The [workspace service](../admin/workspace-security.ts) answers a read-only question. Given a repository, an optional work item and an action, which requirements apply, and is the evidence current? It uses the [active workspace map](workspace-map.md) and [pinned profiles](security-catalogue.md). It cannot grant access, approve a profile, send data or run a job.

See [Inspect security in the workspace](workspace-security.md) for the repository and item views, display rules and local OFF walkthrough.

## Choose a host policy

Set `securityProfiles` in the private host `config.json`. The following example is fictional.

```json
{
  "securityProfiles": {
    "mode": "foss",
    "requiredSources": { "example-org": "company-isms" },
    "publicDestinations": ["public-review"]
  }
}
```

| Host mode | Projects without a required source |
| --- | --- |
| `foss` (default) | Use the built-in FOSS profile. |
| `managed` | Require a current, independently approved private revision adopted by each project. |
| `off` | Skip profile checks. The service reports Off and never claims policy approval. Workspace access, runner trust and other protections still apply. |

**Required sources take priority over every mode.** If a project includes `example-org/core`, that entire project needs a profile from `company-isms`, including work in its other repositories. The host compares exact GitHub owner names case-insensitively. This applies even to public repositories. Two different required sources in one project put it on hold. The source ID names a trusted distribution channel configured separately on the host. Keep real owner mappings and source details private.

An organisation baseline is optional. If a managed revision requires one, the organisation assignment must include its exact pin. An [eligible experiment](experiment-baselines.md) can inherit a signed organisation baseline without duplicating the pin at project level. Explicit assignments still require a project profile. For a shared repository, each linked project contributes its own rules. Missing or incompatible required revisions hold the affected operation. Neither the FOSS default nor the [unapproved OFF example](../runner/security-catalogue/open-source.example.json) can substitute for a missing private revision.

## Opt in step by step

The current runtime cannot check individual agent calls. Wherever a policy applies, the runner therefore holds the repository: no runs, reports or previews. `enforcePolicies` in the host `config.json` decides where that happens.

| Value | Effect |
| --- | --- |
| `true` (default) | Every repository under a policy is held. |
| `false` | **Observe.** Nothing is held. The console shows **Observed only**, and the runner logs `policy:observed` for each run on an issue that a policy would have held. |
| `["example-org/core"]` | Only the listed repositories are held. The others are observed. |

The setting covers policies only: `managed`, required sources, project facts, adopted policies and a map or policy history that cannot be read. Session limits, stops, detached repositories, mandates for unattended jobs and a test installation always apply. An invalid value is an error, not a default: the runner starts nothing and logs it until the value is fixed. The runner reads the setting on every cycle, so no restart is needed.

1. Set `"enforcePolicies": false` **before** you add anything else. Without a map, a source or project facts, nothing changes and the repositories stay **Legacy**.
2. Activate the [workspace map](workspace-map.md). Then add project facts, required sources and [policy sources](security-import.md) one at a time.
3. After each step check the console, and read the log with `journalctl -u software-factory | grep policy:observed`. A repository that shows **Observed only** is one the next step would hold.
4. Enforce one repository: `"enforcePolicies": ["example-org/core"]`. Let its active runs finish first, because the runner stops a container whose repository becomes held.
5. Extend the list. Once it covers every repository, set `true` so that new ones are included.

To go back, remove the repository from the list or set `false`. Waiting issues continue on the next cycle. A run that was stopped when the policy took effect may need a retry. Observing approves nothing. Do not treat a run from an observed repository as evidence that a policy was met.

## Built-in FOSS profile

The [FOSS profile](../runner/security-foss.ts) ships with the factory. Its checks are independent of the hypothetical OFF walkthrough.

| Action | Evidence needed |
| --- | --- |
| Send content | A current project owner reviews the exact source, bytes, destination and audience. The review lasts at most one hour. |
| Public transfer | A host-listed destination can use a trusted machine check instead. The check must confirm the exact payload is already public and free of restricted material for that source, audience and destination. It expires after one hour. An unlisted destination, unclassified material or missing proof requires owner review. |
| Review access | A current owner reviews the exact resource and grant revision at least every 90 days. |
| Verify a change | Required CI passes for the exact commit and tested artefact digest. |
| Release | The change check still matches, and a current owner other than the author approves the exact tested artefact and destination within the last 24 hours. |

The default public destination list is empty. A repository's visibility, a user assertion or an assistant suggestion cannot establish public content. The public transfer option applies only to the built-in profile. It never substitutes for another project's checks.

### Saved-issue pilot under FOSS-ASSISTANT:2

The [installed Workbench procedure](workbench-installed-authority.md) permits an explicit, revocable exception for a contributor's question and selected text from their own saved draft. Each linked project's authenticated owner must approve the classified inputs, deployments, account, audience, limits and expiry. The host checks current access, provenance and the exact outgoing bytes. A credential finding or unavailable scanner stops the request. The contributor sees a confidentiality warning because the scanner can miss customer information typed by hand.

This procedure only covers routine, private model use within that approval. It produces no public-transfer evidence. Every source still requires an independent public or synthetic classification at its exact pinned revision. Existing independent reviews, stricter rules and refusals remain in force. Earlier session approvals confer no v2 permission.

## Service contract

Use `workspaceSecurity(currentConfig, login, load)` with the authenticated login. Its `preview(request)` and `resolve(request)` methods take the same request. Supply the observed map `revision`, a linked `project`, the configured `repo`, an optional `workItem` and an `action` of `send`, `review-access`, `verify-change`, `release` or `edit-offline`. Use a stable repository-qualified work-item ID that distinguishes identically numbered items in different repositories. Resolve the real target on the host before any future execution.

The service checks read access across all linked projects before loading policy and again before returning. It derives every offering and project from the host, regardless of the selected project, primary offering or personal defaults. It rejects extra request fields and stale map revisions. The complete scope and owner logins stay inside the host.

The host supplies `load(scope, action, preview)`. See [the input types](../runner/security-revisions.ts) and [synthetic integration cases](../runner/security-policy.test.ts). Use one fixed evaluation time in UTC epoch milliseconds. Supply trusted action inputs and [verification records](../runner/security-evidence.ts), never raw documents or prompts. For each managed project supply exactly one revision for the binding, its verified source, approval and activation states, validity, catalogue and assignments. A preview can use a pending candidate. It cannot be ready for execution.

[Private import](security-import.md) stages verified revisions on the host. [Project adoption](policy-adoption.md) supplies owner decisions and activation. Never copy approval flags, evidence or the selected policy source from a browser request or the imported policy itself.

### Match the operation on the host

The trusted action adapter passes `{ usesModel, usesTool }` as the sixth argument to `resolvePolicy` for a send. A plain transfer checks its destination without requiring a model or tool. A model call checks its provider and model. A tool call checks its tool. Each operation retains explicit TOM inputs, evidence bindings, destination restrictions, approval requirements and deadlines. If the adapter omits the operation, the resolver checks every choice list. Never infer these flags from missing inputs or accept them from a browser.

### Read the result

- `security-policy/v1` identifies the action, resource, evaluation time, binding revision, policy revision and exact contributing project revisions. The policy digest covers the rule set separately from the evidence and clock.
- `checks` lists each pinned measure with its type, required inputs, evidence bindings, origins and projects lacking verification. Each origin preserves the path from an assignment to a measure. Only display-safe IDs may be used for these references. Keep raw evidence, reviewer identities, procedures and private source references in their own systems.
- `constraints` intersects providers, exact [provider/model pairs](security-catalogue.md#restrict-a-model), tools and destinations across every linked project. An omitted set adds no restriction. An empty set blocks sending. The shorter maximum approval lifetime wins. `constraintOrigins`, `conflicts` and `reasons` identify the contributing scopes and gaps. A send conflict leaves offline editing independent.
- For a model call, a model restriction requires both `inputs.provider` and `inputs.model`. Every send record must match that pair, including a record from another project sharing the repository. A missing selection yields `missing-provider` or `missing-model`. A disallowed pair yields `excluded-model`. A provider rule that eliminates the last pair causes `empty-model-set`. Workspace inspection shows aliases for private pairs. The host must still check availability in its reviewed inventory and must never substitute a provider or model.
- `policyReady` requires a compatible active policy. `ready` additionally requires matching inputs and current evidence. Both are false for preview and for a wholly disabled policy. Check `mode` to distinguish disabled from unavailable. [Execution checks](https://github.com/thorsten-reitz/software-factory/issues/133) remain separate.
- A revision is current from its effective instant up to, excluding, expiry. Trusted mandatory updates apply at their deadline even when the new payload or an approval is missing. Withdrawals take effect at their stated instant. A changed binding invalidates prior results and evidence.

## Verify and roll back

From the repository root with Node.js 24, run the following tests without credentials or network access.

```sh
node --test runner/security-policy.test.ts runner/security-evidence.test.ts runner/workspace-security.test.ts
node --test runner/security-catalogue.test.ts runner/security-import.test.ts
```

Check both project views of the shared OFF scenario, access denial, deadline boundaries, incompatible revisions, the FOSS and Off modes, and independent release approval. Run the existing single-bundle command in [the catalogue guide](security-catalogue.md) to check compatibility.

Upgrade the catalogue schema, importer, runner and workspace together before enabling model restrictions. Change the affected TOM or profile revision and pins, then publish through the existing signed release and adoption process. Verify that prior releases still resolve and that selecting a different model requires fresh evidence.

If a reader rejects a release, keep the verified cache and signed history intact. Restore a compatible reader before resuming affected work. A prior active pin remains usable only while valid and permitted by the signed notices. After a mandatory deadline or withdrawal, use an approved compatible successor. Never strip a field from a bundle or reset the trust anchor to restore service.

Review private owner mappings before connecting a host. The factory archive excludes these host-only settings. Restore the private mappings separately and recheck them after migration or recovery. The resolver itself has no activation, storage migration or execution hook. The workspace provides a separate read-only projection. See [host action checks](security-actions.md) for the recording adapter and its independent effect journal. To roll back code, stop using the service and restore compatible code and reviewed settings. Preserve mandatory mappings. Browser interaction, write retries and operational receipts do not apply to this read-only service.
