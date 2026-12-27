# Supervised calls and unattended jobs

Use the [route checks](../runner/agent-routes.ts) to distinguish a recording from a live operation. The current supervised adapter has no provider credentials, command runner or network transport. Its receiver records the byte count, fingerprints and observed result locally. A successful test proves the behaviour of that adapter only.

## Coverage

| Operation | Isolated test receiver | Live protected execution |
| --- | --- | --- |
| Supervised model | Records the exact permitted bytes for the pinned provider, model and audience | Held |
| Source and local issue read | Checks active source access, operation, issue and argument pin | Held |
| Write a note | Build only, with current verification for the exact change | Held |
| Report or handover | Records a permitted routine transfer. Holds designated publications for [exact review](action-reviews.md) | Held |
| Dependency triage | Inspects approved inputs and returns a recommendation to the host | Held |
| Scheduled improvement | Uses approved summaries and returns a proposed PR to the host | Held |
| Hooks, subprocesses, arbitrary tools, local continuation and deployment | Unsupported | Held |
| Session export | Separate [explicit export review](sessions.md), outside the adapter | Held on a protected source or destination |

The current Claude Code container has independent credentials and network access. Ordinary eligible FOSS and Off workflows run as **Legacy**. Mandatory policy, session limits and unattended execution require enforceable call controls. A host can [observe a policy](security-policy.md#opt-in-step-by-step) before it enforces it. A valid mandate alone cannot start that container for an unattended job. Keep branch protections, human merge decisions and production approvals in place. No new GitHub App grant is required for these checks.

## Configure the host

The optional `agentExecution` object belongs in the private host configuration. Omitting it grants no unattended authority. A test installation is restricted to recording doubles. Choose an exact installation target and one of `test`, `staging` or `production`. A staging or production entry only identifies where the mandate could apply if the host supports that route.

This fictional fragment illustrates a mandate for the OFF test host. Timestamps are Unix milliseconds.

```json
{
  "agentExecution": {
    "deployment": "test",
    "target": "off-east",
    "mandates": [{
      "job": "triage",
      "trigger": "dependency-update",
      "service": "factory-triage",
      "deployment": "test",
      "target": "off-east",
      "revision": "1",
      "review": "SEC-42",
      "validFrom": 1798761600000,
      "expiresAt": 1801440000000,
      "projects": ["off-engine"],
      "repo": "off-demo/engine",
      "reads": ["dependency-update", "recommendation"],
      "operations": ["source-read", "model", "transfer"],
      "models": ["example-assistant/example-model"],
      "tools": [],
      "destinations": ["example-review-space"],
      "audiences": ["engine-team"]
    }]
  }
}
```

- Review the complete entry under the same private controls as the host configuration. Use `review` for the reviewed decision reference and change `revision` for each update. The host trusts this configured reference. It cannot verify an external review system. Set `revoked` to true to withdraw an entry immediately on the next check. The default is false. The start is inclusive and expiry exclusive.
- List every project currently bound to the repository, without unrelated projects. Optionally narrow the project mandate to a `repo`, a `session`, or both. Each field must match exactly. Two matching mandates hold the job, even if one is narrower.
- Use a separate `improvement` entry with trigger `schedule` and service `factory-improvement` for scheduled proposals. Include the exact approved summary sources and intended destination. A job cannot borrow another job's mandate, act as an owner, or inherit the operator's grants.
- `reads` names permitted source IDs, including all transitive inputs, arguments and derived proposals. The host rechecks their exact current versions, classification, phase eligibility and grants [before dispatch](security-actions.md). A permitted summary does not grant a right to expose the raw material. Missing or inaccessible inputs hold the operation.
- Use `source-read`, `model` and `transfer` as needed. Only triage may additionally use `tool-read` with `read-issue`. List the exact provider/model pairs, destination IDs and audiences. Use empty lists for unused capabilities. For a repository, include its full readership even for a task branch or draft PR. A new or wider audience requires fresh review.

## Verify the boundary

From the repository root with Node.js 24, run the synthetic checks.

```sh
node --test runner/agent-calls.test.ts runner/security-actions.test.ts
```

The trusted host calls [`recordingAgent(host, plan, job?)`](../runner/agent-calls.ts) with its own lookup, resource grants, clock and source registry. Each plan entry pairs a private key with a supported route. The optional job comes from the observed trigger. A failed preflight returns a safe hold reason. A successful preflight supplies `inspect(key)`, `dispatch(key)` and `receipts()`. Neither the browser nor a prompt can supply a transport. Every dispatch checks the current policy, actor or mandate, session restrictions and actual target before the exclusive claim and again before the receiver. The host pins the entire mandate and requested operation, including argument and payload fingerprints. Changing a target, model, mandate or source requires a new check.

Compare the scoped item activity with the receiver's actual observations. Verify zero received bytes on denied calls, a separate result per step of a publication and refusal to repeat a claimed request. Investigate missing outcomes against the receiving system. A lost acknowledgement cannot authorise a replay.

## Upgrade and rollback

Install the matching runner, admin service and [report-capable images](server-setup.md#rolling-out-host-publication) together. Keep the configuration private, preserve session restrictions and protect the action journal separately from factory archives. Verify the active project map and check for unattended jobs that now require supervision. An absent, expired or ambiguous mandate produces a mandate hold. A matching mandate on an unmediated runtime produces an unsupported route.

Before a downgrade, stop new work and drain active runs and pending publications. Keep unattended schedules and affected repositories disabled on older versions that cannot enforce these restrictions. Retain current grants, revocations, claims and history. Restore a compatible reader and verify the latest reviewed state before resuming.
