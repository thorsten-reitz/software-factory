# Link work to a delivery

In **Projects**, open a [delivery](project-deliveries.md) and expand **Contributing work**. The count includes each verified, currently linked item you can read. An incomplete result means some items could not be checked. Try **Refresh** before relying on it.

1. Choose a repository or search across the permitted repositories in this project. Search by title, enter an issue or pull request number, or paste a workspace item link from this factory. A title search covers the 25 most recently updated issues and 25 most recently updated pull requests per repository. Use the number or a bookmark for older work, including closed issues and merged pull requests.
2. Check the repository, number and type before selecting **Link**. For example, `off-demo/r#7` and `off-demo/s#7` can both contribute to a release. You can explicitly link the same item to a second delivery.
3. Open an item, expand **Linked deliveries** and follow a delivery name. Use Back to return to the selected item. The same panel is available from GitHub items in **My Work**. An item outside the actionable queue opens as a read-only reference. For open items, eligible editors can still [work on the project document](workbench-documents.md).
4. Choose **Unlink** on the mistaken association. The other links and the original issue or pull request stay intact. Open **Link history** on the delivery to see the actor, time, action, link revision, plan revision and observed GitHub revision for each change.

A contributor or owner must have write eligibility in every project using the repository. An auditor grant in any of them limits that repository to reading. Missing any required grant removes its items, history and counts. The operator allowlist confers no project role. A bookmark grants no access. Changing offerings, bindings, assignment or queue state never assigns work. Only explicit links in the selected project are returned.

The [specification handover demo](delivery-handover.md) adds exact specification revisions and verified issue links to the same panel. It uses a recording provider. Ordinary installations continue to offer direct GitHub links only.

## Interface for other workspace views

[PROJ-30 / #194](https://github.com/thorsten-reitz/software-factory/issues/194) consumes the [active map](workspace-map.md), project delivery summaries, scoped My Work bookmarks and read-only GitHub snapshots. Use `/workspace/contributions?revision=<active-map>&project=<id>` with the following parameters. All replies are private and uncached.

| Request | Result |
| --- | --- |
| GET with `delivery=<id>` | Verified items, accessible history including previous unlinks, active count and completeness. Check each row's `linked` and `editable` flags. Eligible editors receive a request token. |
| GET with repeated `delivery` parameters | Up to 50 distinct deliveries in one project. Each active item appears once with its contributing deliveries and their histories. Read-only. |
| GET with one `delivery` and `q` | Search redacted titles and repository names or look up an exact number. Optional `repo` narrows the lookup. Empty text lists recent results. |
| GET with `ref=<opaque-item>` | Resolve a current GitHub item and list its linked delivery summaries in this project. Add a single `delivery` to obtain a verified picker row for that plan. |
| POST with one `delivery` | Same-origin JSON and `X-CSRF-Token` scoped to actor, map, project and delivery. Send a UUID `requestId`, `action` of `link` or `unlink`, current `planRevision`, and the verified row's `ref`, `sourceRevision` and `version` as `base`. |

Lookups use at most four repositories concurrently, deduplicate requested numbers and read up to 25 exact targets per GitHub query. An unavailable repository leaves verified results from the others usable. The server verifies repository name and node ID, object kind, number and node ID. The original observation is the time an issue’s title, body or state last changed, or the PR head SHA. A new title or new bookmark preserves the association. A transfer or replacement cannot redirect it. Missing or unverifiable sources disappear from the count and mark the lookup incomplete.

After a lost reply choose **Try again**. A repeat returns the current association even after a later inverse change. A conflicting request ID returns 422. Stale plan, item or association revisions return 412. Refresh and review the latest version before deciding again. A 403 or 409 requires a fresh session or grant check. Inaccessible and unknown selections both return 404. A 503 leaves the result unconfirmed. If the tab was closed, reopen the plan and check its history first.

## Verify with disposable OFF data

Run under Node 24 from the checkout. The demo uses a temporary directory, loopback and synthetic providers. Stop it with Ctrl+C.

```sh
node --test admin/main.test.ts
node --test --test-name-pattern="#194" runner/workspace-security-browser.test.ts
node scripts/workspace-delivery-demo.ts 0 contributor lost-link
```

Open **Road service release**, search for 7, link R#7 and retry the dropped reply. Link closed S#7 too. Check that both appear once and R#4 remains unassigned. Follow S#7 to the release and back. Unlink R#7 and check for three history entries. Repeat with `0 mixed links` for read-only S, `0 auditor links` for both read-only, and `0 contributor revoke-shared` for revocation during the first lookup. Only R remains after the fresh session check.

The Linux Chrome tests cover English and German, light and navy, keyboard and pointer at 200% text size. Direct service tests cover changed grants, competing edits, repository reuse, stale inputs, incomplete results and lookup counts. Provider tests inspect the read-only queries. The [request-only operator boundary](decisions/admin-page-only-writes-requests.md) is unchanged. Protected action policy evidence and human acceptance checks in #130 D4 do not apply here. Saving a link updates only host metadata. It cannot edit GitHub, start or change an execution, or count as acceptance.

## Rollout and recovery

Deploy the admin changes and reload open tabs. Existing installations need no backfill or new credentials. Open a known delivery and verify it has no assigned work before the first explicit link. Back up `dataDir/workspace-contributions`, `dataDir/workspace-deliveries` and the full `dataDir/workspace-map` history together. Session archives alone cannot restore links.

Each project uses the same uninterrupted project lifetime as its plans. The private link index references immutable changes and reconciles duplicate requests. Only indexed changes are published. Do not promote a staged file after a crash. If `dataDir/.workspace-activating` persists, stop the service and verify all writers and map activations have stopped. Preserve the stale lock for diagnosis and move it aside before restarting. Restore damaged histories from a consistent backup with writers stopped.

To roll back, restore the previous admin version and reload the workspace. Verify the plans and My Work still open. Keep the separate contribution directory and its matching map and plans for a later upgrade.
