# From a decision to a factory issue

[UI-07 · #137](https://github.com/thorsten-reitz/software-factory/issues/137) lets a feature owner write a specification, request a review and hand over the reviewed version once. The specification and index go through one pull request. The factory issue needs a separate confirmation after merge.

**The browser pilot ends at a confirmed recording.** The disposable host simulates the review and issue. A separately configured review App can open a real specification PR. The pilot grants no live engineering, issue publication or production approval. [#225](https://github.com/thorsten-reitz/software-factory/issues/225) tracks the live OFF engineering check.

## Try the road network example

Use Node 24 in an isolated checkout. Start one [loopback demo](../scripts/workspace-feature-demo.ts) and open the printed URL. The demo supplies a synthetic OFF project, planned delivery, documents and owner account. It needs no GitHub credentials, administrator role or manual project setup. Stop with Ctrl+C. Run the second command in a fresh session to rehearse a lost reply.

```sh
node scripts/workspace-feature-demo.ts 0 normal
node scripts/workspace-feature-demo.ts 0 lost
```

1. In **Common Context**, open `guide.md` in the synthetic guide. Choose **Ask about these passages**, select **OFF Engine**, ask “Do endpoint checks prove road connectivity?” and choose **Find evidence**. Inspect the citations. Matching each road endpoint to a node still permits two disconnected loops.
2. Record the decision “Measure connectivity by counting isolated groups.” Use “Private example A has two groups before a bridge is added.” as the private example. Choose **Save private draft**, then **Check specification transfer**. If permitted, choose **Write specification**. A refusal leaves the [notebook decision](context-questions.md) private. Recheck the original source and its release before continuing.
3. Select `off-demo/shared` and **New specification**. Choose the planned delivery **Road network checks**. You can also start without a notebook decision from **Projects → Specifications** or a planned delivery's **Write specification** action.
4. Check the proposed ID, existing capabilities and suggested build order. Use the project language. Follow the [field guide](feature-checks.md) and the complete `roadForm` example in the [demo fixture](../admin/workspace-feature-fixture.ts). Keep the original note and example private. Write an independently reviewable test, for example “Given two disconnected road loops, when evaluated, then report two components.” Choose **Save private draft**.
5. **Preview changes** shows the specification and index together. Resolve questions, unknown dependencies, cycles and disclosure findings. Edit a failed criterion, save and preview again. Inspect both files for internal material, check the audience and approvals, give explicit disclosure approval and choose **Request review**. Use **Refresh status** to find the PR.
6. A human reviews and approves the exact proposal in GitHub before merging it. In the disposable demo, review the simulated proposal and choose **Test · Approve and merge PR**. Refresh the original draft. **Check default branch** runs the shared pre-check on the merged version. Review any outstanding prerequisites. Waiting on an existing factory issue allows handover with its reference. Building still waits for the dependency.
7. Check the project, delivery, repository, commit, path, label, complete issue, policy revision, scope and engineering route. Choose **Cancel** to leave without submitting. Check the default branch again and choose **Confirm handover** once. Use **Refresh status** until the recorded result is visible. In the lost-reply run, the runner reconciles the original request. Never create another issue to recover a reply.
8. Check the recorded issue link `off-demo/shared #43`. Choose **Test · Ask for clarification**, reopen the same draft and follow the issue link. Verify that the next action changes and the permitted decision and example are still available in the draft. Inspect the [delivery contribution](delivery-handover.md). Switching offerings should preserve a single issue.

After saving a draft, use [Change impact](change-requirements.md) to inspect expected checks, resolve missing asset information privately and compare previous assessments. Check the impact again on the merged version before confirming handover.

## Enable the workflow

Keep admin and runner versions aligned. Start with a [configured workspace project](project-setup.md) and [protected action history](action-history.md). Existing installations need no migration. Without `featureRepositories`, there are no selectable targets. [Enable review](feature-review.md) for each repository individually and grant only the necessary proposers access. A shared repository requires editing rights across all attached projects.

| Interface | Responsibility |
| --- | --- |
| [Workspace endpoint](../admin/workspace-feature-api.ts) | `GET /workspace/features` supplies permitted targets and a request token. Authenticated POST actions reopen or save private versions, preview both changes, request review, validate and request handover. Stale versions must be reopened. |
| [Source and policy services](../admin/workspace-feature-scope.ts) | `QueueSources.notebook` resolves pinned decisions and their current release. `QueueSources.features` supplies an optional repository adapter, policy evidence, trusted evaluator and scoped handover controls. Register equivalent checks on the worker. Missing authority holds the affected operation. |
| [Review worker](feature-review.md) | Only the runner can publish the two-file change. The normal GitHub worker rechecks the saved proposal. Integrations requiring custom source or policy services must supply them to the worker's review guard as well. |
| [Feature checks](feature-checks.md) | Run the trusted assessment against the same default-branch commit. A changed head, source release, grant or policy requires revalidation. An assistant cannot grant publishing authority. |
| [Handover worker](feature-handover.md) | Register the recording receiver and worker separately on test or staging. Reserve the route before the factory label becomes visible. A held supervised submission cannot switch to Legacy. Independently eligible Legacy work keeps its normal route. |
| [Delivery reader](delivery-handover.md) | Resolve a contribution through its pinned specification and independently verified typed issue. Progress and engineering evidence can refer to this same issue. Confirmation alone says nothing about build or acceptance. |

## Verify and roll back

```sh
node --test runner/feature-*.test.ts
node --test --test-name-pattern="#195|#242" admin/main.test.ts runner/supervised-handover.test.ts
```

The isolated tests cover the feature graph and shared checks, two-file review, changed permissions and revisions, reservation, lost acknowledgement, link visibility and duplicate issue numbers in different repositories. For the [roadmap checks](https://github.com/thorsten-reitz/software-factory/issues/130), repeat the browser steps by keyboard and pointer in English and German, light and navy, with 200% text size. Verify visible focus and readable status. Reload after saving. Check a refused transfer and ensure no private note or delivery detail appears in either file or the issue.

Before rollback, pause new submissions and reconcile pending reviews and handovers. Keep the private drafts, review and handover journals, contribution history, signing secret and independent witness together. Follow [review recovery](feature-review.md#recovery-and-rollback) and [reservation recovery](supervised-handover.md#verify-and-recover). Remove the optional registrations before restoring the previous services. Verify existing direct delivery links and independent Legacy work. Reverting the software cannot undo a published PR or merge.
