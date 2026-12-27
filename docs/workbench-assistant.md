# Review changes to a saved selection

For a supervised host, see [Ask about project evidence and review a draft](workbench-conversation.md). The following instructions cover the local preview.

Open a [working document](workbench-documents.md) and save some Markdown. **Assistant** shows [assistance and engineering availability](workbench-routing.md) separately. **Ask** quotes your selection in the local preview. **Suggest edits** proposes bold emphasis on the first and last words, regardless of your instruction. The preview has no live model or tools. Messages are shared with authorised readers of this project and work item. Keep secrets out of prompts.

For a registered test runner, see [Follow a controlled Workbench run](workbench-execution.md) to inspect a file, review a tool request and bring its confirmed suggestion into this same comparison.

## Try the review

From the repository root with Node 24, run `node scripts/workspace-delivery-demo.ts 0 contributor assistant`. Open the printed loopback address. The isolated OFF records never reach GitHub or a model.

1. Open **Publish roads** and choose **Open Workbench**. In **Context**, check and pin `off-demo/r#4`. Save a decision and an outstanding question under [Sources, decisions and question](workbench-context.md).
2. Write `Check the roads` twice in the document, save and select the second occurrence. In **Assistant**, enter “Which words did I select?” and choose **Ask**. Inspect the quote, author, version, range and source citations. Version history stays unchanged.
3. With the same selection, enter “Emphasise the first and last words” and choose **Suggest edits**. Compare **Before** and **Proposed**. Accept the first change. Only the second occurrence now reads `**Check** the roads`. Leave the last change pending or reject it. **Cancel remaining changes** withdraws every undecided change in that proposal.
4. Reopen the same Workbench link in another authorised browser. Check the conversation, decisions, question and document version. Choose **Undo** on the accepted change. The original text returns in a new version. The previous versions, decisions, authors and times remain available.
5. Propose another edit. Save a different document version from the other browser before accepting. Refresh the conversation or try accepting. Review the new version and select the passage again. An unrelated edit, changed source, changed policy or changed pin set invalidates the old diff. Use **Version history** to recover a passage manually after the proposal becomes stale.

## Recovery and limits

- A pending document save, a conflict or unsaved context blocks new assistant actions. Save or discard the relevant changes first. Unsent prompts and uncertain requests stay in this tab. Confirm a request before closing it.
- For a lost response, choose **Try again**. The host checks the original request ID before any new write. Replace the final demo argument with `lost-assistant` to drop the first acceptance response after it commits. Verify one new version after retry.
- Use `revoke-assistant` on **Review topology** (S#7) to revoke a shared grant during a reply. The session must refresh without disclosing text. If a source alone becomes unavailable, the conversation is withheld. A document with independent permissions remains usable.
- A prompt accepts up to 4,000 UTF-16 code units and a selection up to 16,000. The pilot stops new messages after 100 exchanges or when recorded events exceed 6 MiB. Space remains for pending decisions and undo. The document has its [own limits](workbench-documents.md). An oversized result leaves the suggestion pending.

## Host contract and verification

[PROJ-36](https://github.com/thorsten-reitz/software-factory/issues/206) uses the confirmed document, GitHub identity and project lifetime from #204, the source bindings and notes from #205 and the host's offline policy and source provenance checks. Questions never write a document revision. **Ask** and **Suggest edits** use no runner, model session, external transfer, publication or protected tool action. [Controlled runs](workbench-execution.md) use a separate request with execution limits and protected approval receipts. The [operator boundary](decisions/admin-page-only-writes-requests.md) stays unchanged.

- `GET /workspace/assistant` takes the bound item `ref`, workspace `revision` and account `scope`. It returns the current document version, conversation, citations, review states, an opaque base and a separate write token for eligible users.
- `POST` uses the same query, same-origin protection and `X-CSRF-Token`. Send a UUID `requestId`, `base`, document `version` and one action. For `ask` or `edit`, include `prompt`, `lang`, exact `selection` and half-open UTF-16 offsets `start` and `end`. For `accept`, `reject` or `undo`, use the returned `turn` ID and zero-based `hunk`. For `cancel`, supply the turn ID alone with the common request fields. Only the host derives replacement bytes. A 412 requires comparison. Reusing an ID for different input returns 422.
- The service rechecks the current map, original project grants, source identities including detached contributors, pin revisions and the item's `edit-offline` decision. A proposal records private provenance including UTF-8 excerpt boundaries. A review records the actor, time, policy revision, map revision and turn reference. Only an authorised view receives message text. Incomplete output never becomes a reviewable change.

Run `node --test admin/main.test.ts` for service and view contracts. On Linux with Chrome, run `node --test --test-name-pattern="#206" runner/workspace-security-browser.test.ts`. The browser checks use English and German, light and navy, keyboard and pointer at 200% text size, and separate browser profiles. These tests use synthetic data.

## Upgrade and rollback

Deploy the admin build and refresh open tabs. No migration, provider configuration or new credential is required. Existing documents acquire a conversation on the first confirmed message. Private event files live alongside immutable Markdown versions under `dataDir/workspace-documents`. One index rename publishes a review event and any changed text together. Back up the entire directory together with `workspace-context`, map history, admin secret and delivery data.

For an interrupted write, follow [activation lock recovery](workspace-map.md) and retry the same operation. If an indexed event is damaged, restore a consistent backup. Do not remove individual events or indexes. Before rollback, finish pending saves and disable workspace access. Older builds cannot read indexes containing conversation references. Keep the workspace disabled until a compatible build and matched data are restored. Verify a restricted document, an auditor and a previously accepted change before reopening.
