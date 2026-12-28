# Review and activate a workspace map

The factory host holds the authoritative copy of project memberships. The authoring repository can be offline. Only a host maintainer can inspect the complete map. A configured lead can [request project setup](project-setup.md) within a reviewed scope. The host checks and activates each request. The browser has no general grant editor or activation endpoint.

For experiments, include [reviewed project facts](experiment-baselines.md) in the host map. These facts do not grant access.

Run `sudo factory-admin workspace routes` before and after a map change to compare [Workbench assistance and engineering](workbench-routing.md), even before the first activation. The private report lists each repository's current route and identifies those running under observation that enforcing policy would hold.

Use [delivery plans](project-deliveries.md) to describe a release or outcome in an existing project. Editing a plan leaves the reviewed map and policy adoption unchanged.

Use [Common Context watches](context-watches.md) to connect a reviewed Markdown source to the organisation or an offering. Explicitly authorised readers and maintainers can open Common Context before a project exists. The watch does not enrol repositories or grant project access.

## Try the synthetic example

The [example map](../workspace-map.example.json) uses two projects with the same display name, a shared repository and a third project without an offering. Use a disposable host configuration for the walkthrough. **Never enable the example accounts on a live host.** This exercise uses the same entry point as `factory-admin workspace` and makes no GitHub calls. Run it from the checkout on a host with Bun and jq.

```bash
umask 077
demo=$(mktemp -d)
jq -n --arg dir "$demo/data" '{
  dataDir: $dir,
  repos: ["example/ra", "example/rb", "example/shared", "example/unlinked"]
}' > "$demo/config.json"
demo_workspace() { FACTORY_CONFIG="$demo/config.json" bun run admin/workspace-cli.ts "$@"; }
cp workspace-map.example.json "$demo/draft.json"

demo_workspace validate "$demo/draft.json"
demo_workspace preview "$demo/draft.json" > "$demo/first.json"
jq . "$demo/first.json"
```

Check that `example/shared` links both `sample-a` and `sample-b`, and that `example/unlinked` is reported as a gap. The contributor has a grant only in A. The owner in A is an auditor in B, so only read access is predicted for the shared repository.

```bash
demo_workspace activate "$demo/draft.json" --approve "$(jq -r .approval "$demo/first.json")" --review DEMO-1
demo_workspace inspect
first=$(demo_workspace inspect | jq -r .revision)

jq '.projects[1].repositories = ["example/rb"]' "$demo/draft.json" > "$demo/change.json"
demo_workspace preview "$demo/change.json" > "$demo/second.json"
jq .changes "$demo/second.json"
```

Removing B from the shared repository **expands** access. The contributor gains read and answer eligibility, and the owner gains answer eligibility. The runner still checks trust before accepting any answer. The preview changes no live grants.

```bash
demo_workspace activate "$demo/change.json" --approve "$(jq -r .approval "$demo/second.json")" --review DEMO-2
demo_workspace preview-rollback "$first" > "$demo/undo.json"
jq .changes "$demo/undo.json"
demo_workspace rollback "$first" --approve "$(jq -r .approval "$demo/undo.json")" --review DEMO-3
demo_workspace inspect
```

The final map matches the first one. The new revision points to the second via `previous` and the first via `rollbackOf`. The three demonstration review references stand in for real review records.

## Prepare a private draft

Keep the JSON draft, review output and history private. Copy the reviewed draft to the host outside the source checkout. Do not include customer policy text, credentials or tokens.

- Use a stable, unique lowercase ID for the organisation, each offering and each project. Start with a letter or digit and use letters, digits, dots, underscores or hyphens. Rename display names freely. References and grants follow IDs.
- Set organisation defaults for `language` (`en` or `de`) and `theme` (`light` or `navy`). Offerings and projects can override individual values.
- Give every project explicit `offerings` and `repositories` arrays. Both can be empty. With multiple offerings specify one linked ID as `primary`. A single offering is automatically primary. Display defaults come from the project, then its primary offering, then the organisation. Every linked offering remains a source for future restrictions.
- Use existing `owner/repository` names from the host's `repos` list. A shared repository must appear under every relevant project. An unlinked repository grants no workspace access. The preview requires the relevant capability across all linked projects.
- Use GitHub's spelling for each `login`. Assign exactly one role per login and project. `contributor` and `owner` are eligible for clarification replies subject to runner trust. `auditor` is read-only. Offering membership, GitHub permissions and operator status confer no project grants.

