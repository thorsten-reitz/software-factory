# Run a guided release rehearsal

A registered release check opens in **My Work → Release rehearsals** or **Projects → Delivery → Release rehearsal**. The [independent controller](staging-controller.md) retains the [private run record](rehearsal-record.md) during restarts and rollback. The operator can leave after requesting the run. Nobody needs to watch a timestamp or copy an issue number.

## Try two recordings

In an isolated checkout with Node 24 and Git, start the local demo once. The optional `lost` mode drops the first successful browser reply. Both modes interrupt the #137 issue response.

```sh
node scripts/workspace-guided-demo.ts 0 lost
```

The three loopback links simulate separate signed-in people on the same controller. These fixed identities exist only in the demo. Keep the demo on loopback. It uses synthetic repositories, in-process receivers and temporary storage. Stopping it removes its data. Restarting this demo starts a fresh controller.

1. As **operator**, open the candidate and inspect the commit, prior version, installation, recipients and ceilings. Start timing under **Effort** and include the time spent selecting the candidate. Confirm rollback to the displayed baseline and choose **Request rehearsal**. If the reply is lost, **Refresh evidence** reads the saved request.
2. The **project owner** independently approves model calls, repository access and publication. The demo operator also has this role. Review each scope and its consequences. Do not approve a different target or a higher ceiling by editing the request. Cancel and register a new reviewed plan instead. Stop the coordination timer before leaving.
3. Close the page. The worker observes the running candidate before exercising it. It collects the answers, Legacy evidence and disposable handover, verifies recovery and retires the installation. The assigned **independent reviewer** returns through My Work. Check the four answers against the citations and choose each edit. A saved choice survives refresh. Confirm both decisions once. This exercise requires one acceptance and one rejection. Different choices are preserved and fail that check.
4. Reopen the record to inspect the originals and the teardown receipt. The reviewer can mark the redacted summary reviewed. Each participant, including the consultant, confirms their own [effort breakdown](guided-effort.md). Include failed attempts, recurring setup and corrections. The private report omits identifiers and content. Sharing it needs a separate decision.
5. After completion the demo offers a second fresh run for the same candidate. Use the new request in My Work. Repeat without changing scope. The previous run stays accessible. A recording cannot qualify the live 30-minute target, authorise release or prove live engineering.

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

Refreshing or reopening a run reads its progress. A lost browser reply never resends a request. A committed dispatch claim can only be observed by ID after interruption. A missing original is a hold. Do not repeat a paid call or publication. Restore the observer or reconcile its retained receipt. Inspect **Isolated staging** for residual resources. Reconcile a failed teardown only after verifying ownership. Expiry, cancellation or revoked access stops ordinary work while the separate retirement authority still applies. A prepared final record can be acknowledged after restart without executing the exercise again.

To back out, stop accepting new guided requests, cancel or drain current runs and verify removal, revocation and the final record. Preserve all controller evidence. Stop the worker and roll back the controller workspace and worker together. Never point an older worker at active guided requests. The [#233 CLI](workbench-release.md) remains available for independent diagnosis. Do not use it to replay uncertain work.

## Verification

Run the guided tests in an isolated checkout. Linux CI also runs the browser checks with keyboard and pointer, English and German, light and navy themes, reduced motion and 200% text size.

```sh
node --test runner/guided-*.test.ts
```

The recording tests cover two consecutive cycles, a second identity, dropped replies, interruption during attachment, stale head, missing authority, restricted receivers, unavailable live sources and cleanup reconciliation. Live spend, installed-pool verification and human time are outside synthetic CI. Record those separately for each milestone and retain the private originals. Do not infer human effort from test duration.
