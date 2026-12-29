# Check Workbench assistance and engineering separately

Open **Projects** to check assistance for your project and engineering for each visible repository. In the **Workbench**, save the document and open **Assistant**. The panel also checks access to the current item and any restrictions on its engineering attempt. Refresh the conversation after a configuration change.

| What you see | What you can do |
| --- | --- |
| Local preview | [Ask or suggest edits](workbench-assistant.md) on the host. Authorised readers of this work item can see the conversation. |
| Test recording only | Check **Controlled run** for a [registered test plan](workbench-execution.md). Without one the run is unavailable. The host cannot run live calls or Legacy jobs. |
| Supervised live assistance | Check the [Workbench conversation](workbench-conversation.md) for a registered scope on the saved issue. Each operation still needs its own authorisation. The [host adapter](workbench-model.md) supports a separate staging check. |
| Engineering · Legacy | Eligible jobs submitted independently use the existing runner. If the policy is under observation, enforcing it would hold the job. |
| Held or unavailable | Follow the reason in the panel. Check project access, source revisions, policy and session history before retrying. A failed live request cannot turn into a recording, a local answer or a job. |

For a saved issue, see [Review a FOSS Workbench session](foss-assistance.md) for the separate owner decisions, source checks and limits on each call.

To inspect exact passages from a saved project draft or issue, see [Verify a Workbench answer against its sources](workbench-sources.md).

## Operator checks

For the optional saved-issue service, follow the [installed assistant runbook](workbench-installed.md). It covers credential separation, registration, owner approvals, safe disablement and the pending staging exercise.

Before a 0.7 rollout, use the [Workbench release rehearsal](workbench-release.md) to check upgrade and rollback, disposable staging assistance and continued Legacy processing on the same installation.

Run `sudo factory-admin workspace routes` on the host. The command works before the first [workspace activation](workspace-map.md). Compare `engineering` and `heldIfPoliciesEnforced` before and after each change. This read-only report describes new work. The runner still checks individual jobs, stops, pauses and recovery state at use time.

| Change | Effect on engineering |
| --- | --- |
| Add, change or remove `workbenchAssistant` | None. A missing, invalid or unregistered assistant leaves editing and independent eligible jobs available. |
| Change the active map, linked projects, required sources, managed policy, adoption or `enforcePolicies` | Recheck every affected repository, including shared ones. Mandatory policy holds remain effective. |
| Set `agentExecution.deployment` to `test` | Holds Legacy across the installation. Use a separate test host. Adding `agentExecution` also affects manual improvement eligibility. |
| Restrict a session or register a supervised attempt | The existing gate blocks its transfer to Legacy. A separate eligible job can still run. |

Live assistance defaults to off. This example describes the synthetic pilot contract for [#226](https://github.com/thorsten-reitz/software-factory/issues/226). It cannot activate a provider by itself. No change to a deployed OFF installation, registration of a context repository for builds or private policy source is required.

```json
{
  "workbenchAssistant": {
    "enabled": true,
    "deployment": "staging",
    "target": "off-east",
    "provider": "private-provider",
    "projects": [
      {
        "id": "off-engine",
        "generation": "11111111-1111-4111-8111-111111111111",
        "members": ["author"]
      }
    ]
  }
}
```

Use an exact installation target and `staging` or `production`. An existing `agentExecution` must agree. The generation is the activation UUID that started this uninterrupted project lifetime, as resolved by `projectGenerations`. Recreating a project with the same name requires a new opt-in. The member list can only narrow existing contributor and owner access. Keep credentials out of this block. A missing registration reports `provider`. Malformed settings report `invalid`. A registry failure reports `unavailable` without private diagnostics.

## Host interface v1

[Routing](../runner/workbench-routing.ts) reads the current installation, authenticated workspace principal, map revision and project generation. It uses [legacyGate](../runner/agent-gate.ts) for engineering. The [test runner](../runner/workbench-execution.ts) and [recording routes](../runner/agent-routes.ts) keep their own contracts. Existing review and execution records need no conversion.

- The trusted host supplies an optional `AssistantCatalogue` through `QueueSources.assistance`. Return only a ready v1 registration with exact installation, provider, model and registration revision. Change the revision when the account or transport changes. Each implemented route has its own destination and audience. Only `model`, `source` and `read-issue` map to `model`, `source-read` and `tool-read`. No registration is installed in production by this change.
- `assistantPlan(host, route)` returns a safe capability decision. For a supported live route it also returns private scope and a v1 request containing only a binding digest and version. The host resolves a current, authorised item on every inspection. For GitHub documents, verify repository and source node IDs, number, source revision and all linked project grants. The Workbench uses the current conversation, document, context and policy fingerprint as the item revision.
- For #135 and #136, resolve a private draft by a host-issued UUID, owner, project, generation and digest of the current saved version. Recheck ownership, sources and the active map each time. No repository, issue number or build registration belongs in this variant. The draft interface precedes its browser editor. A draft cannot use the current-issue tool.
- `matchAssistantRequest(host, route, input)` accepts only the exact v1 envelope and rebuilds scope. A match proves freshness. #227–#230 must check every actual input, resource, tool argument, recipient, policy and limit through the action service, then claim and record the operation. The [admin boundary](decisions/admin-page-only-writes-requests.md) exposes only status. There is no live HTTP submission or dispatch in this slice.
- #137 must separately confirm the reviewed handover. #225 must provide its own supervised engineering runtime. An assistant binding or available provider grants neither handover nor job authority.

## Verification and recovery

Run `node --test runner/workbench-routing.test.ts runner/agent-gate.test.ts runner/agent-limits.test.ts runner/workbench-recording.test.ts admin/main.test.ts` with Node 24. The [routing fixture](../runner/workbench-routing.test.ts) covers a mapless upgrade, pilot coexistence, a private draft, shared access, changed recipients, policy, limits, test isolation, disable and rollback. [Direct requests](../admin/workspace-document-api-tests.ts) check forged fields, replay, editing and history. The fixture registers only metadata. It checks that independent queued and running state is preserved.

On Linux with Chrome run `node --test --test-name-pattern="#193|#206|#207" runner/workspace-security-browser.test.ts`. Check Projects, local preview and recording with keyboard and pointer, English and German, light and navy, at 200% text size. The [local](workbench-assistant.md) and [recording](workbench-execution.md) walkthroughs reproduce these views. No live credentials, delivery receipts or engineering handover apply. There is no new protected effect to claim, replay or reconcile.

For rollout, record the existing routes, follow the normal idle rollout, refresh open tabs and compare routes with assistance off. Keep the workspace map, policy, queue, session and review stores intact. To disable, remove the assistant block or set `enabled` to `false`. Refresh and recheck the same work item. Resolve any prior [uncertain recording](execution-recovery.md) against its existing receipts before another request. For rollback, leave assistance off, drain as usual and return the admin and runner to their previous compatible versions. Verify the same queued work, active session references, local edits and holds. Never use a policy downgrade or a new Legacy job to recover a protected attempt.
