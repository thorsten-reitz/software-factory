# Follow a specification to its issue

[PROJ-31 / #195](https://github.com/thorsten-reitz/software-factory/issues/195) implements the receiving side of handover. The OFF demo supplies a synthetic specification source and a recording service. The installed workspace continues to show [direct contributions](delivery-contributions.md) until a trusted producer is available. To start from a planned delivery, use **Write specification** in a [workspace enabled for feature review](feature-specifications.md).

## Try it locally

Use Node 24 and open the printed loopback URL. Each run starts with fresh disposable data. Stop the demo with Ctrl+C.

```sh
node scripts/workspace-delivery-demo.ts 0 contributor handover
```

1. Open **Projects → Road service release → Contributing work**. Choose **Find work** with an empty search, or search for **Road check**. The picker covers up to 25 permitted specification revisions per repository. It shows the intended repository and revision.
2. Link **Road check v1**. Follow its confirmed issue `off-demo/r#7`, then open **Linked deliveries**. The return link identifies the submitted revision. The same delivery appears under either offering.
3. Search for **7** and link R#7 directly too. The issue still counts once. Removing either link leaves the other path. Each **Link history** entry describes the association that actually changed.
4. Link **Road check v2**. **No confirmed handover** means the workspace has no currently verifiable issue for that revision. It still counts as one planned contribution. **Refresh** reads the recording again. It cannot submit work. A later confirmation of v2 leaves v1 attached to its original issue.
5. Link **Topology check v1** and follow the closed issue `off-demo/s#7`. It is distinct from R#7. Run again with `0 auditor handover` to inspect the two seeded links read-only, `0 mixed handover` to see the shared restriction, or `0 contributor revoke-handover` to lose shared access during the first lookup.

## Contract for #134 and #137

For the producer side, see [Hand a reviewed feature to the runner](feature-handover.md). The runner links the specification to its delivery once and [reserves the route](supervised-handover.md) before submission. A pending contribution has no verified issue yet.

The host supplies the optional, read-only [HandoverProvider](../admin/workspace-handover.ts) through `QueueSources.handovers`. Use the [recording fixture](../admin/workspace-handover-fixture.ts) as the compatibility example. No browser request can register a provider, assert a result or supply a receipt.

| Input | What the consumer verifies |
| --- | --- |
| `factory-spec/v1` | Project ID and uninterrupted lifetime, original work key, intended repository name and node ID, #179 source reference, reviewed commit and feature path. The title can change. The work key is a positive number in the specification namespace and is independent of the GitHub issue number. |
| `provenance(scope)` | Resolve the exact archived source, revision, fingerprint and record digest through the trusted registry. Recheck current handling for the reader, all bound projects, the workspace audience and delivery destination. A hidden source removes its row, history and indirect path. |
| `factory-handover/v1` | Bind the specification pin to a request fingerprint and a typed result with repository identity, issue number and node ID. Return all claims for the request, including conflicts on other pins. Identical observations coalesce. Conflicting results, cancellation and failure cannot establish a link. |
| `history(scope, item)` | Independently authorise the decision. Use [protected history](action-history.md) and the exact fields from `handoverBinding`. Only a retained observed result or verified reconciliation for this request and destination qualifies. Pending requests, approval alone, missing proof, damaged history or an expired receipt leave the specification unconfirmed. |
| Destination | Recheck the permitted GitHub repository and typed issue using #194. Group exact lookups by repository. Never substitute a matching title, label, issue body or reused number. |

The producer owns validation, submission, request reconciliation and external disclosure. It must supply exact pinned versions on demand, including superseded ones. Reuse the contract tests against that adapter before connecting it. The delivery consumer has no submission method. Its only writes are local attribution changes. Editing, approval and execution stay with the original work item.

The [contribution API](delivery-contributions.md#interface-for-other-workspace-views) adds `specifications` for a provider-backed delivery. Use the existing POST with the selected opaque reference, source revision, plan revision, version and a fresh request ID. Direct and specification links have independent versions. A retry uses the same request ID. Changing the target on a retry is rejected. A specification reference can also select its linked deliveries with `GET /workspace/contributions?revision=<map>&project=<project>&ref=<ref>`.

For issue rows and the reverse delivery view, `direct` reports an explicit GitHub link. Each entry in `via` shows a permitted specification title, repository and submitted revision. Counts include each verified issue once across the selected plans, plus each linked specification without a verified issue. A missing destination can make the result incomplete. Unlinking a pending revision removes that path immediately. No later refresh or replay can recreate it.

## Verification and operations

```sh
node --test admin/main.test.ts
node --test --test-name-pattern="#195" runner/workspace-security-browser.test.ts
```

The service tests include two versions of the same work item, a delayed observation of R#4, duplicate and conflicting requests, independent loss of source and decision access, and replacement of the destination. The history test uses a temporary #183 witness and exercises expiry and damage. Linux Chrome tests exercise English and German, light and navy, keyboard and pointer at 200% text size. The demo uses no external writes. [The feature pilot](feature-specifications.md) exercises handover authority and recovery with a recording receiver. Live engineering remains part of [#225](https://github.com/thorsten-reitz/software-factory/issues/225). The [operator boundary](decisions/admin-page-only-writes-requests.md) is unchanged.

Deploy normally with no new credentials, migration, backfill or history initialisation. Verify an existing direct issue link in both directions. With a recording provider, preserve `dataDir/workspace-specification-links` alongside the [existing delivery backups](delivery-contributions.md#rollout-and-recovery). This directory contains only attribution and retry metadata. Protect the producer's original sources and verified history separately under their own retention rules.

After interruption, retry the original request or inspect link history. Use the same activation lock and indexed recovery procedure as for direct contributions. Restore matched backups with writers stopped. If the producer or its proof is unavailable, restore that service and refresh the view. Never resubmit a handover to repair a delivery view. For rollback, restore the previous admin code and reload open tabs. It ignores the separate specification links. Preserve them for re-upgrade and verify the original direct links still work.
