# Continue interrupted work

Open the saved issue document in the [Workbench](workbench-documents.md). Under **Assistant**, **Continue work** shows the last permitted checkpoint, original settings, verified worktree and protected action observations. Treat the separately labelled agent statement as a claim. Check the outstanding work and the evidence before continuing.

The [PROJ-38](https://github.com/thorsten-reitz/software-factory/issues/208) pilot supports a registered **test recording**. The host supplies a retained interruption and approved settings. Without a compatible host the panel is absent or unavailable. The [controlled run](workbench-execution.md), local conversation and operator recovery controls keep their own permissions. This feature never launches a live agent or publishes work.

| Choice | What the runner does |
| --- | --- |
| **Resume session** | Append a new attempt to the paused session. Preserve the driver, provider, model, effort, original task and verified checkpoint. Skip already confirmed effects. |
| **Set up a retry** | Create a separate session linked to its permitted predecessor. Evaluate permissions anew even if the settings are unchanged. A different driver, provider, model or effort always requires this path. |
| **Session history** | Inspect permitted attempts in order. **View original session** follows a visible retry link. **Return to document** restores focus, the passage and scroll position for the same draft. |

Save changes to the document and context before making a request. On retry, inspect the proposed settings and the exact text, source name and revision. Choose **Transfer this text** or **Transfer nothing**, then **Request new session**. Changing the settings clears the choice. Cancel or Escape leaves the session untouched. The current issue supplies the new task. Only explicitly approved context can accompany it. The native transcript, old prompts, worktree and prior session grants stay behind. The original draft and its [conversation and edit decisions](workbench-assistant.md) stay on the work item.

## Verify with an isolated OFF issue

With Node 24, run `node scripts/workspace-continuation-demo.ts 0 normal` and open the printed loopback address. Use a trusted local machine. The address fixes the synthetic owner's identity. Stop the demo with Ctrl+C and restart for each independent choice.

1. Open **Check the OFF road network** (#42), then **Open Workbench**. Save a sentence containing `Check the roads` twice and select the second occurrence. Under **Assistant**, compare the agent statement, clean checkout, confirmed file read and outstanding connectivity check.
2. Inspect **Session history** and return. Check the selection. Resume and reload. Expect one session with an interrupted first attempt and a completed second attempt, one confirmed model call and the original document version.
3. Restart with a fresh fixture. Choose a retry with `review-model`, inspect the guide and approve its transfer. Check the two sessions, one attempt in each, and follow the link back. Repeat with **Transfer nothing**. The recording tests inspect the new prompt and check that private native state was never copied.
4. Exercise the following modes by replacing `normal`. Check the draft after every interruption.

| Mode | Expected result |
| --- | --- |
| `lost` | The server saves the request and drops its first acknowledgement. **Refresh session** or reopen the issue. The same decision resolves once. |
| `corrupt`, `missing` | Resume is unavailable. An independently verified retry remains possible. |
| `source` | A changed issue revision blocks continuation. Check the current source and the saved version before preparing another attempt. |
| `denied` | The file grant is missing. Session details, handover text and actions are withheld. Manual editing remains possible. |

Run `node --test admin/main.test.ts runner/workbench-continuation-recording.test.ts`. On Linux with Chrome, run `node --test --test-name-pattern="#208" runner/workspace-security-browser.test.ts`. Browser coverage includes English and German, light and navy, keyboard and pointer at 200% text size. Service tests also cover direct requests, conflicting choices, changed worktree, policy and source checks, repeated delivery and restart. Live provider, credential and publication tests do not apply to the isolated recording.

## Interface and authority

The [continuation broker](../runner/workbench-continuation.ts) consumes the saved document and context, the [protected runner](execution-recovery.md), [retained session and checkpoint checks](sessions.md) and [permission-filtered attempt history](delivery-session-history.md). The host registers `workbenchContinuation(host, key, target, adapter)` for one interrupted attempt. Use the original trusted queue record, account, installation, source identities and project generation. Supply current source and pin checks, including any detached contributing sources. Unsupported inputs fail closed.

- Give the workspace only `catalogue` via `QueueSources.continuation`. The [request-only boundary](decisions/admin-page-only-writes-requests.md) never exposes the session writer or dispatcher. Only the scheduler calls `tick()`.
- `GET /workspace/continuation` uses the document's `revision`, `ref` and account `scope`. The uncached projection includes eligible controls, an opaque base, allowed settings, released preview, visible lineage and decision status. There is no raw session ID, transcript, checkpoint file or approval capability in the response.
- `POST` uses the same query, same origin and a separate `X-CSRF-Token`. Resume accepts only `action: "resume"` and the displayed `base`. Retry requires `action: "retry"`, `base`, the offered `option` ID and a boolean `transfer`. The browser cannot choose arbitrary settings, supply text or override the checkpoint. A 412 requires reviewing the current state.
- The adapter's `inspect()` must verify current grants, original registration, policy, released sources, runtime, worktree, checkpoint, outstanding effects and permitted history. Bind the entire offer, including the exact preview. The durable decision records the actor fingerprint, time, choice, settings, document and policy revisions, source binding and any approved material digest. The host rebuilds the offer before pickup and the adapter invokes the final check before reservation. The [recording adapter](../runner/workbench-continuation-recording.ts) uses real session manifests, a synthetic single-file checkout, independent retry registration, protected execution claims and verified action history.

## Recovery, upgrade and rollback

A refresh reads the existing request. Only one scheduler can claim it. A stale checkpoint, changed worktree, closed issue, new source revision or changed document can invalidate an earlier choice. The reader and the acting service must both retain access to the released sources through dispatch. A refused request stays held. Review current evidence and prepare a newly authorised interruption before proceeding. Never edit an old approval to point at new material.

After a crash, restore the same trusted registry. For a claimed request the scheduler calls only `result(request)`. An unknown outcome remains held until the retained attempt, protected effect and corresponding verified receipt agree. If the evidence is missing, ask an operator to follow [destination investigation](execution-recovery.md#operator-investigation). Never delete a claim to make the button reappear.

Upgrade the runner, admin and any test adapter together after draining work. Refresh open tabs. No session format change, migration or credentials are required. Preserve the additional immutable decision, pickup, refusal and completion records under `execution-runs` together with session manifests, workspaces, policy history, grants, effect and evidence stores, document and context data. Keep private state out of exports. For rollback disable continuation requests and pickup, drain in-flight work and resolve unknown effects. Retain the latest consistent data. Keep the adapter disabled on older builds that cannot reconcile these claims.
