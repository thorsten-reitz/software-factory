# Authorise a saved issue in the installed assistant

The pilot uses the [FOSS session checks](foss-assistance.md) and [source checks](workbench-sources.md). It adds an explicit owner decision under `FOSS-ASSISTANT:2`. A v1 recording, a catalogue entry and the factory switch supply no such decision. The assistant cannot approve a new project, change a repository or submit engineering work.

## Prepare the host records

Work on the isolated pilot host after its separate approval. Keep the assistant disabled until the approvals are in place. Use the active workspace map, verified action history and an already saved issue. Each linked project must have an active `FOSS:1` policy. The contributor needs normal workspace write access, runner trust and inclusion in the operator's project and deployment member lists.

The operator maintains two root-owned regular files with mode 0600 under `/etc/software-factory/assistant`. Replace them atomically. They contain no provider key. Keep them out of the data directory, job mounts and repository.

- `owners.json` binds an individual authenticated operating-system account to a verified GitHub login. A minimal example is `[{"unix":"pilot-owner","uid":1001,"github":"off-lead"}]`. Verify the mapping independently. Remove stale accounts and mappings before reassigning a UID.
- `profiles.json` is a JSON array of at most 32 issue profiles and 4 MiB in total. Never include two profiles for the same issue. Use separate issues for contributors working with their own saved text. Record the approved models together in the same issue profile.

Use the exact [profile shape](../runner/workbench-installed-approval.ts). This example illustrates one **incomplete** synthetic record. The empty model list prevents activation. Supply the current values described below before review.

```json
[{
  "version": 1,
  "rule": "FOSS-ASSISTANT:2",
  "binding": "active-map-uuid",
  "item": {
    "type": "issue", "project": "off-engine", "generation": "project-generation-uuid",
    "repo": "off-demo/engine", "repoId": "OFF", "number": 42, "sourceId": "issue-42",
    "sourceRevision": "2026-12-10T15:00:00.000Z"
  },
  "members": ["off-contributor"],
  "grantRevision": "sha256-of-versioned-grants",
  "allowQuestions": true,
  "questionClass": "synthetic",
  "review": "routine",
  "expiresAt": 0,
  "limits": { "turns": 4, "tools": 8, "bytes": 524288, "durationMs": 240000, "tokens": 100000 },
  "registrations": [],
  "resources": [{
    "pin": {
      "kind": "file", "id": "coverage", "repo": "off-demo/engine", "repoId": "OFF",
      "project": "off-engine", "generation": "project-generation-uuid",
      "sourceId": "3c2efe45323bb61118bf827ca8b72ac1cc0b4df5", "root": "checks", "path": "checks/coverage.md", "mode": "100644",
      "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "digest": "31e64e66473fa94f7e6ae7b8a54cf0bf51d8a5dc43c17c1dedb4ac638447a096",
      "uses": ["read", "search", "model", "cite"],
      "handling": {
        "categories": ["synthetic"], "obligations": [],
        "destinations": ["anthropic-messages"], "audiences": ["engine-team"]
      }
    },
    "text": "A local match does not establish network-wide connectivity."
  }]
}]
```

