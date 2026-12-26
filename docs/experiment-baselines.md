# Apply the organisation baseline to experiments

An organisation can approve one experiment rule and one baseline for reuse. On the first normal runner cycle after setup, the host evaluates the reviewed facts of each project and binds a qualifying project to the exact approved release. No new publisher release, owner signature or per-project exception is needed. The runner repeats this check for updates and changes of scope. Import alone does not activate anything.

## Check the result

In **Projects**, open an experiment. **Applied automatically** shows when the host applied the rule and last checked its status. **Automatic adoption pending** means the effective release still needs the host check. A hold means the host cannot confirm the required baseline. **Project review required** means the project needs the [ordinary owner workflow](policy-adoption.md). Arrange an explicit project assignment with the publisher and maintainer before requesting that review.

Use **Security** for the actual repository or work item. A shared repository can be on hold even when the experiment has an active baseline. Every linked project keeps its own obligations. New items inherit the organisation and all linked offering restrictions. Named item restrictions also apply. An explicit peer still requires an item binding. A policy decision grants no repository permissions, evidence, disclosure approval, release approval or deployment rights.

The browser uses the scoped project status returned by `GET /workspace/projects`. The [project creation flow](https://github.com/thorsten-reitz/software-factory/issues/136) can reuse that result. There is no project creation wizard in this change. My Work receives no baseline sign-off task.

## Declare project facts

In the private [workspace map](workspace-map.md), add the following field to the project. Keep at least one accountable owner in the existing membership list.

```json
{
  "policyFacts": {
    "kind": "experiment",
    "data": "internal",
    "customerObligations": false,
    "production": false,
    "requiresProfile": false
  }
}
```

All five fields are required together. Only `experiment` can qualify. Use `standard` for ordinary projects. Classify the most sensitive data in scope. A rule may allow `public`, `synthetic` and ordinary `internal` data. Use `sensitive` or `customer` for protected work. Either classification, a customer obligation, production use or a required extra project profile prevents automatic application. Change these reviewed facts before expanding the scope. Project names, prompts and browser choices cannot establish eligibility.

Set `experimentOrganisation` on one [private distribution source](security-import.md) to the exact workspace organisation ID. For example, a source with `"experimentOrganisation": "example"` and `"projects": ["service"]` can supply the experiment rule and the explicit release for `service`. The explicit project always follows owner review, even if its name or facts suggest an experiment. Keep existing explicit project lists intact. A dedicated experiment source can use `"projects": []`. The owner exemption `allowAuthorSignoff` has no effect on automatic decisions.

When the organisation enables this rule, projects without a qualifying declaration or sufficient approved policy stay on hold. A missing or invalid required source cannot trigger a public fallback. A fresh eligible experiment on an installation with no organisation rule or private mandate can use its configured FOSS or Off default. A previously managed experiment stays protected if its declaration or source disappears.

## Publish a reusable release

Use the [stable release and signature procedure](security-import.md) with the same trusted source, predecessor chain, exact commit and payload fingerprint. Keep a separate independent reviewer and distinct opaque author. V1 continues to bind named projects to a particular workspace revision. V2 authorises local binding within one organisation. Never convert a v1 decision by copying its approval.

1. Set the manifest format to `factory-policy-release/v2`. Keep the approval identities, timestamps and expiry. Use `approval.projects: []`. Replace the whole coverage object with the structure below. Omit `bindingRevision`. The runner records the actual workspace revision at adoption.
2. Set the payload format to `factory-policy/v2`. Keep the private proposal catalogues and optional reviewed display text. The plan contains exactly `profiles`, `organisation`, `offerings` and `workItems`. Place the baseline pin once in `organisation.profiles`. Its TOMs must apply at organisation level and cover the required actions. Include every permitted offering as an assignment, using an empty profile list if appropriate. An unknown offering blocks adoption. Provide additional item assignments as an array of IDs and profile pins, or use an empty array.
3. Issue a new rule revision when the approved data classes change. Increment changed profile and TOM revisions separately. Set the effective time and expiry. V2 withdrawal and mandatory-update notices use `"project": "*"` within that source's automatic scope only. V1 notices keep their explicit project IDs. Use a separate signed notice for each affected adoption path when necessary.

```json
{
  "mandatoryBaseline": { "id": "BASE", "revision": 1 },
  "compatibility": "v1",
  "targets": [],
  "experimentRule": {
    "organisation": "example",
    "id": "internal",
    "revision": 1,
    "allowedData": ["public", "synthetic", "internal"]
  }
}
```

The host materialises an assignment with `automaticBaseline` pointing to the organisation pin and an empty project profile list. The baseline contributes each measure at its original level. The host validates actual owners, offerings, item assignments and shared resources. A narrowed rule takes effect at its deadline even before the next activation. Keep the authoritative documents and review records private.

## Roll out and recover

1. Back up the reviewed settings, workspace map, policy cache and adoption history together. Upgrade the importer, admin service and runner before using new facts, releases or records. Older readers reject the new schema and automatic events. Avoid a mixed deployment.
2. Configure the trusted source, stage and inspect the approved release, then activate the reviewed workspace map. A project can receive its baseline before attaching a repository. Every new map revision requires fresh binding. **A map change also invalidates v1 project bindings**, even on unchanged projects. Coordinate new v1 releases and owner review for those projects. Eligible experiments can reuse the existing v2 release.
3. Check the next runner cycle or use `sudo factory-admin policy reconcile`. Inspect `sudo factory-admin policy history PROJECT` for an `automatic` outcome by the factory, its rule and baseline pins, independent approval, scope, predecessor, impact and time. Use `sudo factory-admin policy replay CORRELATION` to verify the original result. A repeated cycle must not produce a second event for the same effective decision. Action checks and separate approvals remain necessary.
4. Reverse a policy change with a fresh independently approved revision. Preserve withdrawals and mandatory updates. For software rollback, pause work and reconciliation, preserve the complete history and use a compatible reader. Do not discard automatic records, remove a required source or restore an obsolete baseline to make an older binary run.

## Verify with synthetic data

Run with Node.js 24 from the repository root.

```sh
node scripts/workspace-adoption-demo.ts 43174 owner experiment
node --test runner/security*.test.ts runner/workspace-security*.test.ts runner/workspace-adoption.test.ts admin/main.test.ts scripts/pipelines-version.test.ts
```

Open the printed loopback URL and select Projects. OFF Engine and Independent example use the automatic path. OFF Portal still requires the owner. Compare the engine's exclusive repository with the shared repository. Approve Portal separately and refresh after the simulated cycle. Stop with Ctrl+C. The fixture uses signed in-memory releases and temporary local state.

- **D1–D2** The [browser checks](../runner/workspace-security-browser.test.ts) cover English and German, light and navy themes, keyboard, pointer, focus and 200% text. The status is read-only. Retry and restart checks use the protected history.
- **D3–D4** [Scoped HTTP tests](../runner/workspace-adoption.test.ts) and [host tests](../runner/security-experiment.test.ts) verify denied access, invalid facts, restrictions, update deadlines, replay and shared holds. No agent job or execution receipt is created.
- **D5–D6** The [composition tests](../runner/security-composition.test.ts), [import checks](../runner/security-payload.test.ts) and existing owner tests preserve explicit assignments. See [#174](https://github.com/thorsten-reitz/software-factory/issues/174) for the acceptance criteria.
