# Investigate an unknown Workbench operation

A timeout, a lost browser reply or a restarted worker can leave a model call unresolved. Keep the request on hold. A stop can prevent further operations but cannot recall bytes already sent. The owner can continue editing the draft under the usual project permissions.

## Operator procedure

1. Ask the owner for the full Workbench reference shown on the affected attempt. It is a 64-character hexadecimal identifier. Never ask for a prompt, transcript, credential or customer excerpt.
2. Use the trusted runner's [investigation adapter](../runner/workbench-investigation.ts) with the authenticated operator identity. Call `inspect(reference)`. The operator must be on the current `admin.users` list. Project ownership alone grants no access. An unavailable report can indicate missing authority, missing registration or missing protected history. Treat it as inconclusive.
3. Compare the dispatch sequence, effect, attempt, request and destination fingerprints with the protected [action history](action-history.md) and the destination's independent observations. Use the original installation and account. A pruned report covers only retained receipts.
4. If an independent observer exists, call `await investigate(reference)`. This checks the destination for outstanding claims only. It cannot send the model request again. The runner rechecks operator access and the exact claim before accepting evidence. Read the returned status and preserve the receipt sequence with your incident record.

| Status | Interpretation |
| --- | --- |
| `in-flight` | The current worker owns the claim. Wait for the outcome. |
| `unknown` | Delivery cannot be established. Leave the call unresolved. |
| `sent` | The destination responded without a usable answer, for example with a refusal. |
| `stopped` | A local stop prevented dispatch to the receiver. |
| `observed` | A protected receipt confirms a read or delivery. A destination observation alone cannot reconstruct a missing answer. |
| `absent` | The destination proved that it did not receive the operation and prevented any late delivery of that attempt. |

The original records remain intact. Reconciliation adds a protected receipt with the operator fingerprint and destination evidence. It cannot restore an answer, authorise another call, clear a stop or override restrictions. Use the [operator investigation rules](execution-recovery.md#operator-investigation) for any further recovery. Never delete or rewrite a claim.

## Host integration and verification

Create `workbenchInvestigation({ load, now, operator, lookup, observe })` inside the trusted host. Supply a current configuration loader, clock, authenticated operator callback, and private reference lookup returning the exact repository and issue. Only the opaque reference enters from the operator. The browser has no observation endpoint.

The optional `observe(claim)` callback must use an independent, read-only destination record for that exact claim. Return the [effect proof](../runner/execution-effects.ts) with a final result, matching effect, attempt and binding, observation time and evidence digest. Return `observed` for verified receipt. Return `absent` only with `fenced: true` when the destination also prevents late delivery. A bare 404, missing result, charge estimate or operator assertion proves neither outcome. Omit the callback or return `undefined` when the provider cannot supply conclusive evidence.

Run `node --test runner/workbench-investigation.test.ts` against the isolated OFF fixture. It uses a synthetic transport and no external credentials. Preserve the action journal, independent witness, effect ledger and private registry together through upgrades, rollback and recovery.
