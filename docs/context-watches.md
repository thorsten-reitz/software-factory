# Connect a Common Context source

A watch follows one reviewed GitHub branch and directory for an organisation or offering. A maintainer can connect several sources to one offering. The factory records the commit and check time. It retrieves a requested Markdown document at its exact revision under current permissions.

Adding a watch leaves the runner repository list, labels, environments, jobs, policy imports and exports unchanged. Removing a watch leaves independently configured builds running. A watch grants no assistant access or publication rights.

## Try the isolated OFF example

Use Node 24 in a disposable checkout. The fixture uses a temporary workspace and simulated GitHub responses. It needs no credentials.

```sh
node --test runner/context-watch*.test.ts admin/main.test.ts
node scripts/workspace-watch-demo.ts 0 keeper advance
```

Open the printed loopback URL. In **Common Context**, choose **Add context source**, the OFF offering and `off-demo/context`. Select `main`, leave the directory empty and choose **Preview change**. Check the audience, affected links and commit. Choose **Confirm** once. Wait for the host to register the watch. Choose **Check for updates**, then **Read document** and **Compare versions** for `README.md`. The example changes from “Match endpoints.” to “Count components.” Pause, resume and remove the watch, inspecting each preview.

Stop with Ctrl+C. Run again with `0 keeper lost` to drop the first confirmation reply. Reload the status and check that there is one watch. With `0 reader normal` a watch is already connected. Verify that the reader can open the document and has no watch controls. The Linux Chrome tests exercise keyboard and pointer input in German and English, both themes and 200% text size. A browser skip on another platform leaves that check pending.

## Prepare a reviewed source

1. Deploy matching admin and runner versions. Check the [active workspace map](workspace-map.md#activate-on-a-configured-factory-host). Use the existing organisation ID and, for an offering, its existing ID. No project, placeholder build repository or operator role is needed for a context-only source. Browser creation of offerings and projects belongs to [#136](https://github.com/thorsten-reitz/software-factory/issues/136).
2. Configure a dedicated GitHub App for context. Install it on selected repositories with **Contents read** and automatic **Metadata read** only. Disable webhooks. Keep the App, installation and signing key separate from job Apps and policy readers. Never list a dedicated policy repository as a context source. Verify the repository's numeric GitHub ID, owner, canonical branch and permitted directory independently.
3. Make the signing key available to both host services using [Infisical](server-setup.md#set-up-infisical-and-the-host-credential). Use a separate `infisical.references.github` entry for `keyRef`. Alternatively replace `keyRef` with `keyFile` pointing to a root-owned PEM under `/etc/software-factory/` with mode 0600. Keep key material and bootstrap secrets outside the catalogue.
4. Review the following example as a **fragment** of the host's private `config.json`. Replace every synthetic value before use. Preserve the other settings. Omitting `contextSources` leaves watches disabled.

```json
{
  "contextSources": {
    "off-notebook": {
      "organisation": "example",
      "offering": "off",
      "repo": "example/off-context",
      "repoId": 7001,
      "branches": ["main"],
      "root": "guides",
      "maintainers": ["keeper"],
      "readers": ["keeper", "reader"],
      "proposers": ["reader"],
      "app": {
        "appId": 301,
        "installationId": 302,
        "slug": "context-reader",
        "keyRef": "context-key"
      }
    }
  }
}
```

The catalogue key is the stable source ID. Use a lowercase letter followed by up to 47 lowercase letters, digits, underscores or hyphens. Omit `offering` for organisation material such as mission, values and OKRs. Omit `root` to allow the whole repository. A maintainer can select the approved directory or a directory below it. Keep proposal branches out of `branches`. Protect each listed branch through the repository's review process.

Enable `admin.workspace.enabled` and run `sudo factory-admin install` after changing access or rolling back to refresh the proxy login list. Check admission with separate browser profiles. An explicitly listed person without project membership can open the workspace for Common Context. This does not grant project access or access to the operator console.

| Grant | Additional requirements |
| --- | --- |
| `maintainers` | GitHub must confirm at least read access. List a maintainer in `readers` separately to allow document reads. |
| `readers` | The signed-in user needs current GitHub read access, even on a public repository. An offering link or service token is insufficient. |
| `proposers` | Include the person in `readers` and require effective GitHub write or admin permission. This identifies eligibility for a future [reviewed proposal](https://github.com/thorsten-reitz/software-factory/issues/135). The watch cannot edit files. |

For an enrolled build repository, the active map must link the repository to a project. The person also needs permission in **every** linked project. An auditor in any of them cannot propose changes. After linking a project, verify both source and target permissions again before reusing a passage. The ordinary [Workbench source checks](../runner/workbench-source-policy.ts) and policy gates still apply.

## Operate and verify the watch

The browser submits a request. The runner rechecks the actor, binding, scope and approved revision before applying it. If a reply is lost, use **Reload status** before resubmitting. A changed preview requires fresh review. Active watches become due for a poll every five minutes. **Check for updates** requests an earlier check. A paused watch retains its last observation. **Remove watch** stops new retrieval through that binding. Existing work keeps its pins, which confer no continuing access.

| Observation | Action |
| --- | --- |
| New revision available | Compare the current and previous commits. A proposal on a different branch cannot advance the watch. |
| Refresh failed | Check the service, credentials, network and API limits. A previous successful check cannot prove freshness. |
| Directory removed | Verify the reviewed branch and directory. Preview a replacement if needed. |
| Access revoked or unavailable | Check current user permissions, service access, repository identity and map. Do not rely on cached content. Review a fresh binding after a move, replacement or catalogue change. |

Use exact paths relative to the selected directory. Regular UTF-8 `.md` and `.markdown` files are limited to 256 KiB. The [path checks](../runner/workbench-source-content.ts) cover the full repository-relative path, up to 16 components and 240 bytes. Symlinks, submodules, unsafe paths and truncated trees are rejected. Each GitHub adapter operation has a 20-second deadline and an 8 MiB response budget. The watch keeps at most 32 previous heads for the current binding. It is not a document archive.

On an authorised staging installation verify a context-only repository and a shared build repository. Check the same actor before and after source revocation. Compare job counts, project grants, policy sources and existing pins before and after removal. Keep evidence private. The isolated exercise does not establish live repository access, project onboarding or the complete OFF journey.

## Recover or roll back

Keep `dataDir/context-watches` private. It holds requests, observations and receipts. If a request remains pending, first check the runner and reload the status. After a crash, an empty per-source `.lock` directory can remain. Before clearing it, drain work, stop both `software-factory-admin.service` and `software-factory.service`, verify no writer remains and preserve the state directory. Review the matching request and receipt. Remove only the confirmed stale empty lock directory with `rmdir`. If the lock is occupied, the state is inconsistent or another writer may be active, stop and investigate. Restart the services and verify the original request before considering another change.

For a planned downgrade, pause or remove watches and settle all requests first. Preserve the latest state and the private configuration. Remove the optional catalogue, roll back the two services together and refresh the proxy login list. Recheck independent build routes and restrict the dedicated App if no longer needed. Review any retained request before restoring the catalogue. Never clear the workspace map, job configuration or original pins to undo a watch.
