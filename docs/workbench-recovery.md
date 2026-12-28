# Recover a live Workbench session

[PROJ-53](https://github.com/thorsten-reitz/software-factory/issues/232) gives the owner of a saved issue controls in the [Workbench Assistant](workbench-conversation.md). Reopen the same document as the same account. A refresh checks progress and current access. It cannot start an attempt. Manual editing, the existing version history and human edit decisions remain available under their own permissions.

## Decide what to do

| What the Assistant shows | What it means and what to do |
| --- | --- |
| Queued | Withdraw the request before pickup. If the runner has already picked it up, check the resulting status. |
| Proposed or awaiting review | The operation has no confirmed outcome. An independent owner can review the exact request in My Work. Approval cannot override a stop, expiry or limit. |
| Sent | The provider adapter took the request. This alone says nothing about acceptance, charging or completion. **Stop session** signals cancellation and prevents later calls. It cannot recall transmitted data. |
| Confirmed | The runner verified the result against protected receipts. Check the source revision or model and destination. A statement in the answer is not an operation receipt. |
| Refused, restricted or cancelled | Check which operation was blocked and the last confirmed action. A cancelled delivery can still have earlier confirmed operations. |
| Interrupted | Check the original settings, last confirmed action and checkpoint. **Resume session** starts another attempt in that session and skips the verified prefix. Missing evidence, changed inputs or permissions and conflicting restrictions can disable resume. |
| Unknown outcome | Preserve the investigation reference. Ask an [operator to check the original destination](workbench-investigation.md). A timeout cannot prove that an operation failed. Neither resume nor retry is offered. |

Use **Apply restriction** to block a source, tool, provider, model or destination. Limits accumulate for this session and its descendants. A blocked read also prevents a later model call using that source, including a search that produced no matches. Already confirmed actions stay in the permitted history. Loss of access withholds protected details.

**Set up a retry** follows the [continuation conventions](workbench-continuation.md). Check the settings and exact eligible text. Choose **Transfer this text** or **Transfer nothing**. Changing settings clears the choice. Confirm with **Request new session**. Omission waits for a new selection and instruction. Transfer uses only the displayed instruction and selection from the saved document. No transcript, old instruction, prior decision, private experiment, credential or approval transfers. The new session may request its own permitted source reads. A retry is a linked, independently authorised root. As in [execution recovery](execution-recovery.md), source restrictions persist and temporary runtime limits are evaluated anew. A change of driver, provider, model or effort always needs a new session.

## Verify with synthetic OFF data

With Node 24 run `node scripts/workspace-conversation-demo.ts 0 interrupt`. Use only the printed loopback address on a trusted machine. It signs in a synthetic owner. Terminate with Ctrl+C and start a fresh demo for each case.

1. Open **OFF road connectivity** under **Waiting**. Open its Workbench, save `Match endpoints. Check connectivity.` and select the whole line. Choose **Test assistant** and ask `What is checked?`.
2. The first attempt pauses after one model proposal and the first source read. Record the investigation reference. Reload and inspect the confirmed read. Resume and collect the answer. Expect the same reference, attempt two, only one additional model call and the original draft version.
3. Start again and inspect the retry preview. Choose transfer, switch to `review-model` and verify that confirmation requires a fresh choice. Transfer to see the new settings and previous reference. Repeat with omission and verify the runner waits for input.
4. Repeat with the read source blocked. The original attempt cannot use it again. Check the restriction after reload and on a fresh retry. Use mode `queued` to withdraw before pickup, `review` to stop before independent review, `lost` for a missing acknowledgement and `disabled` for manual editing alone.

Run the checks from the repository root.

```sh
node --test runner/workbench-conversation.test.ts runner/workbench-session-recovery.test.ts runner/workbench-investigation.test.ts admin/main.test.ts
node --test --test-name-pattern="#23[12]" runner/workspace-security-browser.test.ts
```

The second command needs Linux and Chrome. It covers keyboard and pointer, English/light and German/navy, reduced motion, 200% text, retry cancellation, focus, resume and collection. Service tests compare independent source and model observations with attempts, receipts, draft versions and owner commands. They exercise competing workers, a lost reply, cancellation on both sides of handoff, changed grants and settings, missing checkpoints, expired review, operator denial and inconclusive destination evidence. The isolated recording requires no OFF installation or credentials. Live staging belongs to [#233](https://github.com/thorsten-reitz/software-factory/issues/233). Publication and engineering handover are outside these read and model operations.

## Host integration

- Supply [conversationWorker](../runner/workbench-conversation-worker.ts) with the original reviewed `settings` and any `alternatives()` with independent source plans for the same issue, resources and projects. Only offer driver and effort combinations the host actually enforces. The optional `release` callback must independently authorise the exact new task and selection for the chosen route. Omit it to disable transfer. Recheck every source and issue grant when preparing the new objective. Bind the new request to its own immutable registration and keep the previous reference for audit.
- The [request-only workspace](decisions/admin-page-only-writes-requests.md) reads progress via `GET /workspace/assistant`. A scoped, same-origin `POST /workspace/conversation` uses the conversation CSRF token, request ID, offered reference and one action. `stop` and `resume` take no other fields. `restrict` takes one offered limit ID. `retry` uses the selected option's reference, settings ID and a boolean transfer decision. A stale request requires a fresh read. The workspace can append [owner requests](../runner/workbench-recovery.ts) but cannot grant access, invoke a model, process reviews or supply proof.
- Only the scheduler runs `tick()` and `processReview()`. Use read-only `lookup` to recover the same registered objective. Protect the shared request store and independent action witness. The [session runner](../runner/workbench-session.ts) rechecks controls before dispatch and under the claim. Supervised Workbench sessions require root registrations. Their descendants cannot dispatch through Legacy or create a delegated Workbench session. The inbox allows up to eight linked retries per request.
- After a crash, fence the previous worker and restore the same trusted registry before calling `recover()`. It reads witnessed state without dispatch. Missing evidence after a possible send stays unresolved. A recovered checkpoint requires explicit owner action. Follow [operator investigation](workbench-investigation.md) for any uncertain effect. Never delete claims, lower restrictions or replay a request to find out whether it succeeded.

## Upgrade and rollback

Drain previous conversations and collect completed answers before upgrading. Stop intake and pickup. Back up the latest consistent document and context, private session and request data, registry, policies, review records, effect ledger and action history with its independent witness. Deploy compatible workspace and runner versions together with assistance disabled. Older unbound requests cannot be executed by this worker. Register the reviewed settings, check the synthetic cases above and verify ordinary editing and existing independent jobs before opt-in.

For rollback, disable the catalogue and new pickups, stop or drain active operations and reconcile outstanding claims. Preserve all the latest records, including restrictions, retry links and protected receipts. Revert both services together. Releases before 0.6.0 do not know the reasons that the assistant records for a refused step and report the whole [action history](action-history.md) as damaged. Keep the history and its witness unchanged and use 0.6.0 or later to read them. Keep supervised conversations disabled on older builds that cannot enforce these controls. Verify local editing, decision history and operator access.
