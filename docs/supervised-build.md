# Check a specification and verify a local change

[PROJ-59 / #246](https://github.com/thorsten-reitz/software-factory/issues/246) connects a [claimed handover](supervised-pickup.md) to the [isolated checkout](supervised-checkout.md) and [engineering evidence](engineering-evidence.md). The host runs an offline rehearsal with synthetic OFF data. It has no live registration, repository credentials, push, merge or deployment capability. The [operator console](decisions/admin-page-only-writes-requests.md) remains request-only.

## Check the reviewed task

Call [`checkSpecification`](../runner/supervised-specification.ts) from the running check session. The host reads the merged specification at the approved path and commit through the guarded checkout. It checks the handover, current dependency revision, project grants, worker and lease. The independent evaluator receives the exact text, [pre-check rules](../local-skills/to-factory/check-rules.md) and [playbook](../playbooks/factory.md). The trusted host supplies the evaluator and dependency observations. The [fixture](../runner/supervised-build-fixture.ts) records a deterministic review and makes no model request.

| Check result | Next action |
| --- | --- |
| Rejected | The author revises the specification and obtains a new review. |
| Clarification | The owner resolves the questions or missing references on the same #137 work item. |
| Waiting | Resolve the open dependencies and request a fresh check. |
| Approved | Start a separate build session with the confirmed check as its predecessor. |

The checker stores its review and independent scenarios in a private witnessed checkpoint. Each acceptance criterion needs a scenario. Only a separate eligible acceptance session (#249) can retrieve them through `acceptanceScenarios`. The builder receives a canonical JSON brief containing the numbered criterion and edge-case lines, including any examples or references on those lines. The adapter supports the English and German template headings and single-line AC, AK and EC entries. Unsupported layouts hold for review. Other sections, comments, findings and scenario files stay outside the builder's inputs. The host replaces the specification in the isolated tree before the first builder read, model request or test. The original specification remains unchanged in Git.

## Build and verify

Bind the approved profile to the worker via `checkoutRevision`. Pin the brief digest, parent setup digest, scanner revision, Linux image ID, timeout and ordered checks in `profile.build`. Include every required test file in the immutable input list. The verifier reads `.factory/setup.json` directly from the parent. Its full set of named checks must match the approved commands. For example, the road fixture uses the following configuration.

```json
{ "checks": { "roads": "node --test tests/roads.test.cjs" } }
```

1. Call [`buildCandidate`](../runner/supervised-build.ts) with the new owner lease and a trusted driver. The host derives changes from actual file contents. Only existing, explicitly editable text files may change. Protected paths, scanner exceptions, changes outside the list, empty changes and builder-supplied verdicts cannot pass.
2. The host computes the full tree against the exact parent in a disposable Git index. It reconstructs the approved view, checks its digest, then runs [Gitleaks](../runner/candidate-scan.ts) over every selected file including every edit. It checks the binary, report, exit status and byte coverage. A failed scan skips execution. The directory scan covers the selected view only. Any required history or publication scan remains a separate gate for #248.
3. The [verifier](../runner/candidate-verification.ts) runs each pinned Node test with the TAP reporter in a fresh read-only container under the same session limits. It checks the report and the observed container exit. Missing, truncated or skipped results cannot pass. No package installation, shell or host test fallback is supported. Budget for both verification passes and the 60-second pickup lease.
4. Inspect the private verification record for the exact revision, command, outcome, time, actor, policy, input and tool identities. Test output is represented by a digest. Raw console output, scanner findings and scenario text stay out of shared evidence. Each #243 observation expires after one hour and retains the recording route. #138 must evaluate applicability independently.
5. The [publication host](supervised-publication.md) uses `verifiedCandidate` to obtain the current verified edits. For rework it checks that the delta from the last confirmed head yields the same full tree. The host calls `bindCandidate` on the actual local commit. It requires exactly one matching parent and the full frozen tree and repeats the scan and tests. `boundCandidate` returns current commit-specific evidence while ownership remains valid. Commit metadata and each destination require separate approval. No recording satisfies a live gate.

## Verification

Run with Node 24 and Git from the repository root.

```sh
node --test runner/supervised-build.test.ts runner/spec-assessment.test.ts runner/candidate-*.test.ts
```

On Linux, provision the pinned scanner as in [CI](../.github/workflows/session-isolation.yml), set `FACTORY_GITLEAKS` to its absolute path and `FACTORY_GITLEAKS_SHA256` to its verified binary digest. Set `FACTORY_DOCKER_TEST=1` with a local Docker daemon to exercise the real tools. The [road tests](../runner/supervised-build.test.ts) cover dependency waits, clarification, changed approvals, private markers, fabricated success, a scanner finding, a disconnected graph, corrected rework and a changed commit. The local repository has no remote. Interaction and browser loading tests (#130 D1) do not apply to this runner-only change.

## Upgrade, recovery and rollback

**Upgrade.** Install the checker, pickup, checkout and verifier together. No schema migration or new credentials are needed. Keep live registrations disabled. Verify the approved image, scanner and protected session history in a disposable installation first. Unsupported checks, missing tools or an unavailable witness hold the attempt.

**Recovery.** Stop affected writers and follow [checkout recovery](supervised-checkout.md#upgrade-recovery-and-rollback). Preserve the private sessions, action history, independent witness, Git objects and limit reservations together. Inspect `checkoutRecord`, `candidateHistory` and the bound reference before retrying. A repeated confirmed binding returns the same reference. An incomplete intent requires reconciliation. Never reset a journal or substitute a previous success. Each replacement needs a new reviewed attempt. Failed attempts retain path and content digests, tree identity and observed outcomes without retaining suspect edits. A checkpoint exceeding the 2 MiB session limit holds the job.

**Rollback.** Pause pickups, drain or cancel recordings, verify container and temporary directory cleanup and remove the registrations before reverting the runner. Preserve the protected issue exclusions and private evidence. Check an independent Legacy issue before resuming.
