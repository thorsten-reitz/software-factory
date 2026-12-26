# Inspect security in the workspace

In **Projects**, open **Security** beside a repository. In **My Work**, open an item and use **Security** in its side panel. Expand an action to see why it is restricted, which checks it needs and what to do next. Refresh repeats the read in place. Escape inside Security closes it and returns focus to its button. Filters and unsent answers stay in place while access remains valid.

## Read the result

- **Current** shows the policy in effect for external disclosure, access review, change verification and release. A selected project can be current while a shared repository is waiting for compatible approvals across all linked projects.
- **Preview** shows the latest locally verified, staged candidate per managed project for this workspace revision. It cannot approve or activate a policy. Signed notices take effect even if a payload download fails. A missing candidate, damaged payload or scope mismatch cannot confer access.
- **Unverified** means that an input or a current passing record is missing. Compare the required evidence with the current records and their validity. A successful change check can coexist with a missing release approval. **Checks passed** only describes those checks for these inputs.
- **Blocked** covers conflicts, prohibitions, missed deadlines and withdrawals. The view offers offline editing as an alternative only when that separate policy decision permits it. **Unavailable** means the factory cannot establish the result. **Off** means the host has disabled profiles for that scope. All workspace access checks still apply.

The effective revision identifies the resolved requirements. It differs from the signed manifest fingerprint and from a particular project's release commit. A check can show the exact source commit or artefact or content digest it binds. Changing the source can invalidate a result without changing the policy. Reload the item if its revision has changed.

[Private import](security-import.md) stages candidates. Managed projects need the separate [owner adoption workflow](https://github.com/thorsten-reitz/software-factory/issues/167) to establish active pins. The built-in FOSS policy is available without adoption where configured. Live evidence collection and protected execution are separate work. The local demo supplies synthetic approvals and records.

## What crosses the workspace boundary

`GET /workspace/security` accepts the signed-in account's workspace scope, map revision, selected project and either a repository or an existing item reference and freshness stamp. Set `preview=1` to request the candidate. The server verifies the selection, rechecks all linked project grants and loads policy locally. An auditor with those grants can inspect it. Operator status alone is insufficient.

The [host projection](../runner/security-inspection.ts) uses the [action resolver](security-policy.md). It returns safe reasons, contribution levels, constraints, record times and references. Opaque labels for private measures and inputs last until the server restarts. Procedures, agreements, owner identities, raw records and source locations stay on the host or in the ISMS. The browser keeps the panel out of bookmarks and history, discards stale results and checks again at known deadlines. A changed account or revoked grant clears the view. No role, exception, evidence or approval can be written here.

For managed item assignments, use the same ID in each linked project's `workItems`. Include an explicit entry with `profiles: []` when only inherited rules apply. Missing assignments leave the item unresolved. To derive the ID in Node.js, use the repository name, the factory item type (`issue`, `pr` or `draft`) and the numeric issue or PR number. For a draft, use its host-side identifier.

```js
import { createHash } from "node:crypto";

function itemId(repo, type, numberOrDraftId) {
  const key = JSON.stringify([repo.toLowerCase(), type, numberOrDraftId]);
  return type + ":" + createHash("sha256").update(key, "utf8").digest("hex");
}
```

## Publish reviewed wording

The ISMS publisher may add a top-level `display` array to `policy.json` **before** fingerprinting and signing the release. For example, a disclosure requirement can tell contributors exactly what to review without naming a customer or quoting a contract.

```json
{
  "display": [
    {
      "measure": { "id": "TOM-TRANSFER", "revision": 1 },
      "en": "Review the road network excerpt before sharing it.",
      "de": "Den Ausschnitt des Straßennetzes vor der Weitergabe prüfen."
    }
  ]
}
```

Use at most one entry per exact measure pin in the catalogue. Supply both languages as single-line plain text, each at most 300 UTF-16 code units, without surrounding whitespace, markup, links or contact details. The publisher must review both strings for disclosure to **every** scoped reader. Syntax validation cannot detect a confidential name or contractual term. Keep internal IDs, evidence and private descriptions out of the wording.

Invalid entries reject the payload. When the field is absent, a pin has no wording, or contributing projects disagree, the view uses a generic translated explanation. It never falls back to the source TOM. An approved preview can show the reviewed wording before owner adoption.

## Try the synthetic OFF scenario

Run from the repository root with Node.js 24 and open the printed loopback URL.

```sh
node scripts/workspace-security-demo.ts 43166
```

Try **Projects** and PR **#42**. Inspect the disclosure review, missing access review, verified change and pending release approval. Switch to Preview and confirm the passing badge disappears. In issue **#41**, draft an answer and refresh Security. Check that the draft remains. This read-only server uses temporary data and accepts only local GET requests. Stop it with Ctrl+C.

The arguments are port (0 for automatic), scenario and role. For example, run `node scripts/workspace-security-demo.ts 43166 conflict auditor` after stopping the first server.

| Scenario | What to check |
| --- | --- |
| `active` (default), `stale` | Compare a current disclosure review with an expired record. |
| `pending`, `conflict` | Compare a pending shared adoption with incompatible provider restrictions. Switch projects and check that the restriction persists. |
| `deadline`, `expired`, `withdrawn` | Wait one minute from startup for the mandatory update, or inspect the immediate blocks. |
| `retry`, `missing`, `revoke` | Retry a failed read, inspect a missing policy, or refresh to lose access on the second read. |
| `foss`, `off` | Inspect the built-in baseline or the explicit disabled state. |

Use `contributor` (default), `owner` or `auditor` to inspect. The `operator` has no project grants. The `partial` account lacks access to one linked project and cannot inspect the shared repository.

## Rollout and rollback

1. Deploy the reader and importer together before adding any `display` entries. Older readers reject the extra field. Keep the existing workspace flag, project roles and mandatory source settings. No migration or new credential is needed.
2. Check a scoped repository, an item and a denied account. Compare the preview commit with the verified staged release. Confirm the operator console remains separate and no preview becomes active through inspection.
3. To roll back, stop refresh and preserve the complete signed journal, notices, mandatory mappings and owner decisions. Use compatible readers for any history containing `display`. If an older host cannot verify that history, keep affected actions on hold and restore a compatible reader. Never discard journal entries or relax a required source to make a rollback work.

## Verification

```sh
node --test runner/security*.test.ts runner/workspace-security*.test.ts admin/main.test.ts scripts/pipelines-version.test.ts
```

- **D1** The [browser test](../runner/workspace-security-browser.test.ts) uses Linux Chrome, a fresh profile, keyboard and pointer input, English and German, light and navy themes, reduced motion and 200% text size.
- **D2–D3** The [API tests](../admin/workspace-security-api-tests.ts) cover unavailable and stale results, account changes, linked projects, historical items and confidential values. Use the demo to inspect the loading, retry and focus behaviour.
- **D4** The [projection tests](../runner/security-inspection.test.ts) compare synthetic checks with the resolver, including changed inputs and expiring records. Execution receipts and write reconciliation do not apply to this read-only operation.
- **D5–D6** The [payload tests](../runner/security-payload.test.ts) and [staging tests](../runner/security-import.test.ts) cover optional wording, signed revisions and preview selection. Run the existing [admin tests](../admin/main.test.ts) alongside them. See [#166](https://github.com/thorsten-reitz/software-factory/issues/166) for acceptance criteria.
