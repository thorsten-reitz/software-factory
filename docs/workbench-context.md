# Workbench sources, decisions and return navigation

Open a [working document](workbench-documents.md). Under **Context**, expand **Sources, decisions and question**. The issue or pull request at the top is the original work item. The list below it holds additional references. You can work without a delivery or a session.

## Check and pin a source

1. Choose **Add a source**, select a repository in this project and enter the GitHub issue or pull request number. Choose **Check source**. Follow the title to inspect the original item in its Workbench. Use Back to return.
2. Verify the repository, item type, number and revision, then choose **Pin source**. Checking alone leaves the shared context unchanged.
3. Use **Refresh** to check for updates. An issue uses the time its title, body or state last changed. Comments, labels and assignees do not count as a change. A pull request uses the head commit. When the revisions differ, compare the pinned and current values and check the source. Select **Review change** and then **Use current revision** to accept it.
4. **Remove** hides the reference from the active list. Previous revisions and their restrictions stay attached to work derived from them.

**Pinned and current** means the service verified both GitHub identities and the revision. The Workbench omits references it cannot verify. An empty list gives no information about other members' access.

## Record a decision and return to work

The [Assistant preview](workbench-assistant.md) cites the active pins when you ask about a saved selection or request a change. Accepting a suggestion updates the working document. Record any wider decision or outstanding question here.

Enter the team's decisions and outstanding question under **Decisions and question** and choose **Save notes**. Each field accepts 4,000 UTF-16 code units. These notes belong to this project and work item. Another authorised browser can reopen the confirmed notes and pins through the Workbench link. A question here is a shared note. To answer a factory clarification, use the item's separate reply workflow.

On a competing edit, compare the stored notes with yours before keeping or discarding your edits. After an uncertain save, use **Try again**. It reuses the original request. A newer save by another author still takes precedence until you explicitly reconcile it.

- Follow a pinned source or a **Linked deliveries** link. The Workbench saves an ordinary draft before a same-tab visit. A failed save, a conflict or pending context edits keep the editor open. Resolve the problem or explicitly save or discard the notes before retrying.
- Use browser Back to return to the selected project, document selection, scroll position and active panel. The browser restores that position only for the same account, map, item and confirmed document version. Text, relationship identifiers and titles stay out of the return state. Position is local to this tab.
- Under **Connections**, inspect a permitted session, its attempts, the latest result of a finished session or an experiment summary. **Back to connections** rechecks the list. The service uses the [delivery session](delivery-session-history.md) access checks even for unassigned items. Native transcripts, logs, task text and private verification scenarios stay on the host. Experiment summaries need a read-only host provider. The demo supplies one for testing. Live experiment creation is tracked in [#209](https://github.com/thorsten-reitz/software-factory/issues/209).

## Access and handling

[PROJ-35](https://github.com/thorsten-reitz/software-factory/issues/205) uses the item binding from [PROJ-34](workbench-documents.md), [delivery and specification paths](delivery-contributions.md) and the [source provenance contract](security-actions.md). Each read and write checks the original project lifetime, repository and item identities and the current map. Every source needs its own access check. A grant in the current project alone cannot unlock another project's source. Removal of a shared binding preserves the original restrictions. Auditors may inspect accessible records. Creating, updating or removing a pin requires edit rights on both sides.

The host records the identity and revision of GitHub metadata. It does not import source bodies. Metadata has unknown classification, requires review and has no approved transfer destinations. Notes and document versions record their contributing pins, including earlier and detached versions. These restrictions continue to apply after removal. If the host cannot establish the original identity or permission for an inherited source, it withholds the affected content. Restore the original access or verified identity before trying again. Never clear a pin, remove an index or change a grant to bypass a handling decision.

The private `GET /workspace/context` endpoint takes the bound `ref`, `revision` and account `scope`. Add `repo` and `number` for a candidate or `connection` for a fresh, scoped inspection. Only current, authorised rows are returned. `POST` uses the same base query, same-origin request protection, an item-specific token, an opaque `base` and a unique `requestId`. Actions are `pin`, `repin`, `remove` and `notes`. A stale input returns 412 and a reused request ID with different content returns 422. The response after a replay shows the latest confirmed state.

## Verification and rollout

Run the following from the repo root with Node 24. The browser suite runs on Linux with Chrome.

```sh
node --test admin/main.test.ts
node --test --test-name-pattern="#205" runner/workspace-security-browser.test.ts
node scripts/workspace-delivery-demo.ts 0 contributor context
```

Open the printed loopback address. From **Publish roads** (R#7), pin R#4, select text in a long draft and follow the source. Return, follow **Road service release** and check both the direct link and the route through **Road check v1**. Inspect a session and go Back. Confirm the text, selection and scroll position. Compare S#7 in the two projects. Try these isolated variants with the last argument changed.

| Scenario | Check |
| --- | --- |
| `stale-context` | Pin R#4 from R#7, refresh and review the changed revision before updating it. |
| `failed-context` | Save decisions and a question. Retry after the dropped reply, then reopen from another browser. |
| `revoke-context` | Pin S#7 from R#7. The shared grant disappears while the response is in flight. Check the fresh session and the old link. |

The automated checks cover English and German, light and navy, keyboard and pointer at 200% text size, stale inputs, changed permissions and recovery. These manual records cannot publish anything, trigger a runner job or provide acceptance evidence. Protected action approval in [#130 D4](https://github.com/thorsten-reitz/software-factory/issues/130) is inapplicable. The [operator boundary](decisions/admin-page-only-writes-requests.md) stays unchanged.

Deploy the admin build, then refresh workspace tabs. Existing PROJ-34 documents open without migration. The first context write creates a private record under `dataDir/workspace-context`. Keep it with the full map history, `workspace-documents`, delivery data and admin secret in a consistent protected backup. The pilot allows 32 active pins and 256 distinct source versions per work item. Monitor capacity for the 8 MiB context and 16 MiB document indexes. A failed or oversized write leaves the previous confirmed state in place.

Before rollback, finish pending saves and disable workspace access. Earlier builds cannot enforce the new context restrictions or interpret document indexes with provenance. Keep the workspace disabled on those builds. Preserve both stores together, restore the compatible build and verify a restricted document and an auditor account before reopening. If a write was interrupted, follow the [activation lock recovery procedure](workspace-map.md) and restore a matched backup for damaged records.
