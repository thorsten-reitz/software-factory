# Explore Common Context

Go to **Common Context → Explore notebook**. From **Projects**, select an offering to open its notebook directly. A single project can link to several offerings. **Show all** returns to the organisation, all visible offerings, kept revisions and follow-ups. **Sources and access** returns to the [watch controls](context-watches.md). Only a maintainer can connect an available source. An empty offering can still lead to its projects.

## Find and verify an answer

1. Open a mission, value or key result. Follow **Contributing offerings** to see explicitly linked offerings and their projects. Work counts do not measure progress. Use [these Markdown conventions](context-markdown.md) to describe relationships, ownership, change dates and approval state.
2. Search for a term such as `endpoints`. Search inspects up to 16 Markdown files per watch and 64 overall. **Back to results** repeats the search with fresh access. A relationship opens the same repository, directory, path and revision as search. **Return to previous document** retraces a link.
3. Choose **Ask about these passages**. Inspect the [cited lines and project evidence](context-questions.md) before recording a decision and example. You can keep the question local before setup. The live assistant requires a separate authorised Workbench session.
4. Select a second document and **Compare side by side**. Compare the origin, scope and state of both decisions. A draft that names an earlier decision does not change that decision's approval. To flag a conflict, enter a GitHub login and **Assign follow-up**. Both people need current access to both sources. The task appears under **Unresolved conflicts** for those two accounts. This is a private notebook task. It sends no notification and creates no GitHub issue.
5. **Keep this revision** saves the reference. If a later watch poll observes a new head, reopen the kept revision and **Compare with latest**. **Keep latest revision** adds the inspected revision without replacing the old one or changing existing work. An old correction cannot be submitted against a new base. Open the latest version, check the old edits and make a fresh comparison. Original bytes remain in the repository and require current permission on every read.
6. To correct a source, [draft and preview the correction](context-proposals.md). Save before leaving the editor. Only saved drafts survive a page reload. Check the reason, individual edits, affected references and potential classification change. Submission requires explicit confirmation, a separate publisher and repository review. A proposal cannot advance the watch.

## Rehearse locally

Use Node 24 in a disposable checkout. The example uses temporary data, recording doubles and a loopback address. No GitHub credentials or provider are needed.

```sh
node --test runner/context-notebook.test.ts runner/context-proposal.test.ts runner/notebook*.test.ts
node scripts/workspace-notebook-demo.ts 0 owner
```

Open the printed URL. Follow **Share evidence → KR 1 → Open Fitness Framework → OFF Engine**. Return through **Road networks**. Search for `endpoints` and compare **Link–node geometry** with **Connected roads**. Try “Which road connectivity checks already exist?” and inspect the source. Two disconnected loops can have matching endpoints. Decide whether to report the number of components. Select a linked project and record a decision and example. This fixture has no model or specification release. The [question tests](../runner/notebook-ask.test.ts) exercise the registered source plan, test conversation and permitted and refused releases.

As `owner`, assign a conflict to yourself. Reopen it and make a correction. Change `classification: internal`, add a link to `missing.md`, save a reason and reload. Check the impact and discard it or confirm the simulated request. **Check review status** shows a simulated PR number. No PR exists at that address. Restart with `0 partial` to verify that the shared repository's requirement is absent. With `0 reader` there are no project grants. Stop with Ctrl+C.

[Service tests](../runner/notebook-workspace.test.ts) cover stale inputs, permissions, replay, old versions and the difference between a confirmed merge and an observed canonical revision. [Linux Chrome tests](../runner/notebook-browser.test.ts) exercise keyboard and pointer input, both languages and themes, reduced motion and 200% text. A skipped browser run leaves that verification pending.

## Deployment and recovery

Deploy matching runner and admin versions. No map migration or repository enrolment is needed. Verify a read-only account and a restricted project member before enabling optional host services. Register [implementation evidence and live assistance](context-questions.md#host-integration-and-verification) and the [publisher](context-proposals.md#enable-one-route) separately. Keep each grant narrow. Confirm an access withdrawal with a previously opened citation.

Keep `dataDir/context-notebooks` private. It holds account-specific corrections, pins and follow-up references. Do not copy these files to other accounts. Drafts and pins carry no authority. Reopen the notebook after an interrupted reply and check the saved draft, follow-up or PR state before retrying. If access cannot be checked, verify the watch, repository and project membership first.

For rollback, settle pending [publication requests](context-proposals.md#verify-and-roll-back), disable optional registrations and restore matching service versions. Preserve private data, the admin signing secret and the existing Workbench history and witness together. No rollback of the Markdown sources or project map is required.