1. Verify the map revision and project generation separately. Copy the repository node ID, issue node ID and [content revision](../runner/issue-revision.ts) from the authenticated host's issue record. Use the most recent creation, edit, title or state change time. An old draft pinned to GitHub's broader `updatedAt` may need repinning. The admin checks for an exact match on submission and repeats the read over its private socket before every external call. A closed, completed, transferred or changed issue or a missing result holds dispatch. Repinning an issue requires an updated profile.
2. Review the actual collaborator, service, bot and release permissions. Use the lowercase SHA-256 of that versioned ACL snapshot as `grantRevision`. Maintain the pin whenever a grant changes. This pilot consumes private host snapshots and does not poll GitHub using engineering credentials. Withdraw a failed review immediately. A fresh review requires a fresh snapshot version.
3. Include only preclassified public or synthetic resources from this issue's project and repository. Use `git ls-tree <commit> -- <path>` in the verified source checkout to check the commit, file mode, path and Git blob ID. Set `sourceId` to that 40-character blob ID. The host verifies both the Git blob ID and the lowercase SHA-256 digest of the UTF-8 bytes including line endings. For an issue resource use `kind: "issue"` and `number` in place of `root`, `path` and `mode`, with the issue node ID and revision. A file read is limited to 8 KiB. Use short passages and keep enough tool operations to search the full inventory. Remove a resource immediately if its classification or grant changes.
4. Follow [model qualification](workbench-registration.md). For deployments managed in [Admin](model-deployments.md), copy one or more complete non-secret summaries from the `registrations` output of `scripts/workbench-candidate.ts --active` into `registrations`. Use `--check FILE` only for the original file workflow. Each summary includes the catalogue, exact revision, deployment ID, paying account and label, settings, parameters and tools. Compare the actual audience and destination with each source. Set `expiresAt` to the approved absolute expiry in Unix milliseconds. Choose `review: "exact"` if individual operations require independent review in My Work.
5. Check the contributor list, free-question permission and classification for the contributor's words. The v2 exception applies only to the instruction and the selected text from the contributor's own saved draft. The credential scanner covers both inputs, the eligible source content and the final outgoing bytes, including prior model output. It can miss customer information typed by hand. The contributor must keep customer and other confidential information out of the draft selection and question. Unknown contributors, detached references and promoted private experiments hold the request. An accepted model edit retains its original authority until undone.

## Record an authenticated decision

The standard installation uses `/opt/software-factory` and root-owned state. Install the [wrapper](../scripts/workbench-owner.sh) as a root-owned command. Keep the wrapper, Bun, the checkout and all parent directories unwritable by project reviewers. For a different checkout path, pin both paths in the installed wrapper before granting access.

```sh
install -o root -g root -m 0755 /opt/software-factory/scripts/workbench-owner.sh /usr/local/sbin/workbench-owner
```

Use `visudo` to permit only that fixed wrapper for mapped accounts, with ordinary sudo authentication, `env_reset` and `NOSETENV`. A single-account example is `pilot-owner ALL=(root) NOSETENV: /usr/local/sbin/workbench-owner`. Never grant access to the interpreter or permit editing the mapping. The command uses sudo's login and numeric UID. It accepts no path, deployment or reviewer arguments.

A current owner of **each** linked project performs these steps with their own account. The number is the zero-based profile index. Check the exact repository, grant revision, classified pins, permitted members, limits, expiry, registered deployments and account before copying the displayed review revision. The review revision binds the entire file entry, reviewer, project and current access and send policies. The command checks it again on every decision.

```sh
sudo /usr/local/sbin/workbench-owner inspect 0 off-engine
revision='<reviewed revision from inspect>'
sudo /usr/local/sbin/workbench-owner pass-access 0 off-engine "$revision"
sudo /usr/local/sbin/workbench-owner adopt 0 off-engine "$revision"
```

Access review and disclosure adoption are independent. A grant review expires after 90 days or earlier under shorter retention. Repeating a command cannot extend it. Adoption pins each deployment separately. Adding a second approved deployment leaves existing sessions on the original one. Every actual question creates a new bounded session under the still-current owner decisions. The protected history binds those decisions to the exact session, release pins and observed operations.

To withdraw free questions for this profile, run `inspect` and use `sudo /usr/local/sbin/workbench-owner revoke 0 off-engine "$revision"`. Any linked owner can stop further use of the approved registrations. Withdrawal is permanent for these approvals. To resume, review a fresh scope, including a new expiry. If repository access is wrong, use `fail-access` instead of `pass-access` to hold that grant revision across issues. In an emergency, disable the service first. An already transmitted request cannot be recalled.

Run `node --test runner/workbench-installed-host.test.ts` to verify the synthetic approvals, refusal, current authority, saved draft journey, reviewer separation and recovery. Real sudo, provider calls, publication and staging require separate approval.
