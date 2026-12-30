# Compare security and performance evidence

Open **My Work → Pull request → Review**. Choose **Compare evidence** when offered on a finding under **Security & Data Protection** or **Architecture, Engineering, Operations**. Confirm the project, repository, PR, base and head. Both perspectives can lead to the same finding.

## Review the change

The [synthetic OFF example](../admin/workspace-measurement-fixture.ts) upgrades a road parser and changes how the importer reports rejected uploads. CI passes. Three questions remain.

1. **Who can identify the importer?** Trace the upload across the trust boundary to the parser. Check exposed interfaces, privileges, secret handling and dependencies. Follow personal data from collection through transfer, logging, retention and deletion. Here support can search warnings containing `importerId` for seven days, even after the upload is deleted. Could a temporary request ID suffice? Use the component and file to investigate. Keep actual log entries and personal values out of the review.
2. **Which advisories apply?** Check scanner, database, observation time, package versions, affected range, advisory ID and any external reference. For `road-parser` 1.0.0 → 1.1.0, OFF-001 persists and OFF-003 is resolved. OFF-002 is new. Its relevance depends on whether the optional archive reader is enabled. These are invented identifiers. An empty completed scan says only that this source reported no advisories within its scope.
3. **Will the change fit the worker?** Check file compatibility, coupling to the batch API, behaviour on failure, log index migration and rollback. Reverting the worker and dependency together leaves existing warnings in place. Peak memory rises from 128 to 192 MiB (+64 MiB, +50%). The 160 MiB budget reserves room for two other workers. Inspect the threshold source and rationale before drawing conclusions.

Compare the dataset, workload, environment, versions, method and sample count on both runs. The example measures peak memory across five cold starts, estimates temporary disk space, leaves CPU time unknown and marks network traffic inapplicable. Only matched measurements support a delta. A zero baseline permits an absolute change but no percentage.

Inspect the current requirement, policy revision and linked check. Open an available scan or run original to verify the recorded inputs. Missing, skipped, failed, stale, restricted or unavailable evidence leaves a gap. An advisory stays uncompared unless both scans use the same source and database and cover the dependency. Never infer a fix or improvement from a missing result. Reading the comparison starts no job, records no decision and cannot override a check or change a merge gate.

## Reproduce and verify

Use Node 24 and the repository's Linux Chrome environment for the browser suite. The [demo](../scripts/workspace-measurement-demo.ts) prints owner and auditor loopback URLs. It needs no live credentials.

```sh
node scripts/workspace-measurement-demo.ts 0 en light current
```

Open PR 44 with both accounts. Compare the answers above, open a baseline scan and a proposed performance original, then return to the finding. Stop with Ctrl+C and repeat with `0 de navy smaller`. The proposed run uses only 100 segments against 10,000. Its 64 MiB result cannot establish an improvement.

For [#217](https://github.com/thorsten-reitz/software-factory/issues/217) and [#130](https://github.com/thorsten-reitz/software-factory/issues/130#shared-acceptance-criteria-for-every-slice), run the checks below.

```sh
node --test admin/main.test.ts runner/review-*.test.ts runner/workspace-measurement-browser.test.ts
```

- **AC-1–3, D1** Repeat the walkthrough with keyboard and pointer, reduced motion and 200% text. Check visible focus, reading order, labelled units and status without relying on colour. Confirm that no private log sample appears.
- **AC-4–5, D2** Replace the final demo argument with `zero`, `empty`, `missing`, `failed`, `skipped`, `stale` or `restricted`. Distinguish a completed empty scan from each gap. Interrupt a read and retry. Check the loading state and return to Review.
- **D3–D4** Use the [direct request tests](../admin/workspace-measurement-api-tests.ts) to check denied links across projects, revoked access to originals, changed revisions and unchanged check results and action history. No protected action needs a receipt.
- **D5–D6** Check that PR 45 still opens without measurements and that ordinary Review and GitHub links work after rollback. Record the commands, environment and results with the change.

## Host integration and upgrade

Upgrade the workspace service and page together. No migration is needed. The demo supplies an optional host. This change ships no production adapter, scanner, benchmark runner or PR writer.

1. Alongside [review reports](review-reports.md) and [original checks](original-checks.md), register `QueueSources.measurements(repo, pr)`. Its `lookup(login, target, key)` returns a [registration](../runner/review-measurements.ts) for the exact PR subject, policy binding, finding key, current evidence control and effective requirement. Pin the head effects and separate base and head scans and runs.
2. Provide `read(ref)` for the pinned, bounded [effects and scans](../runner/review-advisories.ts) and [performance records](../runner/review-performance.ts). Register their canonical content and ancestry in the trusted source registry. Each capture includes the tested revision, observation and expiry times in Unix milliseconds and a state. Supply a value only for `available`. Omit it for `failed`, `skipped` and `missing`. Use only approved synthetic, public or internal records for workspace review. Never register raw logs, credentials or private URLs.
3. The workspace accepts `GET /workspace/measurements?revision=…&ref=…&finding=…`. Append `&original=…` with the opaque 64-character hexadecimal identifier from an available source for its full typed record. Each request rechecks the account, PR, current review and source permissions, including inherited handling restrictions. A copied identifier grants no access.

## Recovery and rollback

Retry a lost read from the current finding. There is no draft to recover. If a link stops working, reopen My Work and check the current commits, policy, source grants and expiry. Replace invalid or expired captures through the trusted producer before comparing again.

To roll back, remove the optional registration or restore the previous service and page together. Preserve existing report, source and evidence stores. Reopen the PR and verify its original checks and links.
