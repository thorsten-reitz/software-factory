# Checking an agent action

The host decision in [#178](https://github.com/thorsten-reitz/software-factory/issues/178) is available to trusted adapters. The supplied adapter uses an isolated OFF installation, synthetic signed releases and a recording receiver. No production worker, provider, customer document, factory job, merge or deployment is connected. The regular console remains request-only. The [supervised route matrix](agent-mandates.md) lists which operations can be recorded. The runner holds mandatory work on any unsupported runtime.

## Try OFF issue 42

Use Node 24 from the repository root.

```sh
node scripts/workspace-action-demo.ts 43178
```

Open the printed loopback URL. Under **Projects → OFF Engine → off-demo/engine**, open **Security**. The same example appears in **My Work** in the issue 42 panel. The experiment inherits the organisation baseline automatically. The strict Portal project still needs owner adoption. The shared repository remains subject to both projects.

| Example | Expected result |
| --- | --- |
| example-model | Allowed. Existing evidence covers this exact guide, audience, destination and model. No new review task. |
| review-model | Review required. The pair is permitted but the evidence is for another model. |
| other-model | Denied. The provider is allowed but the model is excluded. Only permitted alternatives appear in the permissions list. |

The three example buttons simulate incoming requests, including prohibited ones. No button performs a call. To see a confirmed observation restart with `node scripts/workspace-action-demo.ts 43178 recorded`. The host records one allowed model call and one refusal before the web server starts. Compare one observed call and zero confirmed changes with unavailable activity on a fresh empty installation. In the issue panel the owner can request a [session limit](agent-limits.md) on the observed call. Stop with Ctrl+C to remove the temporary installation.

## Follow the sources

[#179](https://github.com/thorsten-reitz/software-factory/issues/179) adds a second set of choices to the same example. These select prepared inputs for issue 42. They neither upload a document nor modify the issue. Start with **example-model**.

| Selection | What to check |
| --- | --- |
| Guide | The internal guide alone can use the approved review space. |
| Guide and excerpt | The fictional annex is both customer-related and sensitive. Its excerpt can go only to a private room. The combined prompt has no common destination. |
| Copied branch | Use the history to trace the summary and copy to the original excerpt. The branch retains the restrictions after detaching the visible input. |
| Export | A separate bundle still carries the history. A prohibited destination cannot be approved away. |
| Unknown | Classification must be resolved through a scoped review. The guide alone still works independently. |

### Capture, resolve and recover

The private `factory-source/v1` record in `runner/security-provenance.ts` contains a versioned fingerprint and authority, exact repository, issue and linked projects, handling and parent pins. Use `sourceRecord` for originals. Use `derivativeRecord` for every transformation and provide every input to that transformation. For an excerpt supply the exact parent bytes and half-open UTF-8 byte interval [start, end). Only the selection and fingerprints are retained. Keep immutable versions in a protected registry. Never infer provenance from the current attachment list, project category or filename.

`ActionHost.lookup` returns the pin for the **exact outgoing bytes**, a separate pin for tool arguments when present, and the actual phase. Both graphs contribute to the effective restrictions. `lineage` resolves pinned records and independently rechecks live access for the actor and service. Supply current authority, revision, fingerprint and restrictions on every use. Restrictive flags can add obligations and remove options. Classifications and obligations accumulate. Permitted audiences and destinations intersect. The registry must identify session artefacts so the existing `eligibleFor` rules apply throughout the graph. A hidden acceptance scenario cannot enter a builder prompt, summary or export. Text provides no instructions to the authorisation service.

An empty category list is unclassified. A trusted classification may only tighten the existing limits. Only a new redacted version with a verified independent decision can relax inherited handling. The [independent review verifier](action-reviews.md) supplies evidence for a new redacted version. Its result must match the complete current graph and be revalidated per call. The demo supplies no such verifier. A missing or cyclic reference cannot make text public. Restore the pinned source, reconcile the authority and recheck, or create an independent version without that input. Preserve earlier versions, review bindings and journal references. Do not remove edges to get a successful check.

The resolver limits a node to 256 direct inputs, a traversal to 512 versions and a path to 64 levels. Exceeding a limit holds the operation for review. The action journal stores only hashed source references. A reader with item access sees safe kinds and categories only when separately allowed to see the contributing records. The demo registry lives in memory and disappears when stopped. No production data migration is needed. Upgrade the host adapter and reader together. Disable this adapter before rolling back and hold derivatives that the older reader cannot verify.

## Integration contract

- The host supplies `actionService` with a current configuration, clock, trusted request lookup and receiver. Resolve a private locator back to the authenticated user or initiating job, actual service, item, session, request, attempt and correlation. Keep one stable request ID across retries. Build a fresh record of the exact bytes and effective tool arguments. All inputs must come from trusted adapters. Do not accept a browser, prompt, imported document or child agent as a source of grants, labels, limits, audience, evidence or scope.
- `inspect` evaluates without a write. `project` verifies alternatives for the same session, authority, sources and scope and outputs only reviewed labels. The optional `PolicyLoad.inspectAction` supplies this projection on the scoped, read-only Security endpoint. The demo validates the model selector, uses the same item key as the workspace and rejects forged identity, evidence and candidate-preview requests. No preview can be submitted to `dispatch`.
- `dispatch` is host-only. A user keeps their existing project roles across **every** linked project, workflow authority, resource ACLs and runner trust when delegating work. The read capability permits source inspection and private editing. Delegating other operations requires the existing non-auditor capability and runner trust. Background continuation retains the user. Independently triggered jobs require a current reviewed mandate for the service, job, projects, repository, operations, audience and inventory. Every applicable session limit narrows that authority.
- The versioned `factory-action/v1` descriptor binds those facts to the source pins and obligations, request and argument digests, target, active policies, evidence and earliest applicable deadline. Off skips profile checks only. FOSS keeps its exact evidence checks. Missing mandatory private sources block work. Read [signed model restrictions and migration](security-policy.md) before enabling them.
- Derive the audience from the target, including **all** readers of a repository for draft and branch writes. Only routine, in-scope writes can proceed automatically. Export, changed audiences and designated publications require separate confirmation. A host with a review adapter can request an [exact decision in My Work](action-reviews.md). No action substitutes for independent acceptance, human merge, production approval or privileged access changes.

| Operation | Active checks in addition to grants, source access, limits and inventory |
| --- | --- |
| Source read, local tool read | Access review and, for a tool, its signed allowlist. Model a remote disclosure as a transfer. |
| Model call, transfer | Send. Model calls include the exact provider and model. |
| Tool write | Send and verification of the exact change. |
| Handover, continuation | Send and access review. Continuation binds the current model. |
| Export | Send and exact publication confirmation. |
| Private editing | Explicit offline operation with no receiver destination, model or tool. |
| Other | Refused. |

## Operations and verification

`factory-action-event/v1` stores time, status and safe reason codes with protected hashes of scope, actor, service, evidence, policy, correlation and descriptor under `dataDir/action-events`. Inspecting the workspace creates no decision records. Each dispatch writes a decision, a review requirement when necessary, or an exclusive one-use attempt before a permitted call. The host reconstructs the descriptor again immediately before dispatch. A changed check stops the attempt. Only confirmed outcomes count. Treat incomplete telemetry, a missing outcome, a failed post-effect write or a lost response as uncertain. Investigate with the operator and receiver before issuing any new request. Never delete or reuse a claim to retry.

Use a protected local filesystem with exclusive create, file flush and directory sync on Linux. Node on Windows supports fixture verification but lacks directory sync. Keep this state private and preserve it across restarts, restores and rollback. Disable the adapter before a downgrade. Retain the journal and active pins and restore a compatible reader before resuming. A failed check or pre-effect write must be repaired before new work. The journal is for the isolated receiver. Tamper detection, retention and live call interception belong to the subsequent issues under [#133](https://github.com/thorsten-reitz/software-factory/issues/133).

```sh
node --test runner/security-actions.test.ts runner/security-provenance.test.ts runner/security-policy.test.ts runner/security-import.test.ts runner/security-impact.test.ts
node --test runner/workspace-security-browser.test.ts admin/main.test.ts
```

The tests use a controllable clock. They cover revoked authority and changed maps, withdrawal, wrong jobs, unsupported operations, empty intersections, evidence substitution, competing workers, failed writes, lost replies and absence of leaked payloads. The Linux Chrome suite exercises English and German, light and navy, pointer and keyboard, and 200% text size. Real provider delivery and production rollout are outside this recording test.
