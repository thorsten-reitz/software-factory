# Review session history for a delivery

Open **Projects → a delivery → Session history**. Expand a session to see each attempt in order. **Resume** continues an interrupted session. **Retry** starts a separate session. **View original** appears only when the earlier session is also available to you. **Open issue** follows the verified contribution, including a closed issue. Use Back to return to the same delivery and session. **Refresh** checks the current links, permissions and retained records again.

A delivery includes earlier and later runs of explicitly [linked issues](delivery-contributions.md). A [confirmed specification handover](delivery-handover.md) also qualifies when the host has a trusted provider. Unlinking one path leaves the other intact. Unassigned issues, pull requests and unconfirmed handovers cannot contribute sessions. A delivery can share an issue with another delivery.

## What the counts mean

- Each session counts once per delivery. An attempt counts once within its session. Multiple offerings and repeated direct or indirect paths add no copies. Combined totals count the union across the selected deliveries.
- The view requires current access to every project sharing a repository. A protected run also requires its original project grants through delegation, Resume and Restore. A fresh Retry is checked independently. An inaccessible parent contributes no identifier, link or extra count.
- **Totals unconfirmed** means a permitted lookup or relevant record could not be verified. You can inspect the confirmed rows. Missing storage, expired or quarantined sessions, concurrent writes and malformed metadata can cause this state. Damage with no trustworthy issue identity makes all potentially affected totals uncertain. Zero means no retained, permitted sessions were found for the verified scope.

The runner records a repository name and issue number. It has no original GitHub node IDs. The host checks the pinned repository and typed issue IDs against GitHub, matches the full repository name and number, and uses the repository creation date, issue creation date and latest issue transfer to bound the history. Sessions predating that binding are withheld. Missing dates or conflicting known identities also withhold history. This cannot reconstruct an unrecorded past rename or prove historical ownership beyond the available records. Keep the original attribution history when recovering a host.

## Read interface for other workspace views

Use `GET /workspace/delivery-sessions?revision=<map>&project=<project>&delivery=<id>`. Repeat `delivery` for up to 50 distinct plans within the same project. Add `session=<opaque id>` to select one session. The response is private and uncached.

| Field | Meaning |
| --- | --- |
| `items` | Verified issues with `repo`, `number`, safe `title`, work-item `ref`, contributing `deliveries`, counts and `sessions`. Follow the reference through `/workspace?item=<ref>#contributions`. |
| `sessions` | Opaque `id`, phase, status, creation time, attempt count and optional `retryOf` within the same visible issue. IDs are scoped to account, map revision, project lifetime and source. |
| `sessionCount`, `attemptCount` | Distinct counts for the whole selection, each delivery in `deliveries` and each issue. Unconfirmed counts are `null`. The combined view and each delivery also expose `incomplete`. |
| `selection` | Only on a successful detail request. Includes `id` and ordered `attempts` with one-based `sequence`, outcome, start and optional end time. |

Opening a plan alone performs no session scan. The service batches exact source checks by repository, rechecks grants and paths after the lookups, then makes at most one pass over session manifests. It consults indexed execution records for protected scope. Only detail reads open the selected session's attempt manifests. No tasks, prompts, transcripts, native state, acceptance material, protected receipts or operator controls are returned. Browser history keeps an opaque selection in the fragment. The page discards rows and counts on scope changes.

## Reproduce with synthetic OFF data

```sh
node scripts/workspace-delivery-demo.ts 0 contributor sessions
```

Open the printed loopback URL and choose **Road service release → Session history**. Expect **two issues, three sessions and four attempts**. R#7 has a build interrupted and resumed, with both a direct link and a confirmed handover. S#7 has a failed check and a successful Retry. R#4 stays unassigned. Open S#7 from its Retry and go Back. Repeat with `auditor` or `mixed`.

| Replace `sessions` with | Expected result |
| --- | --- |
| `partial-sessions` | Damaged Retry metadata leaves totals unconfirmed. The two R#7 attempts remain readable. |
| `unavailable-sessions` | The first read fails. **Try again** recovers the same history. |
| `revoke-sessions` | Select S#7 to lose its shared grant during the response. Reopen the plan. Only R#7 remains, with one session and two attempts. |

```sh
node --test admin/main.test.ts runner/session-metadata.test.ts runner/session-scope.test.ts
node --test --test-name-pattern="#196" runner/workspace-security-browser.test.ts
```

The service tests cover changed grants, later runs, unlinking, identity conflicts, partial reads and private sentinel values. File instrumentation checks the metadata pass and the selected attempt reads. The Linux Chrome tests use English and German, light and navy, keyboard and pointer at 200% text size. The [request-only operator boundary](decisions/admin-page-only-writes-requests.md) is unchanged. Protected action evidence checks in #130 D4 do not apply to this read. No action, approval, export or acceptance is requested or recorded.

## Upgrade, recovery and rollback

Deploy the admin and its matching runner modules together. Reload open tabs. No migration, new credential, session backfill or writer change is required. Verify one existing direct link and a known retained session. The recording demo exercises indirect links without a live producer.

Refresh after a temporary failure. A stale map or account requires a fresh workspace check. An unknown or inaccessible selection returns 404. A damaged or changing attempt can return 503. If a problem persists, use the existing operator procedures to check source access, storage, retention and execution indexes. Restore consistent protected backups of the [delivery and map data](delivery-contributions.md#rollout-and-recovery), any specification links, session store, agent limits and execution records with writers stopped. Do not rerun work to repair history.

To roll back, restore the prior admin and runner code together and reload open tabs. Verify that plans and contribution links still open. Existing records, retention settings and human decisions remain unchanged.
