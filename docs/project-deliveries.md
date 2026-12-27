# Plan a project delivery

Open **Projects** and choose **Plan a delivery** on a project card. A project can start empty, including one without an offering or repository. Search by delivery name or filter by offering. A project linked to two offerings appears once under **All projects**.

1. Choose **Release** and give the intended version or identifier, or choose **Outcome** and describe an observable result. For example, a reviewer can publish and check a road network. A release can be planned before an artefact exists.
2. Name a contributor or owner from that project. Record each completion criterion separately and mark any that require a human decision. Choose **Save plan**.
3. Open the delivery name to see the current plan and earlier revisions. Copy the address to share it. Recipients must have their own current grant. Press Escape to return to the list.

Project contributors and project owners can edit. Auditors can read the plan and its history. An operator needs a separate project grant. Naming a delivery owner conveys responsibility only. If that person loses eligibility, choose a current member on the next edit.

The type and project are fixed. A target or criterion change starts a new assessment. **Reopen** does the same for a completed plan. Renaming alone preserves the assessment. Earlier revisions keep their actor, time, target, criteria and state. The human decision flag describes a requirement. No planning operation can record acceptance, publish a release, start work, change a policy or grant access.

## Conflicts and recovery

- If another editor saved first, compare **Latest plan** with **Your draft**. Either use the latest version or review your edits against it, check the whole criteria list, then save again. The service checks the new base revision.
- After a lost response choose **Try again** in the dialog. The host checks the original request ID before attempting any write. An already committed change returns the latest plan, even if someone has since edited it. A changed request with the same ID is rejected.
- The open tab keeps the draft during session checks and temporary interruptions. It discards private content when the account or access scope changes. Draft text and request tokens are never saved in browser storage. After a full reload, check the list and revision history before starting a new plan.
- An unavailable list offers a retry. It proves nothing about the number of deliveries. Repository counts and plans load independently.

## Interface and boundaries

[PROJ-29 / #193](https://github.com/thorsten-reitz/software-factory/issues/193) uses the [activated workspace map](workspace-map.md), current principal and revision checks, and authenticated same-origin workspace requests. The existing Security panel and protected runner actions retain their own checks. Planning writes host-local project metadata only. The [request-only operator boundary](decisions/admin-page-only-writes-requests.md) remains in force.

| Interface | Contract |
| --- | --- |
| `/workspace?view=projects&project=<project>&delivery=<uuid>` | Stable project and delivery reference. The offering and display names are independent of identity. |
| `GET /workspace/deliveries?revision=<map>` | One scoped list per project, with allowed actions, summary rows and last assessment time when known. Only editors receive eligible logins and a project-specific request token. Search runs over the permitted page. |
| Same GET with `&project=<project>&id=<uuid>` | Fresh plan and earlier revisions for that one delivery. Inaccessible and unknown targets both return 404. |
| `POST /workspace/deliveries?revision=<map>&project=<project>` | Same-origin JSON and `X-CSRF-Token` bound to actor, project and map revision. Send a new UUID `requestId`, numeric `base` (0 for creation, otherwise the current plan revision), `id` for updates only, `name`, `kind`, `target`, `owner`, `criteria` and boolean `reopen`. A criterion has a stable UUID `id`, `text` and boolean `human`. |
| Save results | 200 returns the current plan and replay flag. 412 includes the current version for comparison. 422 rejects a conflicting replay. 400 rejects malformed plans. 403 or 409 requires an identity or access refresh. 503 leaves the result unconfirmed. |

The list reads one summary index per visible project. No plan lookup queries GitHub, sessions or evidence. Open **Contributing work** to [find, link and unlink issues and pull requests](delivery-contributions.md). Existing work remains unassigned until explicitly linked. The [recording demo](delivery-handover.md) also follows a specification revision to its confirmed issue. Open **[Session history](delivery-session-history.md)** to inspect retained sessions and attempts for the linked issues. Evidence assessment (#197) is a separate step. No human acceptance or protected execution is implemented here, so live action decisions, release gates and their policy evidence are outside this check.

## Verify with isolated OFF data

Run with Node 24 from the checkout. The demo binds to loopback on a random port and prints the URL. Stop it with Ctrl+C. Each run uses a fresh disposable map and no external providers.

```sh
node --test admin/main.test.ts
node --test --test-name-pattern="#193" runner/workspace-security-browser.test.ts
node scripts/workspace-delivery-demo.ts 0 contributor lost-response
```

The browser suite runs on Linux with installed Chrome or Chromium. It exercises English and German, light and navy, keyboard and pointer input at 200% text size, including recovery. For a manual check, create a release through Validation, retry the deliberately dropped first response, then open the same plan through Publishing and reload its link. Check for a single revision. Create an outcome in the independent project. Open **Road review pilot**, rename it, reopen it and inspect its earlier completed state. Completion is seeded only in the synthetic fixture.

Run the demo again with `0 owner normal` and edit the same link in two tabs. Save the first, then check the second shows a comparison. Try `0 auditor unavailable` for a failed list followed by read-only recovery, `0 operator normal` for denied access, and `0 contributor revoke` for removal of a grant while opening a detail. The service tests also change the primary offering, retire and reuse a project ID, verify direct requests and count provider calls as lists grow.

## Upgrade, recovery and rollback

Deploy the admin code normally. An enabled workspace requires no map migration or backfill. Verify an existing project shows an empty list before creating the first plan. Keep `dataDir/workspace-deliveries` and the complete `dataDir/workspace-map` history together in protected host backups. Session archives alone do not cover plans.

A project directory is keyed by the project ID and the activation that began its uninterrupted existence in this organisation. Removing and later reintroducing the ID, even by map rollback, starts an empty namespace. Old records remain isolated. Restore the matching host history if records are missing. Never move a directory to reassign an old project's plans.

The host serialises writes with map activation using `dataDir/.workspace-activating`. Each private revision doubles as a request receipt. An atomic switch of `index.json` publishes the new head. After an interruption check the active map and indexed history first. If the lock persists, stop the admin service, verify no activation or save is running, preserve the directory for diagnosis and move the stale lock aside before restarting. Never promote a staged or unreferenced file manually. A damaged index or history requires restoring a consistent backup with writers stopped.

To roll back the software, restore the previous admin version and reload open tabs. It ignores the separate delivery directory. Keep the directory and map history for re-upgrade. Confirm that membership, repository counts and the operator console still work.
