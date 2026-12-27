# Verify a Workbench answer against its sources

The [synthetic OFF recording](../scripts/workspace-sources-demo.ts) starts from a saved project draft with no GitHub issue. Open **Inspect passage 1** to see the one-metre endpoint matching rule. **Inspect passage 2** explains why a local match cannot establish network-wide connectivity. Each view shows the file, exact commit and UTF-8 byte range, including the start and excluding the end. Close with **Escape** or **Close** to return to the citation.

The panel checks access while loading. If a citation is unavailable, refresh the answer. Coverage applies to one literal query within the reviewed source set. For a complete result, the query must occur in the released selection or instruction, all matches must enter the prompt and all scanned sources must permit model use. Non-matching sources also contribute to a claim of absence.

## Read-only host contract

For [supervised sessions](workbench-session.md), enable session mode. Resolve approved inventory pins before dispatch, fetch bytes only under each claimed operation and reconstruct passage handles from verified checkpoints.

Create [`workbenchSources(host)`](../runner/workbench-sources.ts) for one authenticated [Workbench scope](workbench-routing.md). The trusted [`SourceHost`](../runner/workbench-source-policy.ts) supplies a reviewed v1 plan with up to 64 resources. Reopen the target, grants, source identity, head, permitted uses and handling for the actor and service on every use. Supply pinned Git blob or issue bytes through `load`. Keep credentials on the host. Never execute repository code or accept a URL, shell command or filesystem path from the model.

Check the consuming project and every linked source project. Only approved public or synthetic material with compatible audience and destination qualifies. A separately watched Common Context file needs its offering, watch identity and current access evidence through `watchEvidence`. The [watch fixture](../runner/workbench-source-policy.test.ts) stands in for #173 and #135 without registering a job repository.

1. Call `search` with a literal query, then `read` an opaque result. Use `retrieve` for an approved resource ID and optional byte range. [Limits](../runner/workbench-source-content.ts) include 256 KiB per source and 8 KiB per read. Only a complete search with zero matches confirms absence within the reviewed set. Unavailable sources or truncation make coverage partial.
2. Pass `propose` an exact [saved selection](../runner/workbench-source-selection.ts), instruction, read keys and optional search key. Require separate, current `releaseBinding` decisions for selection and instruction. Leave the private draft, experiments and transcript untouched. Retain all contributors, including detached ones, through replies, summaries, proposals and handovers.
3. For #229 and #230, rebuild `modelInput` immediately before use. Supply its payload, root, source pins and `lineage()` to the [separate dispatch checks](foss-assistance.md). Preparation grants neither dispatch nor handover. Bind `reply` to that proposal and its actual read keys. Recheck `answer` and `open(answerId, token)` before display. Withhold stale text and private diagnostics on failure.

## Verify and recover

Run with Node 24. The browser suite requires Linux and Chrome.

```sh
node --test runner/workbench-source*.test.ts runner/foss-assistance.test.ts runner/security-provenance.test.ts runner/workbench-routing.test.ts
node --test runner/workspace-security-browser.test.ts
node scripts/workspace-sources-demo.ts 0
```

Open the printed loopback URL. Test keyboard and pointer in English and German, light and navy, at 200% text size. The recording needs no live credentials, project setup, saves or engineering jobs. Live Workbench interaction follows in #231.

Roll out with live assistance disabled. Verify [protected history](action-history.md) and compare routes before and after upgrading. Search, read and citation receipts retain digests. Handles expire with the in-memory registry. After restart, changed access or a new head, refresh authority and repeat the search. For rollback, disable the adapter, drain work and restore compatible versions. Preserve drafts, receipts and the independent witness.
