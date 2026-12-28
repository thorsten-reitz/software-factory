# Connect a supervised Workbench model

The pilot uses the [Anthropic Messages API](https://platform.claude.com/docs/en/build-with-claude/streaming) and the exact [Claude Haiku 4.5](https://platform.claude.com/docs/en/models/haiku-4-5/overview) snapshot `claude-haiku-4-5-20251001`. The pilot targets short read-only questions and at most one proposed search or read per response. No server tools, fallback model, CLI session, redirect or automatic retry are available.

**Live assistance defaults to off.** An operator must approve this endpoint, model, account, audience and spending limits before enabling the separate staging check. If no suitable API key is available, leave it off. No purchase or new account is necessary to run the automated tests. Test deployments remain recording-only. No startup hook reads model settings or changes engineering eligibility.

## Configure the trusted host

Keep the settings in a separate operator-controlled file outside the repository, workspace, admin and job mounts. Give the host process read access. Inject the approved key as `SF_WORKBENCH_ANTHROPIC_KEY` into that process only. Do not reuse Claude Code OAuth, the runner's general secrets environment or a browser credential. Keep HTTP debugging and request tracing off.

Use this example for the isolated staging pilot. Replace the target with the exact installation name and the placeholder with the lowercase SHA-256 digest of the approved API key bytes, without a trailing newline. Use the secret manager's versioned value to obtain the digest privately. Keep the digest in this restricted file.

```json
{
  "enabled": true,
  "deployment": "staging",
  "target": "off-east",
  "provider": "anthropic",
  "model": "claude-haiku-4-5-20251001",
  "endpoint": "https://api.anthropic.com/v1/messages",
  "credentialRef": "SF_WORKBENCH_ANTHROPIC_KEY",
  "credentialDigest": "<64 hexadecimal characters>",
  "destination": "anthropic-messages",
  "audience": "engine-team",
  "operations": ["model"],
  "tools": ["read", "search"],
  "limits": {
    "maxRequestBytes": 32768,
    "maxResponseBytes": 65536,
    "maxOutputTokens": 256,
    "timeoutMs": 30000
  }
}
```

The [adapter](../runner/anthropic-model.ts) caps these positive integers at 65,536 request bytes, 1,048,576 response bytes including stream framing, 4,096 output tokens and 120,000 ms. The deadline includes the policy checks. A request repeats the passages read so far, so allow for several reads of up to 8 KiB each. The provider receives the output token ceiling. Observed usage can be absent and cannot grant more budget. The [FOSS session](foss-assistance.md) also limits aggregate calls and outgoing bytes. Replacing the key, model, request settings or receiver invalidates the registration. Recheck the account, update the credential pin and obtain a new reviewed session before resuming.

## Rehearse one live call separately

Use only a dedicated staging installation with an existing `agentExecution.deployment` of `staging` and a matching target. Set `FACTORY_CONFIG` to its config path if needed. Keep the pilot file and an unused marker path in a private directory. Set `TMPDIR` to persistent private storage for the isolated rehearsal history. Run with Node 24 after the operator approves a potentially billable request.

```sh
node scripts/workspace-model-smoke.ts --send-synthetic /etc/software-factory/pilot.json /var/lib/software-factory-pilot/run-01.json
```

The [command](../scripts/workspace-model-smoke.ts) provisions a synthetic issue, access decisions, releases and source registry. It sends a fixed OFF road endpoint example. It uses no real repository, stored draft, GitHub permission or manual project setup. The fixture's synthetic reviewer and screener apply only to this isolated input. The command reports the provider, model, operation and terminal status. Expect `completed` with a receipt, plus a hashed request ID and usage when available. A proposal executes nothing. The command never prints model text. Interrupt with Ctrl+C.

The exclusive run marker locates the private data directory and registration. Preserve that directory and its sibling `.action-witness` together for investigation. Reusing the marker cannot send a second request. A marker without a confirmed outcome requires reconciliation. Never bypass a hold by deleting the marker or starting a fresh rehearsal. The rehearsal uses isolated local storage. Normal installations require the independently protected [history witness](action-history.md).

## Integrate the host interface

1. Pass a synchronous current-settings resolver to `anthropicModel`. Register its `catalogue` through [#226 routing](workbench-routing.md). Missing or invalid registration keeps the route unavailable. Pin its revision and catalogue digest in [#227](foss-assistance.md) and the [#228 source plan](workbench-sources.md). The issue-based action service still requires a real issue for operational dispatch. Private pre-issue drafts can prepare input locally.
2. Build a host-only [ModelInput](../runner/workbench-model.ts) from a released proposal, history with exact prompt and model-output references, and permitted tool names. `prepare(sources, input)` returns the final wire payload and its provenance root. The envelope covers system text, messages, passages, history, tool schemas, the answer format and parameters. For a session, the adapter sends earlier proposals and their passages as the provider's own tool requests and results, and asks the API to enforce the [answer format](https://platform.claude.com/docs/en/build-with-claude/structured-outputs). The session still validates every reply. A missing result holds the call. Register the actual model action with those bytes, root, recipient and session. Use the independent content checker to supply `screeningBinding` only on success.
3. Use `call(host, key).inspect()` for current status and `reviews` for exact independent review. Only a trusted runner can call `dispatch({signal, onEvent})`. It rebuilds the request under the durable claim and sends those exact bytes. The authenticated transport alone adds the credential. Credentials, transport details, raw error bodies and model text stay out of general logs and protected history.
4. Treat streamed text as provisional private data. Only `completed` carries a validated result. Check `verifiedModelResult` against the registered record and the retained receipt. Preserve all inputs with `sources.derive("model-output", result.text, [prepared.root])` before reusing text in history. Verify citations separately and recheck access before display. A proposed tool requires a new host decision. A proposal, partial response or receipt alone cannot edit a document or perform a read.

The [supervised session](workbench-session.md) persists private results, resolves each proposed operation and requests a cited answer. The [Workbench conversation](workbench-conversation.md) shows verified passages and supports human decisions. The admin remains [request-only](decisions/admin-page-only-writes-requests.md).

## Verify, recover and roll back

```sh
node --test runner/anthropic-stream.test.ts runner/workbench-model*.test.ts
node --test runner/foss-*.test.ts runner/workbench-source*.test.ts runner/workbench-routing.test.ts runner/security-actions.test.ts runner/action-history.test.ts runner/agent-calls.test.ts
```

The protocol suite needs TCP loopback. It compares received bytes to the screened body, checks delivery counts and exercises refusal, redirection, malformed tool arguments, limits, cancellation and lost replies. The host tests change grants, inputs and registration, including after the durable claim. They also verify independent review, project isolation, receipt binding and recording separation. There are no new browser controls, so keyboard, pointer, zoom, theme and translation checks belong to #231.

Check the [protected history](action-history.md) by work item and request. A successful `observed` outcome stores a scoped digest over the action identity, payload, result and provider reference. A `stopped` outcome with reason `observed` means a remote response was received but yielded no usable result. An ordinary pre-send stop has reason `stopped`. A missing, damaged or `unknown` outcome, including a lost reply after dispatch, stays held. Reconcile against independent receiver evidence before further action. A local cancellation cannot recall bytes already sent.

For rollout, keep assistance disabled, verify the history, compare routes and run the synthetic suites. Enable only the approved pilot. To disable, set the private file's `enabled` to false, remove the key from the host and disable the [assistant route](workbench-routing.md). Cancel or drain outstanding calls, resolve holds and preserve private state, registrations, receipts, usage records and the witness before reverting to compatible versions. Check that the local editor, test recording and independently eligible Legacy work still behave as before.
