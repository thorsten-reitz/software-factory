# Reviewing agent work in My Work

The host can request a decision when the proposed work is permitted in principle and needs a person to decide. A routine, verified progress comment within the approved repository audience proceeds automatically. A prohibited customer excerpt, an unsupported route or a missing machine check stops the operation. There is no approval button for an exception.

## Try the OFF example

Run this on an isolated workstation with Node 24.

```sh
node scripts/workspace-review-demo.ts 43181
```

1. Open the printed loopback address. Under **My Work → Decisions**, open the disclosure for OFF Engine issue 42. The real actor is a synthetic contributor. The signed-in reviewer is a project owner. The queue does not include the proposed bytes.
2. Check the affected project, preparer, service, source revisions, audience, destination, visibility, obligations, exclusions and deadline. Inspect the bytes in hexadecimal, including the final newline. Arbitrary binary content is shown in Base64 with the same byte inspection.
3. Choose **Approve** or **Refuse** and confirm the selected decision. Escape cancels before submission. The runner checks the current authority and records the result. The example stops there. Only a separate trusted dispatch can produce a confirmed effect.
4. Return to My Work. The resolved decision leaves the actionable queue. Its original link still checks current access. Stop with Ctrl+C to erase the temporary fixture. Restart with `node scripts/workspace-review-demo.ts 43181 lost-response` to lose the first reply after a recorded decision. The panel rereads the status without submitting twice.

The demonstration uses signed synthetic policies and a recording receiver. It needs no external service. The provider is connected only to hosts that supply the reviewed operation registry. No live model, GitHub write or deployment is enabled by this example.

## Which decision applies?

| Decision | What is reviewed | Limits |
| --- | --- | --- |
| Exact disclosure or publication | Final bytes and parameters, identities, source and derivative versions, operation, resource, policy and audience | One effect across duplicate proposals. A change requires a new decision. |
| Session | One identified session, operation, source versions, service, applicable model or tool, fixed arguments, destination and audience | A generated prompt may vary within the pinned scope. Each call still needs its own current checks, claim and receipt. |
| Redacted version | One new derivative, its protected ancestry and the proposed handling rules | Requires explicit policy permission and an independent owner in every affected project. The original remains protected. Sending the new version requires a separate evaluation. |

An owner of two affected projects confirms each separately. A reviewer must have current access to the item and every relevant source, plus the right to inspect the proposal. The default requires independence from the requester, preparer and acting service. A host can permit self-review only when the applicable rules permit it. Redaction always requires independence. Project or experiment adoption grants no permission to disclose information.

The receiver considers all potential readers of a repository, including for draft PRs and unmerged branches. Exports, new or wider audiences and designated publications require exact review. An outstanding byte-specific disclosure measure always takes precedence over session scope. The existing [session export](sessions.md) keeps its own preview, expiry, destination allowlist, caller eligibility, base revision and per-write checks. The legacy runtime remains subject to [execution holds](agent-mandates.md).

## Host contract

- The [action service](security-actions.md) consumes the current workspace grants, inventory, host facts, [source graph](../runner/security-provenance.ts), policy and evidence. Only a trusted host may supply `ActionHost.review`. Its `rule(record)` supplies the current policy revision, absolute expiry in Unix milliseconds, exclusions, any permitted owner disclosure measure pins, optional stronger review requirement and independence rules. Its `inspect` must verify the reviewer's access to the actual operation. The trusted target identifies visibility, readership, routine scope and any audience expansion. Never infer those from the agent's output.
- Use stable private locators for the operation registry. The runner calls `dispatch` to request any required reviews. Inspection alone cannot create a task. Expose only `service.reviews(keys).provider` through the queue's `reviews` adapter. A sealed item link and a choice-specific token bind an authenticated submission to its current project, reviewer, version and scope. The only POST choices are approve and refuse. The console cannot mint a grant or dispatch.
- The host calls the desk's `process()` to check submissions again. It records one immutable decision per project. Rebuild the request on every operation and under the claim immediately before dispatch. The earliest applicable expiry wins, including evidence, policy, approved redactions and review age. Use a separate decision for each distinct session scope. A fresh session cannot inherit the old grant. [Owner restrictions](agent-limits.md) can narrow a valid approval at any time.
- For a permitted new redaction, use a local `edit-offline` proposal with a redaction root, preparer and proposed handling. Pass `service.redaction(key)` to the trusted provenance resolver for that version. It verifies the complete binding, including current contributors, before returning evidence. The decision never invokes a receiver.

## Recovery, upgrade and rollback

Pending requires an eligible owner. Submitted awaits a runner check. Approved still requires the other project decisions and a fresh dispatch. Refused keeps the local work and suppresses duplicate prompts. Revise the proposal or use a new host-authorised `resubmission` reference after an explicit request. An expired, blocked or stale proposal cannot authorise a call. Reload the item and resolve the missing permission, evidence or changed input.

If a reply is lost, refresh the same item. Only a matching, confirmed receiver result counts as completed. An interrupted claim or unknown outcome must be reconciled against the destination before considering new work. Preserve the draft and the original claim. Never retry by deleting records or changing a request ID.

Drain active work and follow the [runner upgrade checklist](server-setup.md#upgrading-to-supervised-calls). Install admin, runner and adapter together. No new credentials or schema migration are required. Protect the private `action-reviews` directory alongside `action-events`, `agent-limits`, policy and workspace history, and the host registry. Back them up and restore them consistently, outside session exports. Decisions contain host identifiers and fingerprints. Payloads stay in the authorised host source. Use a single trusted local filesystem with exclusive creation, atomic directory rename and directory sync. Older versions cannot enforce new decisions. Disable the adapter and keep affected work held on rollback until a compatible host can verify the latest state.

## Reproduce the checks

```sh
node --test runner/action-review*.test.ts runner/agent-calls.test.ts runner/security-actions.test.ts runner/security-provenance.test.ts admin/main.test.ts
node --test runner/workspace-security-browser.test.ts
```

Linux CI uses headless Chrome for the English and German workflows, light and navy themes, pointer, keyboard, cancellation, focus and 200% text. Tests exercise separate projects, parallel processes, changed grants, a one-byte substitution, scope changes, expiry, duplicate clicks and interrupted replies. No live publication, merge or production gate is exercised.

For queued calls, review expiry, interrupted publication or an uncertain result, follow [execution recovery](execution-recovery.md). An owner stop cannot undo a recorded change.
