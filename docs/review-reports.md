# Compare the planned and observed impact of a PR

A builder reports that two disconnected roads were counted correctly. An independent verifier then finds two loops that the implementation counts as one. The build example, the counterexample and the current CI result all remain available to authorised readers. A successful workflow run cannot resolve the disagreement.

[#214](https://github.com/thorsten-reitz/software-factory/issues/214) extends [supervised reporting](supervised-reports.md) with optional private data for the [review findings reader](review-findings.md). It uses the existing check, build and acceptance jobs. The factory still uses the original status transitions, GitHub comments, human approvals and CI gates.

## Instructions for an opted-in job

**Specification or clarification.** The [specification evaluator](../runner/spec-assessment.ts) can return an optional `impacts` array. Give each prediction a stable key and applicable [perspective IDs](review-findings.md). Include the expected change, why it matters, affected criterion IDs, shareable example IDs, assumptions and unanswered questions. Keep independent scenarios, probes and their answers in the checker's private channel.

```json
[{
  "key": "road-import", "perspectives": ["product-delivery-domain"],
  "change": "Count disconnected road components.",
  "relevance": "A broken route can leave a town unreachable.",
  "criteria": ["AC-1"], "examples": ["two-roads"],
  "assumptions": ["The network is undirected."],
  "questions": ["How should loops be counted?"]
}]
```

The [checked specification](../runner/supervised-specification.ts) pins this projection. Select the returned `impactBriefDigest` in the reviewed build profile and matching disclosure grant to include it in builder input. A grant covering only `briefDigest` still sends only the criteria. Independent acceptance can read predictions alongside the private scenarios from its own eligible session. An absent or invalid forecast leaves the prediction unknown.

**Build.** Compare the approved plan against the complete base-to-head diff. Reuse a key when describing the same impact. Use a separate finding for an unexpected dependency or a change to the error display. Include only relevant perspectives in a single report. Link files by changed Git paths and tests by actual control IDs. A reader can resolve these against the precise revision. Leave `checks` out when there is no matching original. A builder's reported pass alone stays untested.

```json
{
  "format": "factory-impacts/v1",
  "findings": [{
    "key": "road-import", "perspectives": ["product-delivery-domain"],
    "change": "Count disconnected road components.",
    "relevance": "The user needs to know which parts are reachable.",
    "checked": "Counted two disconnected roads.",
    "uncertainty": "More complex road networks remain untested.",
    "request": "Check networks with loops.",
    "claims": [{"kind": "fact", "text": "The two-road example returned two."}],
    "result": "passed", "files": ["src/roads.ts"],
    "criteria": ["AC-1"], "examples": ["two-roads"], "checks": ["tests"]
  }]
}
```

**Independent acceptance.** Use the same finding key and one criterion per finding. Describe the actual observation, remaining uncertainty and requested action. Omit `checks`. The [acceptance adapter](../runner/review-acceptance.ts) selects every original example for that criterion, including any counterexample. The proposed result must match those observations. The verifier cannot attach another job's check, choose only passing examples or substitute a CI run. Keep the original public outcome and its usual human-readable body.

For a terminal v1 build or acceptance event, append `--review-file /work/review.json` to the existing `factory-report` command. Use a separate, regular UTF-8 JSON file of at most 64 KiB directly under the work directory or current directory. Keep it outside the repository. Never copy private review material into the public body, PR description or summary. Omit the option when there is no comparison. The existing queue limits take precedence. The status mirror and public event projection discard the private object.

## Runner and My Work integration

1. Register an optional [ReviewArchive](../runner/review-archive.ts) as `ReportHost.impacts` with the current #213 reader and a trusted source lookup for each origin. Pin the canonical private packet or forecast as the first source, together with all contributing sources and their restrictions. Resolve these independently of the worker. Require workspace use at destination `review`, current rights to the originals, and confirmation of any obligations and deployment restrictions. No worker or browser can register a source or a grant.
2. Send the original v1 event with the supervised session through `publishReport`. The host checks the public report first. After the effects are observed, the [supervised adapter](../runner/supervised-impacts.ts) reopens the lease, published PR, checked plan, changed paths and original tests or acceptance. The optional import has its own replay key. A changed private packet cannot cause another GitHub write.
3. For a registered v1 workflow without a linked factory specification, call [recordImpacts](../runner/review-reports.ts) with the private event and a trusted resolver for the confirmed attempt, producer, diff, issue, PR, commits, tests and observation time. Omit `plan`. The existing Legacy handler has no registration and continues to publish its normal projection. Never infer a supervised job from a label or from the attachment.
4. Register `QueueSources.reviewReports` for that repo and PR with `archivedReviews(archive.host)`. The existing My Work list and direct PR lookup use [the summary reader](../runner/review-summary.ts). Only `evidence.impacts` is added. It contains base, head, synthetic status and authorised findings with opaque IDs, perspectives, expectation, claim and verification. Detail text stays in the private reader. Current access to retained acceptance evidence is checked through [PR history](pr-review-history.md).

| Question | Interpretation |
| --- | --- |
| Was it planned? | A matching prediction is anticipated. A new build key alongside visible predictions is unanticipated. Without a visible plan the answer is unknown. |
| Was it checked independently? | A verified original for the same revision and criterion can confirm or contradict the claim. A counterexample contradicts a pass. Incomplete coverage cannot confirm a pass. Missing evidence leaves a claim untested. Conflicting observations stay explicit. |
| Did the PR move? | A new head or base removes prior accounts from the current comparison. Earlier reports require a retained grant. Missing, inaccessible or invalid reports produce no private text or hidden counts. |

## Upgrade, recovery and rollback

Upgrade the host parser before enabling the option in a job image. The protocol remains v1. Older parsers reject unknown fields. No migration, live receiver, additional privileges or automatic activation is required. Test the registration with a recording first. The reader and producer are opt-in host adapters. This change adds no browser view or admin write path.

If the public outcome is uncertain, use the [existing reconciliation procedure](supervised-reports.md). Once confirmed, inspect the private import status. `recorded` and `replayed` identify the same immutable report. `attempt`, `scope`, `unsupported`, `invalid`, `restricted` and `conflict` isolate rejected data without logging its content. For `unavailable`, restore access and retry the same event and source pins. Preserve private originals, index checkpoints and the independent action witness together. Never delete a checkpoint to repeat a write.

For rollback, stop offering the option and drain queued v1 events using the compatible reader. Remove the two optional registrations before reverting the runner and image. Keep protected history intact. Verify normal reporting and GitHub approval separately.

## Verification

Use Node 24 and isolated fixtures. Run `node --test runner/review-*.test.ts runner/report-*.test.ts runner/supervised-*.test.ts runner/spec-assessment.test.ts admin/workspace-pr-evidence-api-tests.ts`. The [road replay](../runner/review-reports.test.ts) covers two unexpected changes, a disputed pass, unchanged CI, duplicate and stale attempts, an interrupted import, denied sources and an unlinked change. [Linux CI](../.github/workflows/session-isolation.yml) also exercises the [supervised container journey](../runner/supervised-publication.test.ts) and Bash command. No live GitHub writes or inference calls are needed for these checks.

The [request-only console](decisions/admin-page-only-writes-requests.md) stays unchanged. The My Work change is a read-only response field. Browser loading, language, theme, motion, focus, pointer and zoom checks apply to the visible review in [#215](https://github.com/thorsten-reitz/software-factory/issues/215).
