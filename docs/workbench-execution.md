# Follow a controlled Workbench run

[PROJ-37](https://github.com/thorsten-reitz/software-factory/issues/207) adds **Controlled run** to the [Assistant](workbench-assistant.md) for a saved issue document. The pilot supports a registered **test recording** only. Ordinary installations without a compatible plan show that execution is unavailable. Editing and local suggestions remain available with their existing permissions. The recording calls no live model or external tool. It needs no credentials.

## Try the isolated OFF example

Run `node scripts/workspace-run-demo.ts 0 review` from the repository root with Node 24. Use both printed loopback addresses on a trusted machine. Each port fixes a different synthetic identity. Keep these ports private. Each launch creates a fresh temporary project.

1. As **owner**, open **Check the OFF road network** (#42) and **Open Workbench**. Save `Check the roads` as the working document. Select those words and open **Assistant**.
2. Check the version, selected range, actor, service, destination and ordered plan. The example reads a guide, uses the issue reader and proposes an edit. It allows no external write. Choose **Request run**. After the first step, inspect the released guide and last confirmed action.
3. As **author**, refresh **My Work** at the other address. Open the pending [exact review](action-reviews.md), check the issue, payload and parameters, then approve or refuse. The requester cannot approve their own call. Check the resulting decision and effects in [Security and action history](action-history.md).
4. After confirmation choose **Review suggested changes**. The recording proposes emphasis on the first and last words of the original selection. Compare the two changes, accept one and reject the other. Only accepting a change advances the document version. Reopen the item and check the result.
5. Repeat with keyboard and pointer in English and German, light and navy, at 200% text size. Check focus after cancelling a stop with Escape. Close the demo with Ctrl+C.

Replace `review` with one of the following scenarios. Where needed, a simulated second owner checks the exact request through the same review desk.

| Mode | What to check |
| --- | --- |
| `normal` | All three steps complete. Open the comparison twice and verify one proposal. |
| `denied` | Source access is missing. No file or run request is available. Keep editing the document. |
| `changed` | The tool loses permission after the guide read. Only the read is confirmed. |
| `lost` | The first successful run response is dropped. Choose **Refresh progress** or reload. Check one dispatch per operation in history. |
| `slow` | During the outstanding tool call choose **Stop run** and **Confirm stop**. The receiver loses the reply. Reload to see the unknown outcome and last confirmed read. |

## Interruption and recovery

For a registered interruption, [Continue interrupted work](workbench-continuation.md) explains which checks allow another attempt, how to retry with different settings and how to review a handover.

The browser polls for progress while the panel is open. Refreshing, reopening a tab or losing a reply cannot start new work. Before pickup, a stop withdraws the request. After pickup it stops further work in the session and its descendants. A stop can interrupt an outstanding call, but the destination may already have accepted it.

- **Awaiting independent review** requires a decision in My Work. Check a refusal, lost permission or changed inputs in Security. A held attempt stays held. Reinstating a grant does not authorise replay.
- **Outcome unknown** requires an operator to use the displayed reference and the [destination investigation procedure](execution-recovery.md#operator-investigation). Refresh after reconciliation. The demo has no external destination to consult. Its unknown result deliberately persists. The automated test supplies a matching final observation after restart and verifies that the tool is never sent again.
- **Changed document or context** prevents using an old result on a new draft. Review [version history](workbench-documents.md). Keep the existing draft, even when declining a change. A new attempt requires a newly authorised host plan.

## Host and request boundary

Register a private session, verified checkpoint and unique queue key using the [protected runner](execution-recovery.md#host-contract). Construct `workbenchExecution(host, key, target)` from the [adapter](../runner/workbench-execution.ts). Supply the exact project generation, repository and issue node IDs, a display filename and a current source check. For pinned context, supply `currentPins` to verify every contributing source and revision. Without it, work on pinned documents is held. A file preview requires explicit release, current visibility and a matching source digest. Rendering uses plain text. Private prompts, session state, credentials and raw receipts stay on the host.

Give the workspace only `catalogue` as `QueueSources.workbench` and the existing review provider. The host alone runs `tick()` on its scheduler, processes review requests and performs [rechecks](execution-recovery.md). Every operation is bound to the saved version, context, source, policy, actor, service, limits and destination. The assessed plan is checked again under the claim and while waiting for a reply, including access to earlier inputs. Exact approval cannot override changed facts. Rebuild the same trusted registry after restart. Never allocate a new key on reconnect.

- `GET /workspace/run` takes the same bound `ref`, `revision` and account `scope` as the document. It returns a filtered plan, progress and any permitted controls. It cannot enqueue, approve, dispatch or retry.
- `POST` takes the same query, same origin and the separate run `X-CSRF-Token`. The `start` action takes the displayed `base`, saved `version`, exact `selection`, half-open UTF-16 offsets `start` and `end` and `lang`. The durable request contains hashes, offsets, language, time and a proposal ID. The [request-only boundary](decisions/admin-page-only-writes-requests.md) accepts no executable arguments or destinations.
- `stop` takes the displayed stop reference. `propose` takes the current base and imports the confirmed recording once through the existing diff flow. The fixed Markdown transformation runs locally against the bound selection. No draft is sent to a provider. A 412 means the displayed state changed. Refresh before deciding again.

## Verification, upgrade and rollback

Run `node --test admin/main.test.ts runner/workbench-recording.test.ts runner/execution-runner.test.ts`. On Linux with Chrome run `node --test --test-name-pattern="#207" runner/workspace-security-browser.test.ts`. These checks cover direct requests, review binding, revoked grants, reconnects, interruption, reconciliation and the visible interaction. Live provider, deployment and credential tests do not apply to this recording.

Upgrade the admin, runner and any registered test adapter together after draining work. Refresh open tabs. There is no data migration or new configuration switch. Preserve the [document and conversation data](workbench-assistant.md#upgrade-and-rollback), workspace grants, map history, context, host registry and [execution and evidence stores](execution-recovery.md#upgrade-and-rollback) together. Requests, withdrawals and refusals use additional immutable entries under `execution-runs`.

Before rollback disable new starts and automatic processing, finish pending saves and investigate outstanding calls. Keep the latest private state intact. Older runners cannot enforce these Workbench bindings and withdrawals. Keep the adapter disabled until a compatible version has reconciled registrations, grants, stops, claims and destination receipts. Check a restricted document and a stopped run before reopening.
