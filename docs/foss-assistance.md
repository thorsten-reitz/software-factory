# Review a FOSS Workbench session

A project owner can authorise routine questions and follow-ups for one saved issue and a reviewed set of sources. Open **My Work → issue → Security → Assistance session limits** to check the provider, model, recipient, allowed operations, source count, classifications, expiry, limits and exclusions. The host shows this detail only to readers who can see the contributing sources.

This is an opt-in [action service](security-actions.md) contract with a recording example. [Authorised sources](workbench-sources.md) can prepare input for a private pre-issue draft. This issue-based dispatch contract still requires a real issue. The [live model adapter](workbench-model.md) has a separate staging check. The session grants no write, handover or engineering permission. Optional [deployment restrictions](deployment-eligibility.md) narrow the available routes and hold Legacy where it cannot establish eligibility.

## Set up the session on the trusted host

For the installed saved-issue pilot, follow [the v2 owner procedure](workbench-installed-authority.md). The steps below describe the original v1 contract and recording. Existing approvals do not carry forward to free questions.

1. Verify [protected history](action-history.md) and the [assistant route](workbench-routing.md). Recheck the authenticated contributor or owner, actual repository access, workflow, workspace map revision and project generation. Every linked project must resolve to `FOSS:1`. A managed or unresolved peer holds the request. Keep existing policy pins, the public-content check and earlier session reviews unchanged.
2. Ask a current owner of **each** linked project with access across the repository to check collaborator, bot and release permissions. Remove obsolete grants. Authenticate the owner and call [`recordFossAccess(cfg, reviewer, review)`](../runner/foss-access.ts) per project with `project`, `generation`, `repo`, `bindingRevision` (active map revision), `grantRevision`, an opaque `reference` and `result` (`passed` or `failed`). Use the trusted repository adapter's lowercase SHA-256 digest of the grant snapshot including its version. Return the current digest from `ActionHost.assistance.grantRevision(repo)` on every check. Changed grants require fresh reviews even if the map is unchanged. A new map revision also needs a new session. Record failures promptly. A failure supersedes a pass and wins a tie. Refresh with a new reference before 90 days or earlier if receipt retention is shorter. Replaying a reference cannot extend a review.
3. Register the root with [`registerSession`](../runner/agent-limits.ts). Show every deciding owner the complete [`FossSession`](../runner/foss-assistance.ts). Pin `FOSS-ASSISTANT:1`, `workbench` purpose, `workbench-assistant` service, actor, root session, map binding, project generation, repository and issue identities, source and saved item revisions, deployment, installation and registration. Include provider, model, destination, audience, allowed operations, public or synthetic classifications, exact source references, maximum calls and bytes, and absolute expiry in Unix milliseconds.
4. For each linked project call `decideFossSession(cfg, reviewer, project, session, "adopt")` after authenticating its owner. One owner per project must adopt the same session digest. Keep the session and current item resolver private to `ActionHost.assistance`. Supply the current review rule and reviewer access check through `ActionHost.review`. Neither a project name nor repository visibility establishes eligibility.

Test deployments use only the recording receiver. For a future live host, review the complete [#226 catalogue](workbench-routing.md) and pin its `fingerprint(catalogue)` as `catalogueDigest`, including local read destinations and audiences. Any route change requires fresh authority. The host must explicitly designate a private, routine recipient for automatic disclosure. Keep external publication and audience expansion outside this permission.

## Check every operation

| Operation | Required checks |
| --- | --- |
| `model` | Check the actual prompt and all contributors, including previous answers, summaries and read results. The reviewed provider, model, destination and audience must match. |
| `source-read` | Select a current, authorised source from the pinned set. The host can select a different eligible file on a later call. |
| `tool-read` | Only `read-issue` for this issue. Pin the issue source by its source ID. Check the exact arguments and their source, for example `{"number":42}` for issue 42. |

For each request, independently screen the composed bytes and arguments. Return [`screeningBinding(session, facts)`](../runner/foss-assistance.ts) from `screened(request)` only on success. Only the trusted runner calls `dispatch` to request review or attempt delivery. It checks current access, source ancestry, restrictions and expiry again under the claim. Missing evidence, unclassified inputs and restricted derivatives stop delivery. Removing an attachment leaves its earlier contribution in the history. Continue locally or rebuild from eligible sources.

Only routine prompts within the adopted scope can use the alternate procedure for `FOSS-DISCLOSURE:1` without repeated owner decisions. A different repository, provider, model, destination or audience requires fresh authority.

For a designated disclosure, publication or audience expansion, an otherwise permitted proposal needs [exact review in My Work](action-reviews.md). Each required project needs an independent owner able to inspect the proposal and its sources. If no eligible owner exists, the request stays held without a task. Ask the project lead to check reviewer access. **Approve** cannot replace an access review or machine check.

## Stop and recover

Each dispatch has a separate decision, one-use claim and outcome. [Usage](../runner/foss-usage.ts) counts the payload and argument bytes and one call per reserved attempt, even after a lost reply. A resume uses the same key. Register children with their actual parent, owner and issue. They share the root budget and inherit [session restrictions](agent-limits.md). A linked project owner can stop the entire tree with `decideFossSession(cfg, reviewer, project, session, "revoke")`. Revocation is permanent for that root. A fresh root needs fresh adoption.

Drain active work before upgrading the host, runner and admin together. Verify history with assistance disabled first. Keep private `dataDir/foss-usage`, registrations, reviews, host records and receipts consistent. Preserve the independent witness. A damaged or missing claim holds the work. Reconcile unknown outcomes with the receiver before considering another attempt. Never reset the budget or replay a claimed request. On rollback disable the adapter and keep affected work held until a compatible host verifies the state.

## Verify with Node 24

```sh
node --test runner/foss-*.test.ts runner/action-reviews.test.ts runner/workbench-routing.test.ts admin/workspace-security-api-tests.ts
node scripts/workspace-action-demo.ts 0 assistance
```

Open the printed loopback URL and choose **My Work → OFF #42 → Security**. Expect a permitted `example-model` request under `FOSS-ASSISTANT:1` with three pinned sources, 12 calls and 16,384 bytes. This read-only example sends nothing. Stop with Ctrl+C. On Linux with Chrome run `node --test runner/workspace-security-browser.test.ts`.
