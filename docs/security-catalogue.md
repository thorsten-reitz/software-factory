# Validate a security catalogue offline

A security owner can check the shape of a proposed security profile, resolve its references to technical and organisational measures (TOMs), and prepare those revisions for the private importer. Validation does not approve a policy, verify evidence, grant access or start a factory job.

## Try the OFF example

From the repository root, use Node.js 24. No installation, network access, GitHub login, private files or running services are required.

```sh
node runner/security-catalogue.ts runner/security-catalogue/open-source.example.json
```

The command returns `{"valid":true,"resolved":4}`. The one [Open Source example](../runner/security-catalogue/open-source.example.json) uses the [Open Fitness Framework](https://github.com/open-fitness-framework/off-specification) as its public context. Imagine proposing a new road-network check for [off-engine](https://github.com/open-fitness-framework/off-engine). A factory security profile governs work on the software. An OFF fitness profile describes the fitness of data for a purpose.

All requirements, responsibilities, validity periods and expected outcomes are fictional. The example has no live assignments, evidence or authority. The validator never contacts or enrols OFF.

| Step | Measure | What a later decision would need |
| --- | --- | --- |
| Ask an assistant about the design or share an excerpt externally | `TOM-TRANSFER` | A review covering the exact source, payload, destination and audience |
| Review who can change the project | `TOM-ACCESS-REVIEW` | A current review of the applicable grants. A procedure alone leaves the review unverified. |
| Verify a change | `TOM-CHANGE` | Passing tests tied to the source revision and tested artefact digest |
| Approve release | `TOM-RELEASE` | An independent decision for that tested artefact and its destination. A test result alone cannot approve release. |

## Describe a candidate

The [v1 JSON Schema](../runner/security-catalogue/v1.schema.json) is the structural contract. The offline validator also checks relationships between fields, resolves the local references and supports revision checks during private import.

- Use `format` = `security-catalogue/v1`. A document contains `measures` and one `profile`. Use `usage` = `proposal` for candidate definitions. The shipped fixture uses `example-only`. Neither value can express approval.
- Give the profile and each measure a stable ID and positive integer revision. Each object in `profile.measures` pins both fields. A catalogue can contain other measures for reuse, but only one definition per measure ID. A field named `source` identifies a versioned external reference. Source, owner, risk, evidence and optional Statement of Applicability references stay opaque. The validator never follows them.
- Describe purpose, accountable owner, risks and applicability. The four levels are `organisation`, `offering`, `project` and `work-item`. An applicability type of `customer-specific` permits only project and work-item levels. It does not create a fifth level. `exceptionsPermitted` describes eligibility only.
- Declare the action, inputs, rule, expected result, verification method, evidence source and enforcement point. A `manual-review` must name the existing project `owner` as its `reviewerRole`. The profile contains no personal details or reviewer roster. At review time a decision must identify an individual with a current owner grant for the affected project. A role declaration alone cannot satisfy a review. A `machine-check` needs a check description. These descriptions are data and are never executed.
- List the inputs an evidence record must match in `verification.validity.boundTo`. Each must be a declared input. A change check must bind `sourceRevision` and release approval must bind `artefactDigest`. Set `maxAgeMinutes` for a time limit in addition to those bindings. An omitted age leaves validity tied to the inputs.
- Only `send` supports rule parameters in v1. Use lists of up to 64 unique references for `allowedProviders`, `allowedModels`, `allowedTools` and `allowedDestinations`. An omitted list adds no constraint. An explicit empty list represents no allowed choices. `maxApprovalMinutes` is a positive integer.

### Restrict a model

Use the same syntax in a TOM’s `rule.parameters` or a profile’s `narrow` field. This fictional restriction permits one model on one provider.

```json
{ "allowedModels": ["example-assistant/road-review-v1"] }
```

Each entry has one slash separating two case-sensitive identifiers. Each identifier matches `[A-Za-z0-9][A-Za-z0-9._:-]{0,99}`. Use reviewed host IDs for names outside this alphabet. Wildcards, bare model names and partial matches are invalid. A provider restriction can exclude a listed pair. Listing a pair never enables an unavailable provider or tool.

Upgrade readers before publishing the first restricted profile. The same closed parameter schema applies to both explicit project bundles and automatic experiment baselines. Previous bundles remain readable without edits. Earlier readers reject the unknown field. The [policy guide](security-policy.md#verify-and-roll-back) covers recovery.

## Revision checks during private import

The CLI checks the supplied bundle offline. It cannot know which revisions an organisation has previously accepted. It keeps no local history and does not create a separate comparison workflow.

The [planned private import](https://github.com/thorsten-reitz/software-factory/issues/165) can call `validateCatalogue(input, lookup)` with a trusted lookup keyed by record kind, ID and revision. Return the recorded digest, return `undefined` for an unseen identity, or throw when history is unavailable. A failed lookup and a changed definition using a known identity both fail validation. The tests simulate this boundary in memory. No GitHub connection or private source is included here.

For a change to a referenced TOM, issue a new TOM revision, update the pin and increment the profile revision. A change to an unused TOM does not require a profile change.

Each digest is the lowercase SHA-256 of the compact UTF-8 JSON encoding of `[format, usage, kind, record]`, with object keys sorted recursively in JavaScript string order. The kind is `measure` or `profile`. Whitespace outside strings and key order do not matter. Array order is significant. The profile digest covers its pins, and each measure digest covers its own content. A digest alone cannot prove who authored or approved a revision.

Exit code 0 means valid input, 1 means invalid or unreadable input and 2 means incorrect arguments. A failure returns only the first issue on standard error. For example, `bundle.profile.measures[0].revision: pinned revision unavailable` identifies a pin to correct. Unknown field names are omitted. The command writes no files.

For local callers, `parseCatalogueJSON(bytes)` rejects malformed UTF-8, malformed JSON and duplicate keys. `validateCatalogue(input, lookup?)` returns a snapshot of the validated catalogue, resolved measures in profile order and `digests` with a `profile` digest and a `measures` array in catalogue order. Treat these in-memory records as private. Use only safe diagnostics or the summary in general logs.

## Compose pinned profiles offline

For a worked example run the [composition tests](../runner/security-composition.test.ts) with Node.js 24.

```sh
node --test runner/security-composition.test.ts
```

The tests build extra profiles in memory. In one case a private repository is the only allowed destination for the design excerpt. The Open Source profile still requires disclosure review. The result contains one copy of `TOM-TRANSFER`, both assignment paths and the additional destination constraint. The separate [built-in FOSS policy](security-policy.md) is available to the host. The OFF walkthrough remains example-only.

### Inputs for the host

Import `composeProfiles(catalogues, plan, target, lookup?)` from [the composition library](../runner/security-composition.ts). Pass parsed JSON and keep the result private. For files use `parseCatalogueJSON` first. The single-bundle command above is unchanged.

- `catalogues` is a nonempty array of v1 documents. Each passes the same validation as the standalone command. They provide the available TOMs and their own profiles. All documents must share the same usage. The example remains `example-only`.
- `plan.profiles` contains additional profile definitions with `id`, `revision`, `name`, `description`, `requires` and `measures`. Pin dependencies in `requires` and TOMs in `measures`. Either list can be empty. At least one entry is required across the two. Apply an extra check by pinning its TOM. No field can remove a check or waive a review.
- `plan.organisation`, each entry in `plan.offerings` and each entry in `plan.projects` have a workspace `id` and an explicit `profiles` list of pins. Each project needs at least one profile. The organisation may use an explicit empty list unless its baseline is mandatory. Each project also supplies `ownerRef` equal to `project.owner`, all linked offering IDs in `offerings` and a `workItems` array of project-local IDs with their own `profiles` lists.
- `target` identifies a project via `project` and optionally an item via `workItem`. An offering or work item with no extra policy has an explicit empty list. An unknown binding is an error for an explicit project plan. Under an [automatic organisation rule](experiment-baselines.md), new items inherit organisation and offering requirements and named items retain all additional restrictions. The host must supply the complete trusted bindings. The [policy service](security-policy.md) checks all linked projects and access rights.
- `lookup` uses the same private revision history as the catalogue validator. Additional profile digests use `security-composition/v1` and cover their metadata, dependencies, direct requirements and restrictions. Dependency lists, direct requirements and allowed sets in these profiles are sorted and identical references collapse. The original v1 records keep their original digests and array semantics.

### Restrictions and origins

An additional profile may attach `narrow` to a send requirement. For example, `{ "id": "TOM-TRANSFER", "revision": 1, "narrow": { "maxApprovalMinutes": 30 } }` shortens the example's one-hour limit. Allowed sets can only shrink and the maximum lifetime can only decrease along a dependency path. An omitted parameter preserves inherited requirements. An empty allowed set rules out every choice in that set. Independently assigned profiles may disagree. Composition keeps both contributions so the action resolver can explain an empty intersection without invalidating unrelated work.

The result includes the target and owner reference, the reachable `profiles` with exact pins and digests, and `measures` ordered by ID and revision. Each entry contains the complete `measure`, its `digest` and its `origins`. An origin gives the assignment level and ID, the full path of profile pins and any additional restriction. Paths start at the assigned profile. The order is organisation, all linked offerings by ID, project, then the selected work item. Every reachable measure must support the assignment level. For example, the full OFF profile includes a project-only release check, so a baseline at organisation level can reuse its disclosure TOM separately.

Missing references, cycles, incompatible mandatory revisions or invalid restrictions throw `CompositionError` without returning a partial graph. Its message is safe for diagnostics. Keep `reviewerTrace()` behind the same access check as the source profiles. Expansion fails if a path exceeds 128 profiles, cached paths exceed 100,000 profile references or assignments expand to more than 100,000 contributions. No path is truncated. The result carries no approval, access grant or execution decision.

## Verification and rollback

```sh
node --test runner/security-catalogue.test.ts runner/security-schema.test.ts runner/security-composition.test.ts
```

The tests use a clean temporary copy and synthetic data. They check pinned revisions, missing metadata, all four scope levels, reviewer and evidence requirements, reproducible diagnostics, comparison against known content and a runtime-only disclosure canary. A separate test guards the supported subset of JSON Schema. The validator reads only the bundled schema and resolves local definitions.

Run these tests before adopting the library. There is no migration or activation step. Stop invoking the library to roll back and keep the exact input documents and matching code for reproducibility. The workspace, operator APIs and stored state stay unchanged. Browser interaction, project access decisions and execution receipts from [the shared roadmap](https://github.com/thorsten-reitz/software-factory/issues/130) do not apply to this slice because it has no UI, service route or protected execution path.
