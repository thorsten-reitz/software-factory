# Request a Common Context correction

Open a [watched Markdown document](context-watches.md). Choose **Draft a correction**, edit the text, record why it should change and choose **Save private draft**. Use **Preview saved correction** to inspect individual edits, related documents, unresolved references and possible classification changes. Verify incomplete coverage against the repository. [Document links and classification labels](context-markdown.md) help with this review.

**Discard correction** removes the local draft. **Confirm and request review** authorises a separate request for this exact comparison. The repository audience will be able to see the submitted content, reason and GitHub login. Include only information that audience may receive. A saved draft, model suggestion or source watch gives no publication authority.

## Enable one route

Publication is off by default. An operator must review the destination, repository audience and automation that a new branch or PR can trigger. Enable publication only where a human-authored Markdown proposal to that same repository is permitted.

1. Configure the [read-only watch](context-watches.md#prepare-a-reviewed-source). For this example the source ID is `off-notebook`. Require reviews on every allowed canonical branch. Reserve `sf-context-*` for proposals and exclude these branches from watches. Prevent other writers and automation from replacing proposal heads.
2. Create a separate GitHub App for the runner. Give it **Contents write** and **Pull requests write** plus automatic **Metadata read**, on selected repositories only. Give it no protection bypass. Keep its App ID, installation, slug and signing key separate from job, creator, source and policy Apps.
3. Make its key available to the runner through [Infisical](server-setup.md#set-up-infisical-and-the-host-credential) under a separate GitHub key reference. Alternatively use `keyFile` pointing at a root-owned mode 0600 PEM under `/etc/software-factory/`. Use one key source. Leave the read-only App in `contextSources` unchanged.
4. Add this fragment to the private host configuration, replacing all example values. The key identifies one existing source. The watched repository ID, branch and directory determine the destination. Roll out matching runner and admin versions.

```json
{
  "contextProposals": {
    "off-notebook": {
      "appId": 701,
      "installationId": 702,
      "slug": "context-proposer",
      "keyRef": "proposal"
    }
  }
}
```

The actor needs both `readers` and `proposers` for that watch and effective GitHub write or admin permission. For an enrolled repository the actor must also have editing rights in every linked project. Keep the watch active and the repository unpaused. After changing proxy admission, follow the watch setup instructions. A test deployment uses a recording receiver only.

## Check the result

The signed comparison expires after ten minutes. The runner checks the current grant, binding, workspace revision, repository identity, protected branch and pinned head before publication. It creates one branch from the inspected revision and proposes one existing Markdown file. The admin service never writes to GitHub. The runner can neither update the canonical branch through this route nor merge the PR.

| Workspace state | What to do |
| --- | --- |
| Review requested | Use **Check review status** after the runner poll. If a reply is lost, reload this document before attempting anything else. |
| Pull request created | Open the linked PR and use normal repository review. The proposal remains separate from the watched content. |
| Rejected | Inspect the PR if one exists. Check for a closed PR, changed base or head, expired comparison or denied grant. Check the watch for updates and review a fresh comparison. |
| Merged | GitHub confirmed a merge for the expected proposal head and target. Wait for the next watch poll or request a check. Inspect the updated canonical revision separately. Kept revisions and work item pins remain unchanged. |

GitHub ref creation and PR creation are separate steps. A refusal or interruption can leave a proposal branch. The runner reconciles the exact branch and PR after a restart. Once PR creation has been claimed, it performs only reads for that request. If the outcome remains unknown, check all open and closed PRs for the exact `sf-context-<request ID>` head and inspect the branch before any manual intervention. Never resend a request on the assumption that a timeout means no write occurred.

## Verify and roll back

Run `node --test runner/context-proposal.test.ts` with Node 24. The isolated watch fixture and simulated GitHub receiver cover allowed, denied and changed inputs, tampering, duplicate clicks, lost replies, closed PRs and confirmed merges. No external credentials or live writes are used. On an authorised staging repository, verify a change using disposable text and check that the watch advances only when the reviewed canonical branch changes.

Protect `dataDir/context-proposals` and the existing admin signing secret. The private queue includes the replacement and reason until PR creation is claimed or the request settles. Signed receipts retain source and base references, actor, revision, policy and review digests, times and confirmed PR number. Private notebook drafts have a separate lifecycle. After an interrupted local write, stop both services, verify that no writer is active and preserve the state before removing only a confirmed stale, empty `.writing` directory.

For a planned downgrade, settle outstanding requests and PRs first. Remove the optional publication route, revoke its dedicated credentials and roll back the two services together. Preserve receipts and review pending work before re-enabling any route. Removing the route cannot undo an existing branch, PR or merge. The read-only watch can continue independently.
