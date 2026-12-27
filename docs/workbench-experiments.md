# Try a private alternative in the Workbench

Open a [working document](workbench-documents.md) as a contributor or owner and save it. Under **Private experiments**, give the copy a name and choose **Create private copy**. You can make several copies of one saved version. Only you can see their names, text and history in the workspace. Other participants see the working document and its existing history until you promote a copy.

## Edit and compare

1. Write in **Private alternative** and choose **Save alternative** or press Ctrl+S (Command+S on macOS) in that editor. The main editor above it still saves to the shared document. Wait for **Saved** before leaving. Unsaved private text lives only in the tab.
2. Select **All experiments** to reopen a saved copy. Active copies also appear in **Connections** under [Context](workbench-context.md). After following a related item, use Back to return to the same saved alternative and selection. Access is checked again.
3. Select **Compare versions** to inspect the text you forked, the latest saved working document and the private alternative. Your original base stays fixed. Save any pending changes to the document and context before promoting.
4. If the working version has changed, use **Edit alternative** to incorporate any changes you want to keep. Save and compare again. Choose **Use my alternative instead** to acknowledge that the entire current text will be replaced. There is no automatic merge.
5. Choose **Review promotion**. Check the three texts and either **Cancel** or choose **Promote to working document**. Only the last step saves a new shared version under your name. Another intervening change requires a fresh comparison and review. The earlier text remains in **Version history**.
6. To abandon a different copy, choose **Discard experiment** and confirm. Discard and promotion are final for that copy. The decision stays in your history. Discard does not erase the host's records.

These are manual alternatives. The [assistant](workbench-assistant.md), [controlled runs](workbench-execution.md) and [continuation](workbench-continuation.md) still use the shared document. An experiment has no assistant session, tool access, credentials, handover or publishing capability. Promotion can make earlier suggestions stale. None of these experiment operations changes a repository, ticket, session or delivery.

## Recover safely

| Situation | Next step |
| --- | --- |
| The reply was lost | Keep the tab open and choose **Try again**. The service checks the same request ID and payload before retrying. After a reload, check the experiment and document histories first. |
| Two tabs edited the same copy | Compare the latest saved alternative with your local text. Choose **Use saved alternative** or merge the changes locally, choose **Keep my edits** and save. |
| A source, pin or policy changed | Check the original and the current restrictions. An outdated copy cannot be promoted. Once the working document and pins are current, start a fresh copy. |
| The original closed or access changed | Closed items are read-only. If a grant, project lifetime or source can no longer be verified, access can be withheld. Reopen from My Work under the correct account after the issue is resolved. |

## Host contract

[PROJ-39](https://github.com/thorsten-reitz/software-factory/issues/209) uses the exact issue or PR identity, project lifetime, document history, context and current offline editing policy. Every read and decision checks the author and applicable projects, including restrictions inherited from detached sources. A copy keeps its base receipt, source revision, pins and policy revision. Promotion retains the contributing restrictions. The [operator request boundary](decisions/admin-page-only-writes-requests.md) is unchanged.

- `GET /workspace/experiment` takes the Workbench `revision`, bound `ref` and account `scope`. It returns the author's permitted entries, working version and opaque `base`. Add `id` to inspect a copy. Active copies include the three texts. Context links use an account-scoped locator.
- `POST /workspace/experiment` uses the same query without `id`, the site origin and its own `X-CSRF-Token`. Send JSON with `action`. Every mutation includes a fresh UUID `requestId`. Reuse it only for an identical retry. A conflicting reuse returns 422.
- `fork` needs the confirmed `base` and a trimmed `label` of up to 80 characters. `edit` needs `id`, alternative `version` and `text` up to 256 KiB. `discard` needs `id` and `version`.
- `review` is a read-only POST with `id`, `version`, current `base` and `resolve`. Set `resolve` only to the comparison's divergence flag after resolving any conflict. Review returns a proof tied to this author, copy, version and comparison. `promote` requires the same fields, that `review` proof and a request ID. On 412 inspect the new state before deciding again.

The private history records actor, time, map and policy revisions, version and request fingerprints. A promoted document version commits its receipt and review fingerprint together. No private label or experiment ID is added to the shared version history. Protected execution evidence and session handover checks in [#130](https://github.com/thorsten-reitz/software-factory/issues/130) do not apply to manual host edits.

## Verify with synthetic OFF data

Run from the repository root with Node 24.

```sh
node scripts/workspace-delivery-demo.ts 0 contributor experiments
```

Open the printed contributor and owner URLs in separate windows. On **Publish roads**, save a working version as the contributor. Create two alternatives, edit one and discard the other. Check that the owner sees only the shared version after reopening the item. Start the promotion review, save an edit as the owner and confirm as the contributor. Check that the comparison now shows the owner's edit. Resolve the conflict, cancel once and then review and confirm. Check both accounts for exactly one new shared version. Stop the temporary demo with Ctrl+C.

Repeat with `lost-experiment` to lose the first promotion response and verify a single save on retry. With `revoke-experiment` use **Review topology** to exercise loss of a shared grant during a private edit. All fixtures use temporary data and no live GitHub or runner connection.

```sh
node --test admin/main.test.ts
node --test --test-name-pattern="#209" runner/workspace-security-browser.test.ts
```

The first suite includes direct requests, store races, isolation and recovery. The second uses Linux Chrome for English and German, light and navy, keyboard and pointer at 200% text size. It also checks return navigation, cancellation, two accounts, uncertain replies and revocation.

## Upgrade, backup and rollback

Back up the workspace before installing the admin update and refresh open tabs. No map changes, new credentials or backfill are needed. Open a saved item, check the empty list, fork a copy and verify isolation with a second account before enabling general use.

Keep `dataDir/workspace-experiments` private and include it in the same consistent backup as [documents, context, map, secret and delivery data](workbench-documents.md#upgrade-backup-and-rollback). Monitor disk space. Each fork and edit stores a full body. The private index is limited to 16 MiB per author and item. If a write is interrupted, follow the [activation lock recovery procedure](workspace-map.md) before retrying. Restore a matched backup if a referenced body, base or receipt is missing.

Before any promotion, reverting the admin code hides the private copies. Preserve their data. **After the first promotion an older document reader cannot read the new receipt.** Keep a compatible reader or stop writes, preserve the current data and restore a consistent pre-promotion backup with the old code. Restoring that backup also reverts later work. Reconcile those changes before reopening access. Never strip receipts or remove individual indexes to force a rollback.
