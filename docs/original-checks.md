# Inspect original checks for one PR

[#281](https://github.com/thorsten-reitz/software-factory/issues/281) supplies a runner collector for the [PR reader](supervised-pr-evidence.md). A release owner can distinguish a test that ran, a skipped step inside a successful job, and an unavailable source. The collector makes no decision about review, tested status, merge or release. Those decisions belong to [#283](https://github.com/thorsten-reitz/software-factory/issues/283). [#285](https://github.com/thorsten-reitz/software-factory/issues/285) owns the installed My Work and delivery integration.

## What the results mean

| Observation | What to check |
| --- | --- |
| Success | The reviewed job and every named mandatory step succeeded for the displayed revision. |
| Failure, neutral, skipped or cancelled | Inspect the raw code, job and step. A green job with a skipped mandatory step supplies a skipped result. |
| Pending | The provider has identified a job that is still running. A later read can complete the same attempt. |
| Missing | A complete search found no matching run or job. This grants no exclusion. |
| Unknown | The provider, grant, check attribution, step detail or complete page set could not be confirmed, or terminal reports conflict. Where permitted, the time is from the previous original. |
| Stale | The subject moved, a newer attempt superseded the result, or its original validity expired. |

The OFF fixture checks Java 21 and 25. Both implementation jobs run the checks. The documentation example keeps both job conclusions green but skips **Run all checks from .factory/setup.json**. The reader names that step. A workflow configured to test the synthetic merge requires the actual merge SHA on the run, job and check. A provider reporting only head metadata cannot prove a merge checkout. Never change the configured subject to make that gap disappear.

## Register a host

Upgrade the runner and its readers together. The default startup status for `checkEvidence` is `unavailable`. The ordinary [runner tick](../runner/main.ts) selects the adapter from reviewed host configuration. It never dispatches CI, creates issues, changes branch protection or exposes a new admin write. A webhook consumer may wake `pollOriginalChecks(cfg)` without forwarding any payload. Polling also works without webhooks.

1. Have the authorised runtime supply a current handover and a witnessed [candidate](supervised-build.md) and [publication](supervised-publication.md). Obtain a complete [change assessment](change-requirements.md) for the actual base and head with current notebook access. Reassess older comparisons once after upgrade to checkpoint their binding. Planning-only assessments and incomplete or changed inventories cannot be used.
2. Set `checkEvidence` to an object with `provider`, `ttlMs` (1,000 to 86,400,000) and `watches` (one to 32 [CheckWatch](../runner/check-scope.ts) registrations). Keep it in protected host configuration. The [synthetic installation](../runner/check-collector-fixture.ts) constructs a complete example from the original services. A watch carries no job outcome, run number, URL or provider secret.
3. For a test installation choose `recorded-actions`. Place the synthetic path-to-response map in the private data directory as `recorded-actions-<watchId>.json` with mode 0600. The key is `watchId(repoId, pr)`. Only this mode reads recordings. It never requests a token.
4. For supervised staging or production, [#225](https://github.com/thorsten-reitz/software-factory/issues/225) must first provide the live subject, grants and authorised installation. Select `github-actions` only then. The [transport](../runner/check-github.ts) uses the configured owner App, requests a fresh token for one repository with Actions, Checks, contents, issues and pull requests read access, verifies the repository node ID and revokes the token on exit. There is no legacy token fallback. Test, Legacy and recording subjects cannot select the live transport.

| Watch fields | Source and meaning |
| --- | --- |
| `origin`, `execution`, `pr`, `merge` | Exact engineering origin and factory build execution, PR number and, for a merge checkout, the tested merge SHA. Resolve again on a new head. |
| `actor`, `readers`, `expiresAt` | Current authorised logins including the actor and an expiry in epoch milliseconds. The grant covers this issue, specification, PR, delivery and registered originals together. Remove a reader on revocation. Never include a reader with partial source access. Workspace and execution checks apply separately. |
| `draft`, `ref` | Current private draft UUID and opaque #280 assessment reference. The reader checks the workspace, draft, comparison, delivery, policy and verified publication again. |
| `jobs` | Each entry binds an opaque tested `control` to a GitHub `workflowId`, workflow `path`, producer `appId`, unique job `name`, `subject` of `head` or `merge`, and a nonempty array of reviewed mandatory `steps`. Cover every required control. Do not map an exclusion. |

One control may require several matrix jobs. Each then has a separate identity derived from its parent control, workflow and job name. The profile retains the mapping for the gate service. The [provider](../runner/check-provider.ts) checks the issue, open same-repository PR, candidate tree, workflow, run association, attempt, check suite and App. It reads at most 500 runs or jobs per search and limits the live collection to 60 seconds and 16 MiB. Ambiguous identities, different repositories, redirects and incomplete coverage cannot produce a pass.

## Read and recover

Resolve `installedCheckSource(cfg, repoId, pr)` for each request. Absence means unavailable. Pass a resolved source and the authenticated login and exact locator to [readPrEvidence or prEvidenceHistory](../runner/pr-evidence.ts). The first supplies current results. The second returns permitted opaque original references. Neither reader polls or writes. A reference alone grants no access. The [request-only admin boundary](decisions/admin-page-only-writes-requests.md) still applies.

The verifier already uses [importEngineeringEvidence](engineering-evidence.md) for candidate checks, including failures. A failed candidate cannot supply a published PR. The [build reader](../runner/check-build.ts) joins only independently witnessed commit tests and the secret scan to their confirmed publication. The [collector](../runner/check-collector.ts) imports CI through `importPrCI` and the same journal. The protected checkpoint retains source times, expiry, raw codes, reviewed step and job digest. Summaries omit logs, hidden examples and untrusted links.

If a refresh stops, the freshness marker stays invalid. An unreadable or old marker also gives unknown. A new poll reads authoritative state again and reconciles the attempt and receipts. An unchanged response consumes no extra checkpoint. Conflicting terminal reports stay conflicted for that attempt. Changing a registration or policy requires fresh resolution. Restore the private data directory, [action history and independent witness](action-history.md) together if damaged. Never reset individual slots or copy freshness markers. The checkpoint limit is 256 versions of at most 2 MiB each per key.

For rollback remove `checkEvidence`, drain active reads and restore the previous runner and reader versions together. Retain all journals and the witness. No repository or schema migration is required.

## Verify offline

Run from a clean checkout with Node 24. The startup test uses the normal on-disk configuration and runner tick with synthetic host dependencies. The Linux pipeline also exercises a real local candidate and scanner.

```sh
node --test runner/check-*.test.ts runner/change-requirements.test.ts
node --test --test-name-pattern='#281' runner/main.test.ts
node --test runner/engineering-origin.test.ts runner/engineering-evidence.test.ts runner/engineering-ci.test.ts runner/pr-evidence.test.ts
node --test runner/github-app.test.ts runner/supervised-build.test.ts runner/supervised-publication.test.ts admin/workspace-pr-evidence-api-tests.ts admin/workspace-work-tests.ts
```

For [#130](https://github.com/thorsten-reitz/software-factory/issues/130), D2–D4 cover loss and recovery, crossed identities, revoked grants, interruption and witnessed originals. D5–D6 use the existing API, reader regressions, installation example and recovery steps above. D1 has no new interactive controls, themes or translations to exercise. The existing My Work tests check focus, selection, links and refresh. No live credentials, deployment, spending, CI dispatch or enforcement action is required for these tests.
