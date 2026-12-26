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
- Only `send` supports rule parameters in v1. Allowed providers, tools and destinations are lists of unique references. An omitted list adds no constraint. An explicit empty list represents no allowed choices. `maxApprovalMinutes` is a positive integer. Combining or enforcing these constraints belongs to later work.

## Revision checks during private import

The CLI checks the supplied bundle offline. It cannot know which revisions an organisation has previously accepted. It keeps no local history and does not create a separate comparison workflow.

The [planned private import](https://github.com/thorsten-reitz/software-factory/issues/165) can call `validateCatalogue(input, lookup)` with a trusted lookup keyed by record kind, ID and revision. Return the recorded digest, return `undefined` for an unseen identity, or throw when history is unavailable. A failed lookup and a changed definition using a known identity both fail validation. The tests simulate this boundary in memory. No GitHub connection or private source is included here.

For a change to a referenced TOM, issue a new TOM revision, update the pin and increment the profile revision. A change to an unused TOM does not require a profile change.

Each digest is the lowercase SHA-256 of the compact UTF-8 JSON encoding of `[format, usage, kind, record]`, with object keys sorted recursively in JavaScript string order. The kind is `measure` or `profile`. Whitespace outside strings and key order do not matter. Array order is significant. The profile digest covers its pins, and each measure digest covers its own content. A digest alone cannot prove who authored or approved a revision.

Exit code 0 means valid input, 1 means invalid or unreadable input and 2 means incorrect arguments. A failure returns only the first issue on standard error. For example, `bundle.profile.measures[0].revision: pinned revision unavailable` identifies a pin to correct. Unknown field names are omitted. The command writes no files.

For local callers, `parseCatalogueJSON(bytes)` rejects malformed UTF-8, malformed JSON and duplicate keys. `validateCatalogue(input, lookup?)` returns a snapshot of the validated catalogue, resolved measures in profile order and `digests` with a `profile` digest and a `measures` array in catalogue order. Treat these in-memory records as private. Use only safe diagnostics or the summary in general logs.

## Verification and rollback

```sh
node --test runner/security-catalogue.test.ts runner/security-schema.test.ts
```

The tests use a clean temporary copy and synthetic data. They check pinned revisions, missing metadata, all four scope levels, reviewer and evidence requirements, reproducible diagnostics, comparison against known content and a runtime-only disclosure canary. A separate test guards the supported subset of JSON Schema. The validator reads only the bundled schema and resolves local definitions.

This release adds an offline tool without changing the runner, workspace, operator APIs or stored state. No migration or activation is required. To roll back, stop invoking it and keep the matching schema and input bundle for reproducibility. Browser interaction, project access decisions and execution receipts from [the shared roadmap](https://github.com/thorsten-reitz/software-factory/issues/130) do not apply to this slice because it has no UI, service route or protected execution path.
