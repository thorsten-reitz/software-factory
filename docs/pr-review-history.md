# Follow a PR through rework, review and merge

[#282](https://github.com/thorsten-reitz/software-factory/issues/282) extends [PR verification](supervised-pr-evidence.md). Open a PR in **My Work** and expand **Revision details** to compare the recorded head and base with earlier revisions. After it leaves the queue, use the saved work item link or the linked contribution in the delivery. The historical panel is read-only. GitHub remains the place for formal review and merge.

| Question | Evidence to inspect |
| --- | --- |
| Who tested the change? | **Build and acceptance history** lists the builder and the independent verifier separately. Each row shows its commit, time and result. A rework starts a separate attempt on the same PR. |
| Who should look again? | **GitHub reviews** names the reviewer, the decision and the affected commit. The renewal reason distinguishes a changed head, base, policy or scope, a request for changes, loss of eligibility, a dismissal and a withdrawal. |
| What landed? | Compare the synthetic merge used by CI with the **Resulting commit**, target branch and merge time. An approval alone cannot establish a merge. A closed PR may have no merge. |
| Was it delivered? | For a [release watch](artefact-evidence.md), compare the tested, published and running digests per environment. Without the corresponding originals these stages remain unknown. |

A specialist assessment in [#212](https://github.com/thorsten-reitz/software-factory/issues/212) cannot supply a formal GitHub approval. The [review findings contract](review-findings.md) links each claim to the revision and the original check that a reviewer may inspect. An unavailable source leaves approval unconfirmed. A verified historical merge can still be shown with its original time during a later outage. Contradictory merge observations hold the result for investigation.

## Enable on a reviewed installation

Start with a registered [original checks watch](original-checks.md). Add this optional fragment to that watch using real logins and immutable GitHub user node IDs from the reviewed assignments. These values are illustrative.

```json
{
  "history": {
    "readers": ["owner", "auditor"],
    "reviewers": [{ "login": "reviewer", "nodeId": "REVIEWER-1" }]
  }
}
```

- `readers` grants separate access to retained evidence for this repository, issue, handover and PR, including earlier attempts. Readers must also have the current watch grant, workspace membership across all linked projects and permission to read the original sessions. A saved link, project role or receipt alone grants nothing. Withdraw either grant to remove access. Keep the watch and its verified assessment available while historical access is needed.
- `reviewers` is the current required human roster, with up to 128 distinct logins and node IDs. Update it when eligibility changes. Exclude the builder. GitHub must report an eligible user other than the PR author. The reader ignores comments, pending reviews, specialist findings and automated approvals. A renewed decision must postdate a known change of scope on the same head. GitHub supplies the reviewed head. The collector records the base and scope it can verify at observation time, leaving unknown earlier bindings unset.
- Re-resolve the original watch after a new publication or assessment. The live PR identity, branch and current head must agree with the registered subject. A push during collection invalidates that read. A changed head, base, specification, policy, roster or assessment requires a fresh comparison. Keep the same handover and PR identity across rework.
- The normal runner poll reuses the [scoped read-only transport](../runner/check-github.ts). Additional reads cover PR reviews, dismissal events, the target branch ref, Git commits and comparisons. The page budget is 500 reviews and 500 events. Incomplete or inconsistent reads cannot prove approval. There is no dispatch, merge, production approval or deployment permission. No new credentials are required. Test installations use recorded responses only.

## Evidence and consumer contract

The [acceptance reader](../runner/pr-acceptance-history.ts) verifies [#249](supervised-acceptance.md) against the pickup, build, publication, final report, scenario results and witnessed originals. A builder report cannot substitute for the independent session. An incomplete or inaccessible chain cannot disclose hidden attempts. An installation with only a verified build can show the build alone.

The [review reader](../runner/pr-reviews.ts) preserves decision identity, actor, head, assessed scope, original verdict and time. Later decisions, dismissals and withdrawals carry their own times and actors. The [merge reader](../runner/pr-merge.ts) checks the issue and PR node IDs, repository, intended branch, base, reviewed head, exact candidate tree, resulting commit and reachability. It verifies both parents for a merge commit. For squash or rebase it checks linear ancestry back to the base, bounded to 32 commits per side. A rebase must reproduce the intermediate trees. An unchanged tip or a single rewritten commit can leave the method ambiguous. In that case the panel reports linear history. Unproven ancestry remains unavailable.

For [#197](delivery-assessment.md#interface-for-138), resolve `installedCheckSource(cfg, repoId, pr)` and call [readPrHistory(source, login, locator)](../runner/pr-evidence.ts) with the authenticated login and verified locator. Use the project lifetime, stable issue and PR IDs, delivery revision, base, head, candidate tree, specification pin and policy when correlating findings for #213 and #219. Keep attempt, review and merge references distinct. The [private history](../runner/pr-history.ts) preserves original expiry and exact CI revisions. Only current reviews can support a current claim. A historical result grants no transition. #283 owns decisions and #285 owns delivery-wide aggregation.

The browser receives a filtered summary through the existing PR reader. It contains no session keys, private examples, review bodies, dismissal messages, raw receipts or credentials. Opening a historical work item re-resolves GitHub identity before a local history lookup. The reader itself performs no network requests or writes. Existing #86–#88 timeline events keep their original meaning. The [request-only operator boundary](decisions/admin-page-only-writes-requests.md) is unchanged.

## Verify, recover and roll back

Deploy matching runner and admin versions. No new database, migration or mandatory configuration is required. Without the history registration existing check collection continues unchanged. Use Node 24 and an isolated checkout.

```sh
node --test runner/pr-*.test.ts runner/check-*.test.ts runner/engineering-evidence.test.ts
node --test admin/workspace-pr-evidence-api-tests.ts admin/workspace-work-tests.ts admin/workspace-queue-tests.ts
node --test --test-name-pattern='#(86|87|88|282)\b' admin/main.test.ts
node --test runner/supervised-publication.test.ts runner/workspace-security-browser.test.ts
```

- **D1** exercises the same detail panel in English and German at 200% using keyboard and pointer, light and navy, with visible focus, readable text and selection restored on refresh. Run the browser and real scanner/container cases in Linux CI.
- **D2–D4** use the [recorded installation](../runner/pr-history-fixture.ts), provider vectors and OFF journey. Test rework, approvals and dismissals, changed inputs, duplicate polls, review outages, wrong repository or reviewer, revoked access, interrupted reads and restart. The GitHub responses are synthetic. Live approval, merge and deployment tests are inapplicable to this read-only service.
- **D5–D6** cover the queue, signed links, restricted historical access, original references and timeline regressions. No policy, role editor or new action is introduced.

After interruption let the runner poll again. A missing freshness marker holds live approval. A retry reuses matching receipts, including #281 originals captured before history enrollment. Never replay a review or merge to repair the display. If the [witness](action-history.md), journal or retained references are damaged, stop writers and restore a matched backup. The existing checkpoint limit is 256 versions of up to 2 MiB each per key. Never delete individual slots. For rollback remove the optional history registration, drain the poll and restore both services together. Retain the journals and witness.
