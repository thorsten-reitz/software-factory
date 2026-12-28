# Hand a reviewed feature to the runner

[Issue #137](https://github.com/thorsten-reitz/software-factory/issues/137) connects the private draft to [supervised handover](supervised-handover.md) and the [delivery reader](delivery-handover.md). The executable route is a **recording receiver on test or staging**. It exercises reservation, submission and recovery without publishing to GitHub. An independent Legacy feature retains its normal workflow. A held supervised feature cannot switch to Legacy.

## Review and confirm

After a human merges the review, reopen the same draft. Check the project, repository, optional delivery, default branch commit and specification path. Review the current pre-check, dependencies, audience, access and disclosure approvals. Inspect the exact issue title, body beginning with `Spec: features/…/spec.md` and configured label. Only those three fields go to the receiver. Delivery attribution, source decisions, approvals and the request journal stay private.

Cancel by leaving the preview without confirming. Confirmation records a request. Refreshing the page only reads status. If the draft, reviewed content, head, authority, policy, approval evidence or delivery revision changes before pickup, review again. A stale confirmation cannot approve the replacement.

| State | Who acts next |
| --- | --- |
| Requested | The runner reopens the draft and checks the reviewed inputs again. |
| Pending | The runner looks up the original request with the receiver. Keep the reservation in place. |
| Confirmed | Open the verified issue. If a later question arrives, the owner follows the clarification link from the same draft. |
| Stale | The owner checks the latest revision and previews it again. |
| Held or conflict | The operator checks the original request, access, provenance, history and receiver observations. |

## Register a trusted host

Use [featureHandover](../runner/feature-handover.ts) with the same private data directory and [protected history](action-history.md) on both sides. Enable the repository through [supervision](supervised-operations.md) first. Keep the write-capable receiver in the runner.

- Supply the live configuration and operator registry. Resolve `plan(input)` from the current default branch, active projects, verified source and outgoing provenance, receiver grant, pending prerequisites and per-project evidence. Browser fields cannot grant authority. Retain the immutable reference under `archive(pin)` even after the head moves.
- Supply independently verified source listings, provenance, history and a fresh destination lookup by typed issue identity. Expose `service.handovers` to the scoped queue reader alongside its ordinary destination provider. Missing or contradictory evidence hides the issue.
- Expose only `preview`, `request` and `status` through `QueueSources.features.handover`. The admin needs the matching receiver descriptor for route checks. Keep submission disabled on that side.
- Run `await service.tick(job => reloadFeature(cfg, secret, options, job))` on the registered worker with the same feature services and [draft resolver](../admin/workspace-feature-api.ts). The worker revalidates before creating a single specification contribution for a linked delivery and reserving the path through #242. The contribution alone never confirms an issue. A later manual unlink survives replay.

Once reserved, retries observe the same request, including after a lost reply or a default branch change. The original receiver must retain its request log and issue identities across restarts. Preserve the private feature journal, reservation journal, contribution store, source archive and independent witness together. Follow [handover recovery and rollback](supervised-handover.md#verify-and-recover) before downgrading. Never repair a missing acknowledgement by creating another issue.

## Rehearse with synthetic data

Run from an isolated checkout using Node 24.

```sh
node --test runner/feature-handover.test.ts runner/supervised-handover.test.ts
```

The [fixture](../runner/feature-handover-fixture.ts) uses a disposable workspace, synthetic reviews and an in-memory receiver. It exercises an interrupted reply, concurrent workers, later clarification, revoked visibility, a shared repository and two repositories with the same issue number. Its synthetic authority and in-memory archive are for tests only. No live credentials or issue publication are involved.