## Activate on a configured factory host

1. Keep a working operator in `admin.users`. For a first installation leave `admin.workspace.enabled` off during review. When migrating inline grants, copy them into the draft before removing the inline list.
2. Run `sudo factory-admin workspace validate /private/draft.json`, then `sudo factory-admin workspace preview /private/draft.json`. Check the full proposed map, reverse links, unlinked repositories, affected projects, role changes and gained or lost capabilities. Review the output in the private approval process.
3. Run `sudo factory-admin workspace activate /private/draft.json --approve DIGEST --review REFERENCE`. Use the exact `approval` digest from the reviewed preview and a short reference such as `ACCESS-42`. The digest binds the validated proposal, current revision and configured repositories. It detects changes after preview. The maintainer is responsible for verifying approval in the referenced review.
4. Run `sudo factory-admin workspace inspect` and check the revision, actor, time, review, repository links and gaps. Keep the revision ID for rollback. Use `inspect UUID` to read an archived revision. If the outcome of a command is unclear, inspect before retrying.
5. Set `admin.workspace` to `{ "enabled": true }` in `/etc/software-factory/config.json` for first enablement. Run `sudo factory-admin install` after enablement, membership changes or rollback to refresh the proxy's login list. Revocations apply at the service on the next request even before the proxy refresh.
6. Verify the [access table](server-setup.md#enable-the-optional-workspace) in separate browser profiles. Compare **Projects** with the active revision. Check that each account sees only its own roles, project IDs, offerings and default sources. A workspace-only account must receive 403 at `/api/status`. Compare visible repositories, work counts and reply eligibility with the preview and current runner trust.

## Choose workspace defaults

**Preferences** shows each effective setting and its source. The account editor lists the organisation, primary offering, project and personal values that apply. A project can use any number of offerings. Only its primary offering supplies defaults. The service still checks every linked project for access to a shared repository.

- **Save** applies one personal choice across devices. **Reset** removes that choice, so future changes to inherited values take effect. Close with **Done** to refresh the current view. An explicit destination or item link takes precedence over the saved opening view.
- The language and theme shortcuts in the workspace header change the current view only. In the item panel, the shortcuts and **Preferences → This item** apply only to that open item in that tab. The choice ends on a project switch, closing or leaving the item, reload, sign-out or closing the tab. A copied link contains no preferences. Use **My account** inside the panel to change an account default.
- **Queue order** initially uses **Priority**. **Oldest first** and **Newest first** keep unknown dates last. **Project** orders by display name and ID, using the first alphabetically for a shared item. Ties retain server priority. The list's **Sort by** control changes only the current list. Save a new default in Preferences.
- Concurrent saves to different settings merge. If another device changes the same setting, inspect the confirmed value and choose **Reapply** to try again. After an uncertain save, **Check again** reads the current account before another attempt.

A reviewed map can add optional defaults to the organisation, offerings or projects. Use `order` with `priority`, `oldest`, `newest` or `project` and `view` with `work`, `context` or `projects`. Existing maps retain Priority and My Work. The following example restricts the available queue orders and themes while leaving language and opening view unrestricted.

```json
{
  "id": "example",
  "name": "Example",
  "defaults": { "language": "en", "theme": "light", "order": "priority", "view": "work" },
  "choices": { "order": ["priority", "project"], "theme": ["light"] }
}
```

Replace only the `organisation` object in a disposable map to try the example. Each supplied choice list must contain distinct supported values including its organisation default. An invalid or newly disallowed choice is skipped with a visible explanation. A failed account read leaves inherited settings usable and disables saving until recovery.

The signed-in member reads `GET /workspace/preferences?revision=<current>&project=<selected>`. Omit `project` for organisation defaults. A same-origin POST to that path changes one `field` using its confirmed `version`, the desired `value` or `null` for reset, and the account-bound request token. The host keeps these display settings under `dataDir/workspace-preferences` using the case-insensitive GitHub login, separate from the reviewed map. The single admin service serialises each read, comparison and atomic update. No operator or runner request is created.

### Verify preferences after an upgrade

No map change is required. Run `node --test admin/main.test.ts` with Node 24. The synthetic tests cover alternate principals, shared-project contexts, conflicts, failure recovery, independent tabs and temporary changes. On a test host use two browser profiles with the same account. Save defaults in one, reload the other and open a shared bookmark under both project contexts. Try the item shortcuts, then copy the link into another tab. Verify the saved defaults remain intact. Sign in as the contributor and confirm the shared item remains unavailable. Check both languages and themes by keyboard at 200% text zoom.

Before rolling back to a version that predates these optional map fields, activate a reviewed compatible map using the rollback procedure below. The older service ignores the account files. Retain the files for the next upgrade or remove them through your normal account-retention process.

## Use My Work

Open `/workspace` as a project member. Operators still land in the console at `/` and need their own project grant to see project work.

**Decisions** combines eligible work across every permitted project. The default order is incidents and critical failures, clarifications, failed or interrupted work, reviews, then routine dependency updates. Older decisions come first within each priority. A confirmed clarification answer can resume work. My Work cannot change assignments.

- **Assignment** filters the list using explicit issue assignees and PR review requests. A direct match takes precedence over co-assignees. Team requests appear under Others with a team label. Unknown assignments are separate from confirmed unassigned work. Assignment never grants access.
- **Waiting** includes dependencies, CI, queued jobs and decisions requiring someone else. Missing wait times stay unknown. A hidden dependency is described generically. Clarifications require contributor or owner rights in every linked project and current runner trust.
- **Delegated to the factory** includes all visible active jobs. **Only jobs I delegated** needs explicit evidence from the intake label, a confirmed handover or a matching running dependency review. Assignment and authorship do not establish who delegated a job.
- **Recent drafts** shows whether a separate draft provider is connected. To edit a shared document for a GitHub issue or pull request, open the item and choose [Open Workbench](workbench-documents.md). You can reopen the saved document from the same project and item or use **Copy link** in the Workbench.

Use **Refresh** for a current overview. Visible tabs also refresh the queue after five minutes. An incomplete result marks missing data and offers a retry. A failed read clears the affected results.

### Open and share a work item

Click a row or focus it and press Enter to open the details panel on the right. Check the status, next actor and source. **Maximize** shows additional details including assignment evidence, linked projects and the source revision when available. **Restore** returns to the narrower panel. **Related work** links to permitted blockers, dependent issues and associated pull requests. When the queue shows a review as a single PR, the issue and PR still open separately. GitHub checks your permissions when you follow a source link.

A shared item appears once and matches every linked project filter. From **All projects**, choose a project each time you open a shared item. A project filter or bookmark supplies that choice automatically. Use the project selector in the panel to switch. **Projects** highlights the selected project. **Common Context** identifies it and indicates when shared content is unavailable. Access still requires the appropriate role in every linked project.

Use **Copy link** to share `/workspace?item=<opaque>`. The link identifies the item and selected project. Each recipient signs in and the service checks their current access. An invalid link and an inaccessible item both show **This item is unavailable.** For a temporary source failure, choose **Try again**. If a row lacks a stable source ID, it has no item link. A GitHub number alone cannot identify the original item.

A bookmark can still show a closed issue, merged or closed pull request, or completed factory item as read-only if GitHub confirms the original identity. These records stay out of the queue. There is no history browser.

Choose **Back to My Work** or press Esc to return to the list. Browser Back follows your navigation through items. This tab's history keeps search, filters, sort order, expanded groups, scroll position, selection and focus across refreshes and language or theme changes. If the selected item has left the results, the list says so. A new tab opened from a copied link starts with its own list. A changed account or access revision invalidates the saved view.

### Inspect an action

Select an item in **My Work** and choose an action in the panel. The information icon means that you can inspect a missing prerequisite. **Back to item**, Escape and browser Back close the inspection. The item link stays the same, so sharing it never shares an action or answer.

| Action | What opens |
| --- | --- |
| Continue | Current item details or a verified factory question with a link to the exact GitHub comment. Eligible members can preview and confirm one reply. A draft needs a reachable provider as well as a listing. |
| Ask | The selected reference and revision, with an explanation when the assistant is unavailable. No model receives content. |
| New | The selected project and source reference. Creation tools are not connected yet. |
| Hand over | The destination repository and the need for review and confirmation when permitted. This cannot submit work or start the factory. |

A completed item can provide context for a future **Ask** or **New**. It cannot be handed over. Read-only members can inspect current work and verified questions. The service checks contributor or owner roles across every linked project for other destinations. Runner trust also applies to handover and replies.

The read-only `/workspace/action` endpoint checks the account, map revision, selected source and current destination again. A changed item or incompatible destination requires reopening the item. A temporary source error offers a retry. The workspace withholds a question if it cannot verify the current factory comment, its author and the absence of a later authorised answer. A GitHub App posts its question before it sets the label. Such a comment counts through the publication stamp the runner adds to it. The check looks back at most 500 relevant timeline entries. Use the issue link to check GitHub when the question is unavailable.

### Answer a clarification

Choose **Continue** on an open factory question. Contributors and owners need permission in **every** linked project and existing runner trust. The assignee can be someone else. An auditor in any linked project can only read. If the question, audience or offered options cannot be verified, check GitHub directly.

1. Check the repository, issue and audience. Choose an option and optionally add a note, or write your own answer. The recommendation is a suggestion. Text is limited to 2,000 characters after trimming and normalising line endings.
2. Choose **Preview answer**. Review the complete comment including the correlation marker, cleaned text and attribution. The attribution uses the host language. Editing requires a new preview. **Cancel** queues nothing.
3. **Confirm and request posting** can resume the existing factory workflow. Keep the panel open for updates or choose **Check status**. Each person gets a separate request. The runner checks current permissions, trust, target, audience, hold, open state, question and options before publishing the first valid answer. Duplicate clicks reuse the same request.

| Status | Meaning and next step |
| --- | --- |
| Requested | Waiting for the runner. If another answer is uncertain, later requests wait for verification. **Not sent yet** means that GitHub certainly has no comment, for example because the runner got no token or GitHub refused the request. The runner tries again after 3, 6, 12 and up to 60 minutes and checks everything again each time. Other answers do not wait for this one. |
| Posted | The runner observed the exact comment under its GitHub identity, including the actor, request ID and full body. Follow the link to the response. |
| Refused | The item or permissions changed, another answer was verified, the answer could not be sent in eight tries (about three and a half hours), or an operator released it. Return to the item and check its current state. After the last two you can answer again. |
| Unknown | Publication may have succeeded, for example after a timeout. The runner looks for the comment without sending again, at most ten times in about three and a half hours. If the panel says that the runner stopped looking, give the reference to an operator. |

The workspace service accepts only a scoped preview or confirmation. It checks the signed-in account, origin and a separate request token. Only the runner can post. Deploy both services together. Neither workflow changes the operator allowlist, project grants or runner trust.

**Release a stuck answer.** An unknown answer reserves its question, so nobody else's answer is posted until it is settled. When the runner stops looking, it logs `workspace:answer-stuck` with the repository, issue and reference. An operator then settles the answer on the host:

1. Run `sudo factory-admin workspace answers`. It lists every open answer with its status, person, issue, the question's comment and the `marker` that the answer's comment starts with. It never shows the reply. The decision history stays in `dataDir/workspace-answers/records/<id>.json`.
2. Open the issue on GitHub and look for a comment by the factory with this marker, also an edited one. A lookup reads up to 1,000 recent comments, so a timeout or the absence of a match does not prove that nothing was posted.
3. If there is no such comment, run `sudo factory-admin workspace release-answer ID`. On its next pass the runner looks once more. If it finds the exact comment, the answer counts as posted. Otherwise it refuses the answer with the reason `released`, records who released it, and the question is open again. Waiting answers follow if the question is still current.

If the comment is there but was edited, the runner cannot match it. Release the answer as well: as long as the marker is still in place, the comment counts as this person's answer, and the runner refuses later ones because the question is no longer open. Only answers with the status `unknown` can be released. A release also works while the workspace is disabled or after the repository was detached, then without the last lookup. `workspace:answer-unsent` in the runner log names the kind of failure of a try that certainly posted nothing: `GitHub unavailable` (the checks before the post failed, also without a token), `not started`, `no login`, `no connection` or a refusal such as `HTTP 403`.

Restrict the entire `workspace-answers` directory and its backups to the host services and authorised operators. A pending request contains the sanitised reply until refusal or publication starts, and again while a reply that certainly was not sent waits for its next try. Decision records and publication claims retain references, digests and decisions without the reply or question text. Keep the directory and `dataDir/admin/secret` together across upgrades and restores. Do not replay an older snapshot of pending requests without reviewing possible GitHub activity since the backup.

To suspend workspace answers, disable workspace entry. On the next pass the updated runner refuses requests without a possible comment on GitHub and pauses observation while disabled. Earlier runners ignore the separate queue. Check outstanding requests and preserve decisions before a rollback. Operator requests remain independent.

### Check the queue after an upgrade

No extra grants, configuration or migration are required. On a test installation, compare a member of both projects with a member of one. Open a shared item as the member of both projects, copy its link and check that the restricted member can neither find it in search nor see its details through the link. Inspect **Continue** on a current clarification and verify the repository, issue number and comment. Check that **Hand over** offers no submission. Change the selection, then use Escape and Back to verify that the earlier filters return. Confirm the operator console still opens independently.

For a repeatable local check, run `node --test admin/main.test.ts` with Node 24. The fixtures exercise scope changes, GitHub pagination, assignment and recovery, a 1,000-item overview and all four action contracts with synthetic destinations. Check the optional defaults and choices before rolling back to a release with an older map schema.

## Verify a scoped read

Open **Projects** and search for a repository shared by A and B. A member of A alone must see no match or contribution to the work counts. Someone with access to both projects sees it in each. If one grant is read-only, both views show read-only access to the shared repository. The primary offering affects display defaults only.

- The service uses the signed-in GitHub login and the active map. There is no second list of grants, per-user GitHub permission lookup or stored decision history. Direct access on GitHub is independent.
- Each project counts open issues with the configured factory label in its visible repositories. Open clarifications carry `factory:question`. A shared repository counts once per linked project. If GitHub does not return complete data for a repository, for example after a rename or when an issue carries two `factory:*` labels, only this repository is marked as unavailable. The project says that its counts are incomplete and offers a retry. Members without access to that repository see no difference. My Work also covers incidents and review requests. Deployment approvals and repository setup remain in the operator console.
- Only eligible contributors and owners with runner trust see that they can answer a current question. Projects provides a read-only preview of eligibility. It cannot submit answers.
- Session checks run on focus and every 30 seconds in visible tabs. Changing the map revision clears the old view on the next check. Issue counts and reply eligibility load on entry and refresh at the first successful check after five minutes. Reload for an immediate update. Each item request checks the current scope and trust again. A failed request clears results and offers a retry. A member with no eligible repositories can still see the project and sign out.

To exercise this without a live installation, run `node --test admin/main.test.ts` on Node 24. The scope tests activate the example map in temporary storage with synthetic users and issue data. They cover alternating sessions, direct requests, grant changes during reads and a delayed consumer. For a rollback of the UI, use the preceding admin release with the same active map, or [disable workspace entry](server-setup.md#enable-the-optional-workspace). Neither path requires a map migration.

## Roll back or recover

Run `sudo factory-admin workspace preview-rollback UUID` for an archived revision. Review the new impact, then run `sudo factory-admin workspace rollback UUID --approve DIGEST --review REFERENCE` with the fresh approval. Inspect the result and refresh the proxy. A rollback creates a new revision and records its source. Old approvals cannot be replayed against a changed base.

The host writes one complete active record atomically under `dataDir/workspace-map` and retains earlier revisions in the same private directory. Back up the directory with restricted access. If the active record is missing or corrupt, restore the complete store from a trusted backup before reviewing another change. Never remove the store to clear an error. If activation was interrupted and `dataDir/.workspace-activating` still exists, first confirm no writer is running, then move the stale lock directory aside and inspect the active state before retrying.

Preserve `dataDir/admin/secret` on the host across restarts and upgrades. Never publish it. The service derives a separate key from this secret to encrypt and authenticate item links. Losing or rotating the secret invalidates existing links. Copy fresh links from the queue after a rotation. The service needs no bookmark database or permission log.

If a bound repository was detached, workspace reads fail closed until you activate a corrected map. The runner keeps working on the other repositories: it decides about policies from the reviewed map, and `scripts/repo-control.sh detach` warns if the map still names the repository. Inspect `detached` on the host and review a corrected draft. Prefer removing the binding in a reviewed change before detaching the repository. A failed validation or rejected approval leaves the active revision untouched.
