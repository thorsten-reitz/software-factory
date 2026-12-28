# Independently verify a published implementation

[PROJ-62 / #249](https://github.com/thorsten-reitz/software-factory/issues/249) adds an acceptance run to the synthetic OFF rehearsal on test or staging. It consumes a [checked specification](supervised-build.md), the [published implementation](supervised-publication.md) and a new [pickup](supervised-pickup.md). The runner operates without the review UI. The [operator console](decisions/admin-page-only-writes-requests.md) remains request-only.

## Reproduce the domain example

A developer tests two disjoint road segments and a third segment joining them. Counting vertices minus edges works on these acyclic networks. It fails when two disconnected groups each form a loop. Every endpoint matches another endpoint, yet there are two connected components. The [integration test](../runner/supervised-publication.test.ts) demonstrates the first implementation passing its own tests, failing independent acceptance, then passing after a corrected commit on the same PR.

The checker stores each private scenario with a criterion and a bounded data example in the witnessed review. The first supported example calls a CommonJS function with pairs of numeric road endpoints and expects a nonnegative integer component count. The expected result stays with the verifier. Only the acceptance process sees the input. The builder receives the existing criteria brief. Rework feedback identifies the failed criterion and the behaviour to fix. It contains no private graph, expected value, test source, transcript or output.

## Host sequence

1. Complete the build and its [report](supervised-reports.md). Retain the original publication receiver as `PickupHost.implementation`. Confirm a separate acceptance pickup with its own session and the assessor identity pinned by publication. Bind the reviewed `checked` and `publication` references, image digest and timeout in `profile.acceptance` before approving the worker revision. Supply the original source grants, including the specification and module paths. Leave model, test override and editing capabilities disabled.
2. Call [`verifyImplementation`](../runner/supervised-acceptance.ts) with the checkout host and acceptance lease. The host verifies the handover, reviewed specification, dependencies, predecessor, actual PR, parent, tree and head. It refuses a missing scenario, unsupported example or changed source. A pending human question holds work until the reviewed answer is confirmed through `continueReport`.
3. Each example gets a clean, read-only checkout of the approved module at the observed head. The pinned Linux container has no network or repository credentials. The host compares a complete, single-use numeric response against the private expectation and checks process exit. It applies the normal session, tool and usage controls. It runs every scenario independently and takes no credit for builder tests, CI or a reviewer's assertion.
4. The runner imports an original [#243 observation](engineering-evidence.md) for each example. It binds the assessor, scenario digest, specification, publication, session, attempt, PR and head. The private journal retains the decision and evidence references. `acceptanceFeedback` prepares a bounded English or German report. Submit the matching reviewed plan and event via `publishReport` with the original implementation receiver. Each outbound effect still requires exact disclosure approval.
5. Use the confirmed decision reference with `completePickup`. The scoped `pickupView` shows the result, remaining returns and next actor. The host can read `currentAcceptance` for #250. A changed head, edited PR, newer attempt, lost grant, stale decision or expired proof invalidates that projection. A recording always has `tested: false`. Remote checks, human review, merge and deployment remain separate.

| Decision | Pickup outcome | Next action |
| --- | --- | --- |
| Accepted | Passed | Review the independent evidence and obtain the required remote checks. |
| Rework | Rework | Start an explicitly approved build linked to the failed acceptance. Publish to the same PR and repeat acceptance in a fresh session. |
| Unresolved | Failed | A human reviews the failed criterion. The runner cannot schedule another automatic return. |
| Interrupted | Failed if the interruption was recorded and reported | The operator inspects the missing evidence and reconciles the attempt. |

The [existing limit](decisions/acceptance-stays-independent.md) counts confirmed rework returns since approval. The default is two. Zero sends the first failed acceptance to a human. A final successful attempt can still pass.

See [Inspect an implementation PR](supervised-pr-evidence.md) for the current CI results, review permissions and outstanding human decisions.

## Verification and recovery

Run the following with Node 24 and Git. Enable the pinned Gitleaks and Docker settings from [Linux CI](../.github/workflows/session-isolation.yml) for the container and publication tests. No model service or live GitHub credentials are required.

```sh
node --test runner/acceptance-sandbox.test.ts runner/supervised-acceptance.test.ts runner/supervised-publication.test.ts
```

The fixtures cover a false builder pass, interrupted output, stale revisions, lost replies, shared access, human clarification and exhausted rework. Browser interaction and loading checks in #130 D1 and D2 do not apply to this runner-only change.

**Upgrade.** Pause protected pickups, drain earlier recordings and install the checker, checkout, publication, reporting and pickup services together. Rehearse with newly checked examples and a freshly confirmed publication. Older recordings without the required pins cannot supply them retrospectively. Keep live registrations disabled.

**Recovery.** Retain the receiver, approved plan, original report event, Git objects, private snapshots, action history, usage reservations and independent witness. Reattach to the same attempt within the existing lease rules. Replaying a completed verification rechecks its evidence. An intent with no result holds for operator investigation. Reconcile an uncertain report against the original receiver before advancing. Never erase a journal or reuse a prior head's success.

**Rollback.** Pause new work, reconcile pending effects, drain or stop the recordings and remove their registrations before reverting the runner. Keep protected issues excluded from Legacy, preserve all evidence and confirm an unrelated Legacy job still works. No live rollout is included.
