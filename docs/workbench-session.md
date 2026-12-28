# Run a supervised read-only Workbench session

For the browser interface and the optional Ask and Suggest edits response formats, see [Workbench conversation](workbench-conversation.md).

A host can now follow a question through a model call, a proposed read or search, and a cited answer. Each resource has its own decision, claim and receipt. The model can suggest what to inspect. The trusted host decides whether to fetch it and what can enter the next request.

This interface is for [#230](https://github.com/thorsten-reitz/software-factory/issues/230). Live assistance stays off by default. There is no new admin write or browser endpoint. The [fixed recording](workbench-execution.md), local editor, saved drafts and separately eligible Legacy work retain their existing routes. No session can invoke a shell, modify a repository, create an issue or hand work to engineering.

## Register one objective

Use [workbenchSession(host)](../runner/workbench-session.ts) in a trusted runner, scoped to the authenticated actor. Give the client only its filtered view and opaque reference. The client cannot submit a host, grant, tool implementation, model result, credential or path.

1. Resolve the current [route and installation](workbench-routing.md), approved [model adapter](workbench-model.md) and [FOSS session](foss-assistance.md). Use a fresh registered root for this objective. The #227 dispatch contract requires a saved issue. Keep pre-issue drafts local until they have their own dispatch authority.
2. Build the reviewed [source plan](workbench-sources.md) for the same actor, service, saved version, audience and catalogue. Release the exact selection and instruction independently. Use `workbenchSources(source, { session: true })` and prepare the prompt with no read keys. Include its original sources and the descriptor and content pins returned by `inventory(id)` in the session's approved sources. Have every required owner adopt the same session. Inventory inspection loads no document bytes.
3. Supply the [host contract](../runner/workbench-session-plan.ts) with current authority, policy facts, review desk, trusted sizes, access evidence and an independent screener. The size is the exact UTF-8 byte length of the pinned blob or issue. Keep the resolver current during use. The screener records a #227 binding only on success. The [synthetic fixture](../runner/workbench-session-fixture.ts) illustrates wiring and supplies test-only decisions.
4. Call `register({ input, tools, limits })` with the released selection, a subset of `read` and `search`, and positive integer limits. Inspect the returned reference without starting work. A repeated registration for the same root and objective returns the existing view. A different task needs its own authority.

| Limit | Maximum | Accounting |
| --- | ---: | --- |
| `turns` | 8 | Count every model request. |
| `tools` | 16 | Count every resource scanned. A search checks the full reviewed set in order. |
| `bytes` | 524,288 | Reserve the outgoing body and maximum response or exact input size before dispatch. Count request bytes, source bytes and retained model output. |
| `durationMs` | 300,000 | Start at registration and stop at the earlier session expiry. Review time counts. |
| `tokens` | 1,000,000 | Check remaining headroom against request bytes plus maximum output tokens. Charge observed input and output tokens. Missing usage holds the session. |

The provider and FOSS budgets still apply independently. The host limits one read to 8 KiB, a search to 256 KiB per resource, and the accumulated prompt to 16 passages. It stops on truncated searches and exhausted budgets. A tool cannot add a new project or widen the approved audience.

## Run and inspect

- Only an explicit runner call to `run(reference, signal?)` advances ready work. Page loads, repeated pickup and `view(reference)` cannot start another turn. A second process seeing an outstanding claim must hold it.
- For each model operation, the host prepares the actual wire envelope with the complete contributing history. A proposal must contain exactly one known resource ID or literal query. The search runs locally against each claimed source. The request binding covers the exact arguments, current evidence, source revision and preceding operation. The receiver sees only the approved resource. Nonmatching origins remain in the lineage.
- The next model call can receive only the eligible selected passages, reviewed history and instruction. The host requires a final JSON answer with `text` and a nonempty `citations` array of retrieved passage keys. It validates the complete answer against that prompt and its wire envelope. Model assertions and partial output never confirm an operation. After a rejected answer, a repeated request or a search without a new passage, the next request adds one fixed [correction](../runner/workbench-model.ts) from the host. A repeated request is not executed again. The host corrects at most two turns per session. Each correction is a new model request with its own decision, claim and receipt, and counts towards every limit. The session then stops for the original reason. Refusals, denied or changed access, unknown resources, provider errors and unconfirmed sends are never corrected. The client receives scoped citation tokens. Use `open(reference, token)` to recheck permissions and open the exact revision and byte range.
- The filtered view exposes status, a safe reason, the last confirmed action and ordered evidence references. For `review`, the next actor is the independent reviewer. Use `reviews(reference)` with the existing [review desk](action-reviews.md) and re-evaluate through `resume(reference)`. Prohibited data, unknown tools, missing grants and changed scopes cannot be approved through the desk.
- Pass an abort signal for interruption. A verified prefix can be continued explicitly with `resume` after all pins and receipts pass again. An interrupted send with no conclusive outcome remains held. No callback or browser retry automatically repeats a request.

## Recover and roll back

The private [checkpoint journal](../runner/workbench-session-store.ts) under `dataDir/workbench-sessions` holds the task, registrations, pending request binding and confirmed results, including source bytes needed to revalidate citations after restart. Protect this directory like private documents, including in backups. The shared [history](action-history.md) and independent witness contain digests and fixed status codes. The execution ledger and one-use request claim must agree with the receipt. Preserve all three stores together with FOSS usage, reviews, registrations and restrictions.

A new worker re-resolves permissions, reconstructs the exact operation prefix and verifies every result against the retained receipts. This reconstruction never fetches a source again. If a receipt has been pruned, a checkpoint is missing, or a worker disappeared while a step was pending, hold the work. Use the [operator investigation procedure](execution-recovery.md#operator-investigation). A timeout cannot establish non-delivery. Never delete a marker, substitute a provider or use Legacy to recover an unknown effect.

For rollout, verify protected history and compare routes with assistance off. Deploy compatible host and runner versions together. Exercise the synthetic tests before approving a separate staging pilot. For rollback, disable assistance, drain the host and reconcile outstanding calls before reverting. Keep supervised roots isolated and preserve registrations and witnesses. Check ordinary Legacy eligibility, recording-only test behaviour and access to existing edits. An older host cannot resume these checkpoints.

## Reproduce the checks

Run with Node 24 on a host with TCP loopback. No API key, live provider, real OFF project, repository setup or engineering label is needed.

```sh
node --test runner/workbench-session*.test.ts runner/workbench-source-session.test.ts
node --test runner/workbench-recording.test.ts runner/execution-runner.test.ts runner/workbench-routing.test.ts runner/foss-assistance.test.ts
```

The [OFF walkthrough](../runner/workbench-session.test.ts) independently observes reads and sends and compares each payload to the corresponding claim and receipt. The [protocol test](../runner/workbench-session-http.test.ts) uses the Messages transport against a controlled endpoint. The [guard tests](../runner/workbench-session-guard.test.ts) cover denied and changed authority, independent approval, interruption, budgets and malicious output. The [store tests](../runner/workbench-session-store.test.ts) cover competing workers, corruption and rollback. Browser controls, keyboard, pointer, themes, localisation and zoom apply to [#231](https://github.com/thorsten-reitz/software-factory/issues/231). Operator controls and retry handover follow in [#232](https://github.com/thorsten-reitz/software-factory/issues/232).
