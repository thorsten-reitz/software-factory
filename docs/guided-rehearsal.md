# Run a guided release rehearsal

A registered release check opens in **My Work → Release rehearsals** or **Projects → Delivery → Release rehearsal**. The [independent controller](staging-controller.md) retains the [private run record](rehearsal-record.md) during restarts and rollback. The operator can leave after requesting the run. Nobody needs to watch a timestamp or copy an issue number.

## Try two recordings

In an isolated checkout with Node 24 and Git, start one local demo. Keep it running for both recordings.

```sh
node scripts/workspace-guided-demo.ts
```

**Open the first link only.** Choose the rehearsal in **My Work**. **Current step** shows who acts now and who takes over. Follow **Open demo as …** to change views on the same run. If you close the page, the three printed links let you return through My Work.

**Timing is automatic** for your assigned selection, approval and review tasks. Work through the steps without starting a timer. Each handover ends timing for that task.

| Demo view | When to use it | What to do |
| --- | --- | --- |
| **Operator + project owner** (`owner`) | 1 · Request | Check **Scope, recipients and limits**, including the commit, installation and rollback version. Confirm rollback and choose **Request rehearsal**. |
| **Same view** | 2 · Approvals | As project owner, review and approve model spend, repository access and publication separately. A changed target or ceiling needs a new plan. |
| **Automatic** | 3 · Checks | After the final approval the worker verifies the candidate, exercises the assistant and Legacy job, recovers an interrupted #137 handover and checks teardown. Open the reviewer link now or return later. Waiting adds no automatic effort. |
| **Independent reviewer** (`author`) | 4 · Review | Compare the four answers with their sources. To exercise both controls, **accept one edit and reject the other**, in either order. Choices survive refresh. You can change either until you choose **Confirm both decisions**. |
| **All three views** | 5 · Finish | Check the result and teardown. The reviewer can inspect and mark the redacted summary reviewed under **Evidence**. Under **Time**, check your estimate and confirm once, even if you have two roles. |
| **Consultant** (`contributor`) | Time only | There is no approval or edit decision. If you did no work, select **I spent no time on this run** and **Confirm zero effort**. This affects the effort report only. |

If you see zero after doing work, open **Time → Check your times and counts** and enter the missing seconds. Include work outside the browser, failed attempts and recurring setup. See [how to measure effort](guided-effort.md) for pauses, manual timers and corrections. The summary and effort report are private. Sharing either requires a separate decision.

