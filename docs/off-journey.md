# Rehearse the OFF journey for 0.7-C

The [release gate](https://github.com/thorsten-reitz/software-factory/issues/130) ends when a consultant can inspect a tested implementation PR on the real Open Fitness Framework (OFF) target. **Leave the implementation PR open and unmerged.** A human decides about merge later. Production approval is separate.

**Current boundary.** The isolated exercises use recording receivers. This change installs no live engineering provider and grants no permission to run the pilot. The steps below describe acceptance on a candidate that supplies the required browser views and supervised services. If a view, receiver, grant or observation is missing, record the step as pending with an owner. Do not substitute a host API call for a browser task.

## Run the isolated cases

Use Node 24 and Git in a disposable checkout without live credentials. Start with the consultant journey and the separate A, handover and recovery checks.

```sh
node --test runner/off-journey.test.ts runner/workbench-release-journey.test.ts runner/supervised-handover.test.ts runner/supervised-operations.test.ts runner/supervised-reconciliation.test.ts runner/supervised-backup.test.ts runner/supervised-compatibility.test.ts
```

On Linux with Chrome, Docker and the pinned scanner from [Session isolation](../.github/workflows/session-isolation.yml), run the joined test too. Set `FACTORY_GITLEAKS` and `FACTORY_GITLEAKS_SHA256` as in the workflow. The workflow runs both tests on PRs.

```sh
FACTORY_DOCKER_TEST=1 node --test --test-name-pattern='#252' runner/off-journey.test.ts runner/supervised-publication.test.ts
```

The English pointer test starts in Workbench on synthetic issue 42. A project member checks both citations, chooses to count components, accepts two edits and encounters a refusal. At a simulated human review checkpoint the test compares that decision with AC-1 in a separate disposable Git repository. It checks a blocked derivative, reconciles a lost reply to one issue (43), runs the check, build and independent verifier, and observes rework on the same PR (44). The first result misses two disjoint loops. The second counts both. The test imports recorded CI for that head and inspects My Work in the same browser. Expect **Simulation** with merge and release blocked.

The German keyboard test uses a separate recorded PR. Both browser cases use 200% text size and reduced motion, with light and navy themes respectively. Without Linux Chrome the local test exercises only the API. CI requires Chrome. The [Workbench browser regressions](../runner/workspace-security-browser.test.ts) cover refresh, loading and failed requests. Cross-project denial, pending CI, changed inputs and a stale head are checked at the service boundary.

The two disposable workspaces share the decision and reviewed example. The fixtures stand in for project registration, gap discovery, human specification merge and browser handover. The test checks the records used by the timeline and domain review. It cannot verify those future screens, a live engineering runtime, recovery on installed images or real OFF behaviour. The host evidence writer has no interactive controls. Log these limits in the [private record and redacted summary](off-journey-record.md).

## Prepare three separate results

1. **Operator · Pin the candidate.** Start on disposable infrastructure. Open a private record for the staging target, release and full factory commit. Record the installed runner, admin and job digests, policy and provider revisions, UTC time and reviewer. Check the [upgrade and downgrade procedure](supervised-compatibility.md) and [PROJ-64 recovery](supervised-operations.md). Simulated image changes leave actual staging verification pending.
2. **Operator · Check isolation first.** Run the synthetic cases with recording receivers and no live credentials. Repeat with a marked synthetic customer excerpt. Verify refusal and compare the actual model requests, issue bodies, PR content and reports at the receivers. No prohibited bytes may arrive. A hidden button or missing log entry cannot prove refusal. Stop on a leak or incomplete receiver inventory. Never use actual customer data for this probe.
3. **Operator · Obtain separate permissions.** Before each live exercise, record who approved the provider, model, audience and spend, who authorised changes to the named repositories and who approved publication of issues, reports, branches and PRs. Confirm scope and expiry independently. Stop before any operation outside those grants.
4. **Operator · Verify 0.7-A.** Follow the [Workbench rehearsal](workbench-release.md) and retain its [private record](workbench-release-record.md). Verify real model calls, scoped reads and citations, accepted and rejected edits, zero assistant repository writes and an independent eligible Legacy PR on the same host. Keep that PR separate from the supervised OFF result.
5. **Project lead and consultant · Verify 0.7-B.** Use a disposable project and synthetic road data. Complete the browser steps below through handover. Simulate a lost response there and confirm that refresh recovers exactly one linked issue and next actor. Repeat with the restricted synthetic excerpt and verify that public transfer is refused. End this exercise at handover.

Keep the A and B results tied to their candidates. Recheck affected evidence on the integrated candidate before claiming C. Neither a Legacy PR nor a disposable handover completes C.

## Run the separately authorised OFF pilot

The consultant uses a normal project account in the browser throughout. Record any operator intervention.

| Step and actor | Expected observation | Stop when |
| --- | --- | --- |
| 1. Maintainer · Register Common Context through [#173](https://github.com/thorsten-reitz/software-factory/issues/173). | One read-only watch for the approved OFF repository, branch, root and audience. Refresh shows the observed canonical commit and starts no jobs. | The scope, audience or revision differs, or watching enables execution. |
| 2. Project lead · Create the project through [#136](https://github.com/thorsten-reitz/software-factory/issues/136). | Attach existing repositories in place. Check initial roles, personal and service access, inherited restrictions, reviewed FOSS policy and effective routes. Compare prior files, decisions, work and sessions before and after. | Setup requires a manual OFF map, reinitialisation, broader policy or unexpected access. |
| 3. Consultant · Compare requirements and existing checks in [#135](https://github.com/thorsten-reitz/software-factory/issues/135). | Open each exact citation and record its revision and passage. Confirm a missing INSPIRE road-network check. If already covered, choose another confirmed gap. | The gap rests on an inaccessible source or an unsupported inference. |
| 4. Consultant · Agree the behaviour and use [#224](https://github.com/thorsten-reitz/software-factory/issues/224) to draft a test. | Edit the proposal, name the delivery and validate the example below or its agreed replacement. Retain the human decision and citation links. | The expected output, allowed input or domain rule is unresolved. |
| 5. Human reviewer · Review and merge the specification. | Review the feature ID, index, criteria, exclusions and dependencies. Verify the merged path and full default-branch SHA in the approved repository. | The draft is unmerged, a prerequisite is outstanding or the source changed. |
| 6. Operator and consultant · Check eligibility, then confirm [#137](https://github.com/thorsten-reitz/software-factory/issues/137) once. | Verify supervised activation for the exact repository. Preview the merged revision, delivery, outgoing issue, audience and approvals. Confirm one protected reservation, observed issue and next actor. | Legacy could pick up this work, the preview changed or the response is uncertain. Reconcile the original request before proceeding. |
| 7. Consultant · Follow the issue in [Machine Floor](https://github.com/thorsten-reitz/software-factory/issues/139). | Match the handover, issue, sessions, attempts and receipts through specification check, build, any rework and independent acceptance. | A link is missing, a duplicate appears or a recording or Legacy route handled the work. |
| 8. Consultant · Open the PR from My Work and [inspect the originals](supervised-pr-evidence.md). | In #138 compare the current head with the verified commit, applicable scans, independent acceptance and each required CI producer, run, attempt, subject SHA and successful result. Inspect outstanding human decisions. | Evidence is missing, stale, ambiguous, skipped or neutral for a required check. Mark a changed head stale and recheck affected results and approvals. |
| 9. Consultant · Select **Product, Delivery, Domain correctness** in [#212](https://github.com/thorsten-reitz/software-factory/issues/212). | Compare the expected, previous and proposed outputs for the same example. Record the human assessment against the exact PR head. | The result differs from the agreed behaviour, the revision changed or the implementation was already merged. |

The proposed target is [off-checks-inspire-tn](https://github.com/open-fitness-framework/off-checks-inspire-tn). Confirm its identity and scope before use. For a possible example, two disconnected groups of roads can each have matching endpoints. A component counter should report two groups, then one after a connecting road is added. Decide explicitly whether to report connectivity or require a connected network. This example alone establishes no gap or compliance rule.

## Close the rehearsal

Reopen the PR and verify its current head one last time. In the private record retain exact references from source to assessment, the recovery result and each remaining hold, owner and next action. Log where context was lost, what had to be entered again and any manual intervention, including the person needed, time spent and effect on the task. Record an observed clean run explicitly. Leave unobserved steps pending.

On interruption, [drain and reconcile](supervised-operations.md) before retrying. Preserve the latest claims, evidence and independent witness. Follow the [rollback checklist](supervised-compatibility.md) if needed. Disable pilot access when finished. Share only the redacted summary and approved opaque references. Keep source excerpts, private locations, identities, raw payloads, credentials and logs out of public issues and PRs.
