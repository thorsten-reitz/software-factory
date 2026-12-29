# Decisions at the point of execution

[#283](https://github.com/thorsten-reitz/software-factory/issues/283) connects the [applicable controls](change-requirements.md), [original checks](original-checks.md) and [PR history](pr-review-history.md) to the [engineering decision contract](engineering-evidence.md). A reviewer may inspect a published PR while a skipped mandatory check holds the release. Formal review and merge stay in GitHub. Production approval stays with the environment owner.

## Read a decision

In **My Work**, open a watched PR and expand **Revision and enforcement details**. Each operation has its own coverage. **Monitored only** means the runner can read evidence from the source. **Unavailable** means it has no verified authority for the operation. Neither state promises that an external request would be rejected. No admin write, credential or workflow dispatch is added.

The trusted service reopens `installedTransitionHost(cfg, repoId, pr)` from the [collector](../runner/check-collector.ts) on each request. An absent host or decision holds the operation. Call `engineeringDecision(host, operation)` for the strict v1 exchange or `host.report(operation)` for an authorised internal explanation. The latter joins the same decision to its facts, coverage points, expected controls, reasons, responsible roles and next actions. Keep that private report inside the service. Recheck reader grants before projecting any observation or its time.

| Operation | Minimum evidence and conditions |
| --- | --- |
| Publish a PR | The exact candidate, witnessed build tests and secret scan, plus applicable disclosure and access requirements |
| Invite review | The publication observed on the exact PR head plus mandatory review requirements |
| Mark tested | Build checks, publication, CI and independent acceptance of the same change |
| Merge | Tested requirements and current independent human approvals, including any additional merge controls |
| Release | Tested and merge requirements, the exact artefact and release controls. A watched PR also needs a verified merge and packaging boundary |

The [resolver](../runner/transition-policy.ts) binds the authenticated actor, current workspace and policy, subject, effect, operation, assessment, requirements, coverage and witnessed evidence. A matrix requires every bound job of a mandatory control. An unbound mandatory control holds the request. An optional example or scoped exclusion cannot stand in for another required result. The original CI revision remains the head or the synthetic merge on which it ran.

Decisions last at most one minute and end sooner when required evidence or the registration expires. The [history adapter](../runner/transition-history.ts) resolves the last accepted verifier run and exact original observations. A review must still be current in the GitHub roster and cover the assessed scope. For this pilot the earliest required approval expires at the registered evidence TTL after submission, capped by the watch expiry. Polling does not renew it. Obtain a fresh review when necessary. A withdrawn decision, change of head, lost source or revoked grant invalidates dependent decisions. Legacy work keeps its existing path. Neither Legacy nor a recording proves supervised readiness.

## Where enforcement applies

The [operation boundary](../runner/transition-boundary.ts) is synchronous. An authenticated host owns the actor, operation, source resolver, expected effect digest and fixed destination. The client can supply only a fresh request ID and the subject digest returned by the service. The target must independently verify the expected effect when it writes and read back the resulting digest. Never accept a decision, role, destination or check result from a client.

1. Resolve the current policy and original proof and record the allow or hold in [protected history](action-history.md).
2. Check the destination, resolve again and compare the scope, evidence, rules, expiry and authority immediately before claiming the effect. A changed input holds the request even after a successful preview.
3. Persist a single dispatch claim, apply at most once, and separately record the independently observed result. Read back the witnessed claim before reporting a completed effect.

A held request stays held. Retry deliberately with a new ID after correcting the missing proof. An uncertain dispatch must be reconciled against its target. Never resend it because the response was lost. A duplicate reconciles to the original claim. A decision or dispatch alone cannot prove that an effect occurred.

**Current coverage.** The installed GitHub watch is read-only. The enforcing implementation is exercised on a disposable local release target with an independent process and no UI. The [#243 recorder](../runner/engineering-gates.ts) remains a separate simulation. Neither its receipts nor a successful local test can mark a real branch, pipeline or environment as enforced.

The service derives coverage from a retained, single-use rejection receipt for the same installation, operation, principal, subject, policy and effect. Withholding a request solely because enforcement is unverified cannot qualify the authority. The installer must independently observe zero outward effects before registering the receipt as proof. Missing mandatory coverage holds readiness. For each live boundary, arrange a separately authorised staging test with the repository or pipeline owner, verify direct denial and the unchanged target, supply fresh proof and verify one controlled retry. There is no live adapter, automatic merge, production approval or exception route in this change.

For [#284](https://github.com/thorsten-reitz/software-factory/issues/284), `BoundaryCoverage` and `TransitionPlan.requires` reserve separate packaging, deployment and rollback points. These points remain unavailable until their own authority can verify the environment, digest and operation. They cannot be invoked as v1 operations. The [watch adapter](../runner/transition-watch.ts) reports the current holds to service consumers. Delivery aggregation belongs to #285.

## Verification and recovery

Use Node 24 in a disposable checkout. The [service test](../runner/transition-service.test.ts) starts the test installation itself. No account, provider or network connection is needed.

```sh
node --test runner/transition-*.test.ts
node --test runner/engineering-*.test.ts runner/check-*.test.ts runner/pr-*.test.ts runner/change-requirements.test.ts
node --test admin/workspace-work-tests.ts runner/workspace-security-browser.test.ts
```

- **D1** covers the same PR panel in English and German using keyboard and pointer, both themes and 200% text on Linux. Refresh keeps focus and the disclosure state. There is no new form or animation.
- **D2–D4** cover empty or unavailable evidence, stale subjects, interrupted claims, revoked access, replay and role checks. The separate client first observes a denial and an empty target. It verifies a real check on candidate bytes, withdraws approval after preview, renews it, retries once and compares the target with the original receipts.
- **D5–D6** preserve the [request-only console](decisions/admin-page-only-writes-requests.md), v1 exchanges, human decisions and earlier rehearsal. Live branch and production tests are outside the isolated target's authority.

**Upgrade** the runner and admin services together. Existing watches require no migration. Use the optional history grant for review and acceptance evidence. No new config setting can declare live enforcement.

**Recover** by pausing writers and inspecting the decision, dispatch and observation for the exact request. If history is damaged, restore matching private data, receipts and independent witness using the protected history procedure. Never recreate a missing claim by hand. **Roll back** after reconciling outstanding attempts. Restore the prior services together and keep unverified operations paused. Reverting the reader cannot undo an external effect.
