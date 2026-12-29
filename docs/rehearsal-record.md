# Resume a release rehearsal

For a registered guided check, follow [Run a guided release rehearsal](guided-rehearsal.md). It adds scoped approvals, independent review and an effort report to this record.

For operator-managed disposable installations, see [Prepare and retire a release rehearsal](staging-controller.md). The independent worker is optional and requires a reviewed profile.

The controller holds one private record per candidate and target. Keep it outside the installation being upgraded or rolled back. Everyone opens the same record, even when the candidate is unavailable.

## Review a release

1. Under **Projects → Delivery**, open a release, choose **Release rehearsal** and select the registered candidate and target. You can also start at **My Work** or **Factory Admin → Release rehearsals**. The current task, owner, reason, progress and unattended checks appear first. Compare the inventory before requesting any operation elsewhere.
2. Expand a check to see its original references. Review the four answers, citations and proposed edits in place. For a live OFF review, compare expected and actual behaviour and open the linked PR in a separate tab. Return here and choose **Refresh evidence**. Decisions come from their authorised sources.
3. **Save our place here** leaves a shared checkpoint on that check. The next person can use My Work or the bookmarked URL. The fragment identifies a run but grants no access. A changed proof cancels the saved position for that check. If a reply is lost, refresh to see what the controller saved before making another change. A reload never resubmits a request.
4. Under **Effort**, time your setup, coordination and substantive review separately. Timers run until stopped or the recorded end of the run. After stopping, correct your seconds and enter interruptions, app switches and repeated entries. The controller aggregates participant effort separately from elapsed time and machine waits, which can overlap. It does not observe activity in other apps.
5. An independent assigned reviewer can mark the **Redacted summary** reviewed for this evidence revision. It contains only format, recording flag, milestone states and check IDs with states. It stays private. No action publishes it or authorises a release. Keep the evidence index, original references and private review content inside the controller.

## Try it with no staging server

Use Node 24 in an isolated checkout. Run one command and open its printed loopback URL.

```sh
node scripts/workspace-rehearsal-demo.ts 0 author uncertain
```

The simulated reviewer has the pending domain comparison. Expand the assistant check and save your place. The first successful reply is deliberately lost. Refresh, then open the same URL in a fresh browser. The saved position, citations and two edits should agree. The rehearsal stays a recording. The demo has a fixed synthetic identity, creates no credentials and stops with Ctrl+C. A new invocation starts a separate disposable run.

Use `owner` for the operator, `author` for the independent reviewer, `contributor` for the consultant, `auditor` for read-only access or `partial` for a missing peer grant. Choose one scenario per invocation.

| Scenario | What to inspect |
| --- | --- |
| `normal` | Review four assistant turns, the independent Legacy check, browser handover, recovery and OFF evidence. Domain review is pending. |
| `missing` | A pinned assistant receipt disappeared. The controller cannot confirm it or the overlapping Legacy check. |
| `changed` | The PR head moved. Fresh engineering evidence and domain review are required. |
| `revoked` | The reader grant was removed. Even an operator cannot find the run. |
| `uncertain` | The controller saved the first change before the connection failed. Reopen by reading. |

## Connect recorded inputs

See [the evidence contract](rehearsal-evidence.md) for the exact receipt sources and their trust boundaries.

The feature is off by default. Use a **separate controller installation** with its own workspace, data directory, action history and independent witness. Set its top-level `rehearsalController` to a stable identifier such as `release-control`. Enable the workspace, map the repositories and create the release delivery on that controller. The identifier names the journal and must differ from the candidate target. This setting does not provision or connect hosts.

A trusted host integration supplies the recording. The browser can neither register a target nor post observations. The optional staging service accepts bounded requests from the assigned operator. Keep the existing private [A](workbench-release-record.md) and [OFF](off-journey-record.md) records for checks without a collector.

- Start from [the typed source and receipts](../runner/rehearsal-evidence.ts) and [the controller example](../admin/workspace-rehearsal-fixture.ts). The host chooses a random UUID v4, reviewed release manifest, candidate and prior commits, target, active project generation, release delivery revision, actor assignments, policy, required CI checks and approved scope. Bind a separate OFF project and outcome delivery through `source.off` where needed. Use the original start time. Never label a recording as live.
- Read [the original sources](../runner/rehearsal-evidence-sources.ts). Use `workbenchEvidence` on sealed #233 records or `recordedAssistant` with the offline journal. Supply independently pinned review digests. Use `recoveryEvidence` on #251 backup and held restore results. For #252, use [recordOffJourney](../runner/off-journey.ts) in its existing authorised workflow. Read its exact private engineering attachment through `engineeringEvidence`. That observation alone cannot complete the milestone.
- Only after verifying provenance, call `rehearsalReceipt` in dependency order for new observations. Keep original pins independent of the receipts. When a receipt disappears remove only the observation. Never re-sign old facts against a changed grant, candidate, policy, PR or actor. Populate new results from original sources. Pending, unknown, denied, failed and stale checks require distinct follow-up.
- Call [recordRehearsal](../runner/rehearsal-record.ts) with a complete snapshot, current intersection of the original source readers, all affected repositories, grant revision and expiry, measured machine waits, any unattended checks and the last returned version (initially zero). An identical retry can reconcile a lost write. Advance the snapshot on changes, including withdrawal of readers. Use short reader grants and renew them from the authoritative services. Expiry hides the run. Never include credentials, raw prompts, logs or hidden tests.
- The workspace rechecks the account, workspace revision, project lifetime, delivery revision, source audience and all linked repository grants on reads and updates. Republish an authorised snapshot after remapping the workspace. A changed candidate or release delivery requires a new run. Operator status alone grants no project access. The [request-only API](decisions/admin-page-only-writes-requests.md) accepts checkpoints, personal effort and summary review only.

## Verify, upgrade and recover

```sh
node --test runner/workbench-release-pilot.test.ts runner/rehearsal-*.test.ts
```

The browser tests use Linux Chrome or Chromium, keyboard and pointer, 200% text, English and German, light and navy. Source tests use isolated originals and recording doubles. Live credentials, provisioning, provider sends and deployment tests are outside this read-only evidence flow.

Upgrade the controller independently. Existing installations need no data migration. Back up the private controller data, [action history and independent witness](action-history.md) as a matched set. The protected session journal allows 256 versions per directory, run or notes stream, up to 2 MiB per checkpoint. Append on meaningful changes, never on polling. Plan a new run before reaching capacity. On integrity failure stop writers, reconcile the latest independent witness and restore matched state. Never reset a witness or remove individual slots. Restarting the controller and reopening the bookmark rechecks access and receipts. To roll back, stop the recording integration, unset `rehearsalController` and restore the previous controller build. Preserve its journals. Candidate rollback remains a separately authorised operation.
