# Inspect the checks a change will need

[#280](https://github.com/thorsten-reitz/software-factory/issues/280) adds **Change impact** to [private specifications](feature-specifications.md). Save a draft, then open **Inspect requirements**. Each row gives the affected operation, requirement, reason, responsible role, next action and source revision. **Previous assessments** shows up to five earlier versions of the reasoning. **Expected checks** describes applicability only. No check has passed just because it appears here.

## Compare two changes without a server

Use Node 24 and an isolated checkout. Run `node scripts/workspace-feature-demo.ts 0 normal` and open the printed loopback URL. The demo uses a synthetic owner, repository, policies and receivers. Nothing is sent to GitHub.

1. Open **Projects → Specifications**, choose `off-demo/shared` and start a specification. Use the [road example](../admin/workspace-feature-fixture.ts) with the title “Fix the README typo” and scope “Correct the guide”. Save privately. The owner sees a documentation risk, an optional example and explicit exclusions for identity testing and review.
2. Start another draft in the same project with “Change authentication” as the title. In addition to the same required project checks, the plan requires positive and negative access tests before tested status and independent identity review before merge.
3. Try a title of “New result” with scope “Boundaries” and no identity references. Select the missing asset and choose **Save private clarification**. Reload and reopen the same draft. A changed subject requires a fresh assessment. No clarification is needed when the asset can already be inferred.
4. Return to the documentation draft. Follow the [review and simulated merge](feature-specifications.md#try-the-road-network-example), then choose **Check default branch**. The demo now includes a new authentication file. Inspect the added requirements and compare the earlier assessment. The public specification, index and issue omit the assessment, private example and reviewer identities.

## Where requirements come from

The [policy adapter](../runner/change-requirements-policy.ts) uses the active workspace, all linked projects and offerings, and the same specification work item as publication review. It resolves the effective profiles from the local verified cache independently of observations. Explicit managed plans must bind this work item. The approved organisation baseline may allow inheritance. Shared policies combine the restrictions of every contributor. An unavailable pin, missing binding or conflict leaves a clarification outstanding.

| Source | Expected operation |
| --- | --- |
| Effective disclosure and access reviews | Publication |
| Effective change verification | Tested status and release |
| Effective release measures | Release |
| Additional planning rules `change-risk/v1` | Optional review example, authentication tests and merge review |

The [planning rules](../runner/change-requirements-rules.ts) recognise common English and German asset terms in the saved form and repository paths. These are estimates. An implementation reader can raise the assessed risk. Neither form text nor a suggestion can waive a profile check. An explicitly resolved `off` scope with a known asset has a complete empty inventory. Missing information holds handover and never produces that result. The normal publication, authorisation and execution checks remain independent.

## Host and consumer contract

- A registered [feature service](../admin/workspace-feature-scope.ts) can supply `changeDiff(target, snapshot, path)`. Register the same reader on the runner. Return `undefined` only before there is a recorded implementation. Supply the current default-branch base, distinct candidate head and a complete comparison including additions, deletions and both paths of each rename. A failed or partial read must return `complete: false` or throw. An old base, bad path, absent previously seen implementation or empty comparison holds the draft until the reader supplies a fresh result. The demo is a recording. This slice adds no live PR collector.
- The [workspace API](../admin/workspace-feature-api.ts) rechecks the actor, repository, draft and any notebook source. `classify` accepts the current draft identity, head, assessment reference and a missing asset. The private checkpoint binds the exact draft, repository and project lifetimes, current grants, delivery revision, source, policy and comparison. An earlier reference cannot confirm a changed handover. Validation, confirmation and runner pickup recompute applicability. The [request-only boundary](decisions/admin-page-only-writes-requests.md) remains in force.
- Trusted collectors and the decision service call [changeRequirements](../runner/change-requirements.ts) with a freshly authorised context and current sources. `operationRequirements(inventory, operation)` returns the corresponding `factory-change-requirements/v1` controls or `undefined` for an incomplete assessment. Use the opaque `control` as the [#243 exchange](engineering-evidence.md) check identity. Join it to the exact inventory `ref`, `policy`, operation and candidate revision. Required, optional and excluded controls remain distinguishable even with no observations. The enforcing service still owns applicability binding, original runs, outcomes and any decision.
- #197 can compare that expected set with evidence for the same delivery revision. #213 can bind findings to the same control and PR revision. #139 and #212 can use opaque references for correlation. Reauthorise each read at its source. A reference grants no access. Progress, outcome acceptance and release remain separate.

## Verification and recovery

```sh
node --test runner/change-requirements.test.ts runner/feature-workspace.test.ts
node --test runner/security-adoption.test.ts runner/security-experiment.test.ts
node --test runner/feature-browser.test.ts
```

The synthetic tests cover a stricter signed offering on a peer project, incompatible rollout, lost policy, rebasing, added paths, an interrupted checkpoint, owner and contributor isolation, rejected inputs, lost grants and pickup after a changed comparison. Run the browser tests on Linux with Chrome or Chromium. Check keyboard and pointer use, visible focus, status without colour, English and German, light and navy, reduced motion and 200% text size. Live publishing, deployment and enforcement tests are outside this inventory because it performs none of those actions.

Upgrade admin and runner together. Pause new handovers and reconcile outstanding requests before changing versions. Existing drafts need no migration. Reopen them and recheck the default branch before confirming. A lost response calls for reopening the draft first. If the saved choice is already displayed, continue with that assessment.

Keep the private `dataDir/workbench-sessions` checkpoints, host secret, [action history and independent witness](action-history.md) together. The journal allows 256 checkpoints of up to 2 MiB each per scoped draft. Unchanged views reuse the last checkpoint. On integrity or capacity failure, stop writers and investigate before restoring a matched backup. Never reset the witness or delete individual slots. For rollback, reconcile pending requests, remove the comparison registration and restore both services together. Keep the history intact. Reverting the services cannot undo a published review, merge or issue.
