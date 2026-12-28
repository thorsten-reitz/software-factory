# Write and reopen a Workbench document

In **My Work**, open a GitHub issue or pull request, choose the project if prompted and select **Open Workbench**. You can also follow a [delivery link](delivery-contributions.md). **Context** shows the next step, the original item, its source revision, linked deliveries and the security disclosure. Collapse either side of the editor to make room. The selection stays in the editor. After a save, **Assistant** offers a [local preview of questions and reviewed edits](workbench-assistant.md).

Each project has one shared Markdown document per original item. Your colleagues with access can read the saved text and earlier versions. Linking the same item to two deliveries leaves both links pointing to the same document. Items without a delivery work too. A different project has its own document even when it shares the repository.

Expand [Sources, decisions and question](workbench-context.md) to pin another issue or pull request, record decisions or inspect a permitted session and its result. Following a workspace link saves ordinary edits first. Use Back to restore your place.

To try a different approach privately, save the working document and [create an experiment](workbench-experiments.md). Only a confirmed promotion changes the shared text.

## Save and recover

1. Type in **Document**. After one second of inactivity, the editor saves to the factory host. You can also choose **Save** or press Ctrl+S (Command+S on macOS) in the editor. Each version holds up to 256 KiB of UTF-8 text.
2. Wait for **Saved** and check the version, author and time. **Copy link** in the Workbench copies the selected item and project as an opaque bookmark. Open it in another authorised browser. The bookmark still works if the item leaves the queue.
3. Open **Version history** to inspect earlier text and its pinned revision. For an issue this is the time its title, body or state last changed. For a pull request it is the head commit. To restore a passage, copy it into the current document and save a new version.

| What happened | What to do |
| --- | --- |
| A save is unconfirmed | Stay in the tab and choose **Try again**. The host checks the original request ID, so a lost response cannot create a duplicate. Text typed during the save stays in the editor. |
| A colleague saved first | Compare the latest saved text with your draft. Merge any changes you want into the editor, choose **Keep my text**, then **Save**. **Use saved text** discards your local changes. |
| GitHub changed | The title, body or state of the issue changed, or the pull request has a new commit. Comments and labels do not interrupt you. Check the original item and compare the displayed revisions. Choose **Use new source and keep my text**, then **Save**. The earlier versions keep their original pins. |
| The source closed while you were typing | If you still have access, copy any unsaved text before leaving. Closed, merged and completed items are read-only. |
| Access changed | Sign in again and reopen the link. If the original item or permission can no longer be verified, the service withholds the document. |

Unconfirmed changes exist only in the tab. Closing it, reloading the page or losing access can discard those changes. Keep the tab open until the save is confirmed. The application keeps the text out of URLs, browser storage, request logs and the My Work overview.

## Access and interfaces

[PROJ-34](https://github.com/thorsten-reitz/software-factory/issues/204) uses the [active map](workspace-map.md), My Work links, the exact GitHub lookup used by delivery links and the existing security disclosure. Contributors and owners can edit if they have edit rights in every project sharing the repository. An auditor grant anywhere in that set limits access to reading. Each save retains the earlier project restrictions too. Removing a repository from a project cannot broaden access to existing text. A project recreated with an old ID starts a new lifetime.

- `GET /workspace/work` with `workbench=1`, `revision` and `ref` verifies the selected item. On entry from My Work, the response binds the link to the verified repository node and project lifetime. The browser updates the bookmark in place.
- `GET /workspace/document` takes `revision`, `ref` and the account's `scope`. It returns the current source revision, document, version metadata, edit eligibility and a scoped request token for editors. An empty document starts at version zero. Supply `version` to read just that version's text.
- `POST /workspace/document` uses the same query without `version`, the site's origin and `X-CSRF-Token`. Submit `base`, `requestId`, `text`, `sourceRevision` and `repin` as JSON. On 412, compare the returned state before a new save. A reused request ID with different input returns 422. For an uncertain result retry the identical payload.

The service verifies the account, project scope and source on each request, including retries and older versions. The access check runs again under the workspace activation lock before publication to the host. Saving cannot send content to a model, trigger a job, edit GitHub, accept a delivery or issue an operator request. Protected-action approval evidence in [#130 D4](https://github.com/thorsten-reitz/software-factory/issues/130) does not apply to this manual edit. The [operator boundary](decisions/admin-page-only-writes-requests.md) stays in place.

## Verify with synthetic OFF data

Run with Node 24 from the repository root.

```sh
node scripts/workspace-delivery-demo.ts 0 contributor workbench
```

Open the printed loopback URL. Choose **Publish roads** in the waiting group. Check **Road service release** under **Linked deliveries**, write a draft, and open the Workbench link in another browser profile. Make competing saves, compare, recover and check the history. Verify that **Review topology** (also issue 7) and unassigned **Validate geometry** have independent drafts. The demo uses temporary storage and no live GitHub or runner connection. Stop it with Ctrl+C.

Repeat with `mixed` or `auditor` instead of `contributor` to check read-only access. Replace `workbench` with `unavailable-document`, `failed-document`, `lost-document` or `stale-document` to exercise recovery on **Publish roads**. Use `revoke-document` with **Review topology** to remove the shared grant during a save.

```sh
node --test admin/main.test.ts
node --test --test-name-pattern="#204" runner/workspace-security-browser.test.ts
```

The first suite checks direct requests, project and source changes, storage integrity, recovery and editor state. The second uses Linux Chrome for keyboard and pointer checks in English and German, light and navy, at 200% text size. It also opens the same draft in independent browser profiles.

## Upgrade, backup and rollback

Include `dataDir/workspace-experiments` in document backups. After the first promotion, follow the [experiment rollback procedure](workbench-experiments.md#upgrade-backup-and-rollback) before reverting the admin code.

Deploy the admin code and refresh open tabs. No map migration, new credentials or backfill are required. Check an initially empty item and confirm a saved version reopens under the same grant. Check an auditor account before inviting editors.

Releases up to 0.6.0 pinned an issue to GitHub's update time. These pins stay valid until the title, body or state of the issue changes. After going back to 0.6.0, an issue can ask once more to accept the new source. The text is kept.

Keep `dataDir/workspace-documents` private. The host stores immutable Markdown bodies and a per-document index with a fingerprint of the source identity, project lifetimes, version metadata and retry receipts. Each save adds a full body. Monitor disk usage and preserve the entire directory in a consistent backup with `dataDir/workspace-map`, `dataDir/admin/secret` and the delivery stores. Session archives alone cannot restore documents.

If a save was interrupted, check the [workspace activation lock](workspace-map.md) and confirm no writer is running before moving a stale lock aside. Retry the original request. If the index or a referenced body is damaged, restore the matched backup before editing again. Include `dataDir/workspace-context` with every backup of working documents. Follow the [context rollback procedure](workbench-context.md#verification-and-rollout) before reverting to a build that predates source pins.
