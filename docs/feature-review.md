# Review a feature specification

The specification and its entry in `features/INDEX.md` travel together in one pull request. A human must review the exact proposal and merge it through the normal repository process. Only then can the feature owner validate the current default branch for [factory handover](feature-handover.md).

## Enable a repository

1. [Attach the repository](project-setup.md) to the project. Check the workspace map, project language and [action history](action-history.md). Keep the admin and runner at matching versions. Use a disposable repository for the rehearsal.
2. Require pull request review on the default branch. Reserve `sf-spec-*` for proposals. Restrict other automation and writers from replacing proposal heads. Check the CI and webhook effects of a new branch and PR.
3. Install a separate GitHub App on the selected repository. Grant **Contents write**, **Pull requests write**, **Issues read** and automatic **Metadata read**. Grant no branch protection bypass. Keep the App, installation, slug and signing key distinct from the job, setup, policy and Common Context Apps.
4. Configure a separate GitHub [Infisical reference](server-setup.md#set-up-infisical-and-the-host-credential). Alternatively replace `keyRef` with a `keyFile` under `/etc/software-factory/`, owned by root with mode 0600. The admin uses read-scoped tokens for the index and dependencies. Only the runner requests a publication token. No fallback to legacy credentials is available.
5. Get the repository's GitHub **node ID** from `gh api repos/OWNER/REPO --jq .node_id`. Add this fragment to the private host configuration, replacing the synthetic values. Match the registered repository name exactly.

```json
{
  "featureRepositories": {
    "off-demo/shared": {
      "repoId": "R_example",
      "proposers": ["owner"],
      "app": {
        "appId": 801,
        "installationId": 802,
        "slug": "feature-review",
        "keyRef": "feature-key"
      }
    }
  }
}
```

A proposer needs editing permission in every linked project and current GitHub write or admin permission. Disclosure, access and policy checks apply independently. Any release of Common Context material needs its own authority. Test deployments use recording adapters only.

## Inspect and submit

- Check the current default branch, repository identity, exact commit and project language. A missing setup file defaults to German. A missing index can be created with the specification. A failed or incomplete read cannot establish a free ID.
- Preview both files. Verify every line is appropriate for the repository audience. Private notes, a delivery's internal description and assistant authority stay on the host. Confirm only the displayed pair. A changed input or an expired ten-minute preview requires fresh review.
- After the runner opens the PR, review the complete diff. Approve the proposed commit in GitHub before merging. If corrections are needed, close the PR and submit the corrected version from the workspace. A replacement commit, different base, absent approval or differing merged content cannot establish review.
- When the host reports a verified merge, run the [feature checks](feature-checks.md) against the current default branch. A review request, open PR or merge notification alone cannot authorise an issue. The review App has no issue write permission.

The reader verifies immutable Git tree entries and blob contents. It accepts regular, non-executable files up to 256 KiB, up to 128 specification files and fewer than 500 items per label, including closed items. It looks up both the configured factory label and `factory:done` to include completed dependencies. The merge check accepts fewer than 100 review records. An adapter operation has a 16 MiB response budget and a 60-second API deadline. Truncated trees, unsupported paths, unreadable evidence and exceeded limits require inspection.

## Recovery and rollback

Reload the original draft after an interrupted confirmation. A single request per repository and feature ID can be pending. The runner rechecks the current source, permissions, draft and approval before writing. The host records the proposed commit before creating the branch. Once the PR creation request is claimed, recovery can only observe the exact branch. If the outcome remains uncertain, inspect all PR states for that `sf-spec-<request ID>` head. A branch can exist without a PR. Never issue another write to diagnose a lost response.

Keep `dataDir/feature-reviews`, the signed private versions in `dataDir/workbench-sessions`, the admin signing secret, action history and independent witness together. A missing discovery marker does not clear a witnessed request. Restore matching state with writers stopped. Before downgrading, finish pending reviews and reconcile handovers, remove the optional repository registration and disable the dedicated App. Preserve the journals and any existing reservations. Reverting the services cannot undo a published branch, PR or merge.

Run `node --test runner/feature-repository.test.ts` with Node 24. The tests use isolated temporary state and simulated GitHub responses, including a lost PR reply and changed review evidence. They do not establish access to a live repository.
