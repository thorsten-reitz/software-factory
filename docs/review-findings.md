# Review findings for one pull request revision

A road importer can warn about a gap and still discard a valid segment. The same finding can ask a frontend reviewer to check the warning and a consultant to check the retained segments. Both see one finding. If a builder reports success and acceptance reports a dropped segment, the reader keeps both accounts and flags the disagreement.

[#213](https://github.com/thorsten-reitz/software-factory/issues/213) provides a private runner contract for [specialist review](https://github.com/thorsten-reitz/software-factory/issues/212). The [optional reporting workflow](review-reports.md) supplies predictions, build claims and acceptance observations. The visible review belongs to [#215](https://github.com/thorsten-reitz/software-factory/issues/215). No approval, assignment or merge gate is enabled here.

## Write a report in the trusted workflow

Use [ReviewReport and validReviewReport](../runner/review-contract.ts). The following identifiers describe expertise. They grant no project permissions.

| Identifier | Perspective |
| --- | --- |
| `ui-ux` | UI & UX |
| `security-data-protection` | Security & Data Protection |
| `architecture-engineering-operations` | Architecture, Engineering, Operations |
| `product-delivery-domain` | Product, Delivery, Domain correctness |

A minimal synthetic report for a builder might look like this.

```json
{
  "format": "factory-review/v1",
  "subject": {
    "repo": "off/roads", "repoId": "R_1", "pr": 44, "sourceId": "PR_44",
    "base": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "head": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  },
  "phase": "build", "producer": "builder", "attempt": "build-1", "observedAt": 1798502400000,
  "findings": [{
    "key": "road-import",
    "perspectives": ["ui-ux", "product-delivery-domain"],
    "change": "Flag disconnected roads during import.",
    "relevance": "A user may keep a partial network.",
    "checked": "Imported two segments with a gap.",
    "uncertainty": "The rural sample remains untested.",
    "request": "Check the warning and the retained segments.",
    "claims": [
      {"kind": "fact", "text": "The importer displayed a warning."},
      {"kind": "assumption", "text": "Both segments should remain."}
    ],
    "result": "passed",
    "files": ["src/import.ts"], "criteria": ["AC-2"], "examples": ["two-roads"], "evidence": []
  }]
}
```

1. Resolve the project lifetime, workspace revision and PR independently of the report. Retain both GitHub identities, the base and head commits, phase, producer, observation time in Unix milliseconds and an attempt or run. Reuse the same finding key across producers discussing the same change. Label individual statements as fact, estimate, assumption or judgement. Keep file links repository-relative and criterion and example links as identifiers for an authorised consumer to resolve. Treat prose as plain text.
2. Register the canonical JSON bytes and **all** inputs in the private [source registry](../runner/security-provenance.ts). Keep the immutable original there. For a check, record its private observation fingerprint as `reference`, its `control` and its actual tested `revision`. A CI merge commit can differ from the head. Never substitute a current branch tip or a producer-supplied verdict.
3. Call [indexReview](../runner/review-journal.ts) with the trusted configuration, target, resolved access, the source reference and independently recorded origin, and the candidate report. Only the runner owns this call. Never derive trusted origin metadata from the submitted report. Unknown fields, versions and perspectives, mismatched origins or changed fingerprints are invalid. Each report holds at most 64 distinct findings and 256 KiB. Preserve the original source ID and revision on retry.

## Read for the current person

Reporting, My Work and assessments can call [readReview(host, login, target)](../runner/review-findings.ts). The service supplies the authenticated login. It must resolve the current PR and grants for that person in `host.current` and change the access version when those grants change. Check every linked project, including for a direct link. Pass the originating issue when known. An unlinked PR uses the PR work item. The reader checks the workspace revision and project generation again before release.

- Provide a trusted [policy mapping](../runner/review-policy.ts) for the exact `reviewScope` binding and current effective `verify-change` policy revision. Use an empty rules array when no perspective is mandated or excluded. A requirement needs a reason and a matching measure ID and revision. An exclusion needs a scoped reason. Stale mappings and preview policy cannot establish current requirements. A visible current finding recommends its perspectives by default. Other perspectives are available.
- Resolve report and ancestor permissions with `host.sources` for workspace use at destination `review`. Retained reports need their own grant. Confirm any inherited deployment rules and obligations through `satisfies`. The reader withholds inaccessible accounts before computing recommendations, conflicts and counts. Never log raw reports or provider exceptions.
- Supply the authorised [PR source](supervised-pr-evidence.md) as `engineering` for referenced checks. The [resolver](../runner/review-evidence.ts) compares the selected original with witnessed observations, current control access and, where required, the [history grant](pr-review-history.md). An account with an inaccessible original is withheld. A verified failure remains a failure. A claim without a reference has missing evidence even when the producer reports success.
- Read `factory-review-view/v1` once per request. Use the finding ID across perspectives. Keep separate accounts, producer claims, evidence states and any later human decisions. Earlier heads or bases are stale and cannot recommend a perspective for the new revision. A recording or test installation is marked synthetic. No view implies approval.

An empty findings list means the reader can show no findings. This includes legacy PRs without reports. An undefined response means access or consistency could not be established. Discard any cached result and reopen with fresh authority. The reader bounds each projection to 128 distinct check references. It never writes a checkpoint.

## Verification and operation

Run `node --test runner/review-*.test.ts` with Node 24. The [road fixture](../runner/review-findings-fixture.ts) uses two repositories with PR 44. Tests exercise replay, conflicting sources, invalid bindings, changed base and head, direct cross-project denial, late revocation, an interrupted read, a damaged checkpoint, recording isolation and an empty legacy PR. The [original check tests](../runner/review-evidence.test.ts) also use an installed recording watch, reruns and retained CI. No live account or provider is needed.

- **Upgrade** by updating the runner. No configuration change, backfill or migration is needed. The contract stays dormant until a trusted producer calls it. Browser loading, keyboard and pointer, English and German, light and navy, motion and 200% zoom checks apply when a visible consumer is introduced. This slice changes no interface in the [request-only console](decisions/admin-page-only-writes-requests.md).
- **Recovery** after a lost reply uses the same source pin. A witnessed replay returns `replayed` without another append. For `unavailable`, check the original source, private `workbench-sessions` checkpoints under the data directory and independent action witness. Restore a consistent set together. Never remove a damaged slot or reset the witness. The existing store permits 256 checkpoints per index. Stop ingestion at capacity.
- **Rollback** by stopping any consumer and producer and restoring the preceding runner. Retain source records, checkpoints and witness for recovery. Existing PR history, evidence, human decisions and GitHub review continue unchanged.