Return to **My Work** as operator. Choose the new **Request rehearsal** for the same candidate and repeat without changing scope. The previous run remains available while the demo runs. An older failed recording with two accepts or two rejects stays failed. After verified cleanup, start a fresh request to exercise both choices. If cleanup is uncertain, follow [recovery](#recovery-and-rollback) first.

The three identities and handoff links exist only in this loopback demo. It uses synthetic repositories, local receivers and temporary storage. Stopping it removes the recordings.

To practise recovery, start with `node scripts/workspace-guided-demo.ts 0 lost`. Request the rehearsal once. The controller saves the request and the demo drops its reply. The browser checks the original request automatically. Expect **Request recovered** and **0/3** permissions approved. The checks have yet to start. Continue with the three owner decisions. Both modes also simulate the separate interrupted #137 handover.

On an installed controller, people sign in separately and use **My Work**. The operator and project owner may be different people. Only the assigned owner sees the approvals. A recording cannot qualify the live 30-minute target, authorise release or prove live engineering.

## What changed since #233

| Earlier manual handoff | Guided operation | Human responsibility |
| --- | --- | --- |
| Prepare a server, switch shells, install a release | #287 checks the approved profile, observes baseline and candidate digests and runs the upgrade under hold | Operator confirms the exact rollback destination |
| Authorise access and run each assistant turn | The controller binds three decisions to one candidate, policy, audience, grant revisions and deadline. The read-only pilot uses the fixed public road guides | Owner decides each scope. Reviewer checks content and edits |
| Paste the Legacy issue number and wait for the next clock second | A separate publisher submits one approved disposable issue between turns. A separate observer checks its author, label actor and time, unique PR, stable head, acceptance and required CI | Investigate an exception or changed head |
| Reconstruct a specification handover | The recording drives the real #137 HTTP handlers, simulates specification review, loses the issue reply and recovers one decision and issue. It checks a restricted excerpt against model, issue, PR, report and push receivers | Formal live GitHub specification review remains explicit |
| Collect OFF proof | The #252 reader checks a separately authorised supervised attachment, current PR, independent acceptance, exact-head CI, tested and review decisions and independent domain result | Domain review and implementation merge remain human decisions |
| Restore, roll back and assemble a report | #251 and #287 verify the fenced restore, rollback and cleanup. The worker attaches receipts, then #286 generates the redacted draft | Inspect any remaining hold and review the draft. Production requires a separate decision |

## Register once, refresh evidence per candidate

Upgrade the controller workspace and its [separate worker](../scripts/rehearsal-staging.ts) together. Preserve its data directory and independent witness. Existing #286 records without `guidance` continue to use their original controls. The service has no network or repository credentials. It can run recordings. **The shipped service has no live exercise adapter.** Registering a profile alone cannot start a live run.

- Follow [#287 onboarding](staging-pool.md) for the approved broker, independent observer, staging-only identities and cleanup grant. Test two installed-controller cycles, lost provisioning acknowledgement and restart. Verify the v0.6.2 path, actual image IDs, cost, removal and credential revocation independently.
- The trusted #286 collector registers a fresh source and exact passing CI. Set the optional [guidance fields](../runner/rehearsal-evidence.ts) to the approved provider, model, call limit (8–16), model ceiling in EUR cents, and three distinct assistant, publisher and observer identity aliases. Include the reviewed, disposable `legacyRepo` for live operation. It must differ from the supervised repository. Include both in the source access intersection. The assistant sees only approved guides, prompts and the synthetic draft. Keep secrets outside this data. Register an operator, owner, consultant and independent reviewer. The new decisions cannot expand the original grants.
- A separately installed [exercise host](../runner/guided-worker.ts) supplies bounded start and read-only inspection on the independent controller. Use [guidedTurns](../runner/guided-turns.ts) on the approved staging installation under its exact reservation. Bind the fixed issue content and recipient, complete observer responses, original journal and spending limits before dispatch. Preserve operation IDs and receipts across restarts. Fence deferred work at expiry. Return only verified facts for this operation, including the independently verified handover. Never run the synthetic exercise for a live source.
- Supply [OFF observations](../runner/guided-handover.ts) only from a separately authorised #252 source. Preserve the observed candidate inventory through teardown. Missing live readers, #283 decisions or domain evidence leave their checks pending. #285 can consume the #286 delivery record. The #139 timeline and #212 review surfaces are separate roadmap items. This workflow neither simulates their availability nor issues a merge or release decision.

## Recovery and rollback

After a lost reply to a guided action the browser reads the current state without repeating the action. **Request recovered** confirms a match to the initiating operator’s original request. If the read also fails, choose **Check request status**. If the outcome remains unconfirmed, check the saved decisions with the operator before acting. Verify your time separately and correct any gaps.

During a handover, **Current step** names the next person and explains whether you need to act. The browser checks again automatically if a background refresh times out. If the connection stays unavailable, choose **Reload status** once it returns. A restricted run requires an access check. In **Evidence**, a pending check still awaits a result. **Required evidence missing** means a required permission or original record is absent.

A committed dispatch claim can only be observed by ID after interruption. A missing original is a hold. Do not repeat a paid call or publication. Restore the observer or reconcile its retained receipt. Inspect **Evidence → Staging and cleanup** for residual resources. Reconcile a failed teardown only after verifying ownership. Expiry, cancellation or revoked access stops ordinary work while the separate retirement authority still applies. A prepared final record can be acknowledged after restart without executing the exercise again.

To back out, stop accepting new guided requests, cancel or drain current runs and verify removal, revocation and the final record. Preserve all controller evidence. Stop the worker and roll back the controller workspace and worker together. Never point an older worker at active guided requests. The [#233 CLI](workbench-release.md) remains available for independent diagnosis. Do not use it to replay uncertain work.

## Verification

After a recording, check **Time** in each view. The operator should see selection and approval time. The independent reviewer should see review time even without starting a timer. A consultant who did no work should see zero. Check **Team effort** for machine wait and elapsed time.

Run the guided tests in an isolated checkout. Linux CI also runs the browser checks with keyboard and pointer, English and German, light and navy themes, reduced motion and 200% text size.

```sh
node --test runner/guided-*.test.ts
```

The recording tests cover two consecutive cycles, a second identity, dropped replies, interruption during attachment, stale head, missing authority, restricted receivers, unavailable live sources and cleanup reconciliation. Live spend, installed-pool verification and human time are outside synthetic CI. Record those separately for each milestone and retain the private originals. Do not infer human effort from test duration.
