# Inspecting and restricting calls

The work-item panel groups confirmed reads, sends and changes separately from refusals, pending reviews and unconfirmed attempts. Open a group to see the operation, purpose, time, permitted target detail, reason and outcome. A model's description of an action is never proof that the receiver accepted it. An incomplete or older receipt can lack safe details.

## Try a session restriction

Use Node 24 and a temporary, synthetic OFF installation.

```sh
node scripts/workspace-action-demo.ts 43180 recorded
```

1. In **My Work**, open OFF Engine issue 42 and **Security**. In **Calls for this item**, expect a confirmed model send to `example-review-space` and a separate refusal. There is no reviewer task for the routine call. Inspect the permitted alternatives in the permissions list.
2. In **Sends**, choose **Model · example-model**. Check the affected session and descendants. Cancel with Escape, then open the same choice again and confirm.
3. The demo processes the request immediately. The model is now restricted. The first send remains recorded. The next check refuses this model, including on resume. Other models still require their own permission and evidence. No content is automatically rerouted.
4. Stop the demo with Ctrl+C. Starting it again creates an independent fixture. The receiver has no live transport and the demo uses no real provider or GitHub credentials.

Only a current work-item owner with the required project grants and runner trust can request a restriction. A contributor, auditor, label or browser assertion cannot establish ownership. The private host registers the session, owner, item and any parent. The child must keep the same owner and item. A new independent session starts under current policy.

A restriction can block a source across revisions, a provider, a model at that provider, a specific tool operation or a destination. It narrows future use in the observed session and its descendants. It cannot alter project policy, expand permission, recall transmitted data or undo a change.

## Operation and recovery

The workspace sends one opaque choice, bound to the authenticated reader, item, revision and confirmation. It cannot execute an agent operation. The runner verifies the owner, grants and correlated receipt again. While a request is pending, matching calls are held. Refresh after a lost reply and verify the recorded state before trying again. A refusal leaves prior restrictions intact.

Upgrade the admin and runner together. Preserve the private `agent-limits` directory, session lineage and `action-events` alongside the relevant host configuration and policy history. Restrict the directories to the service account. If any record is unreadable or missing, hold affected work and restore the complete, current set. Reconcile any unconfirmed effect at its destination before continuing. Do not copy older records over newer restrictions or replay a claimed action. Keep restricted sessions disabled on rollback. See the [upgrade checklist](server-setup.md#upgrading-to-supervised-calls).

The current live container cannot enforce individual operations. [Protected routes](agent-mandates.md) remain on hold. A legacy job has no supervised call receipts. The interactive example uses the host-supplied OFF item, owner and session. The production Workbench and exact approval workflow are separate work.

## Verification

```sh
node --test runner/agent-*.test.ts runner/security-actions.test.ts runner/workspace-security-browser.test.ts
```

The browser checks use Linux and headless Chrome. They cover English and German, light and navy themes, 200% text, keyboard and pointer, cancellation, focus and confirmation. The direct API checks cover stale grants, changed source visibility, the five restriction types and the absence of extra effects. The supervised receiver checks prepared work, resumed work, descendants and a fresh session.
