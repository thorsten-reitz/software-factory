# Return to a pull request after a change

Open **My Work → Pull request → Review → Since your last review**. Check the current base and head against the pair beside each perspective. The comparison starts at **your last assessment in that perspective**. Reading a report, asking a question or changing a [filter](pr-review-perspectives.md) leaves that starting point alone. A colleague who assessed another revision sees a different comparison.

## Decide what needs another look

Use **Previous evidence** and **Current evidence** to inspect the finding and its sources. Check the original revision each control tested. Follow a [guided example](guided-acceptance.md) or [measurement](review-measurements.md) when available.

| Finding | What to check |
| --- | --- |
| Added | Inspect the new claim and decide which perspectives it affects. |
| Changed | Compare the accounts, criteria, evidence and examples. A shared dependency can affect several perspectives. |
| Resolved | Look for a fresh explicit clearance on the same finding or matching verified acceptance. Other reviewers' open concerns still need their own follow-up. |
| Unchanged | Check outstanding questions and the current policy. A required decision may still need renewal. |
| Unverified | Treat the comparison as incomplete. If an earlier finding disappears from the available reports, its absence cannot prove a fix. |

On a first review, start with the current findings. If the previous assessment was withdrawn or its evidence is unavailable, inspect the current scope afresh. Check the base even when the head looks familiar. A rebase or force push can change what needs review.

Choose **Assess this finding** to record a new [specialist assessment](specialist-review.md). An investigation answer leaves the decision open. Prior judgements remain history. Only an eligible human can confirm a current requirement. Required specialist reviews remain monitored separately from [engineering gates](engineering-evidence.md), GitHub approval, merge and release.

## Verify with two OFF reviewers

Run the [tests](../admin/workspace-changes-api-tests.ts) and [demo](../scripts/workspace-changes-demo.ts) in an isolated checkout with Node 24. The [browser checks](../runner/workspace-changes-browser.test.ts) use Linux and Chrome or Chromium. All PRs, reports and people in the [fixture](../admin/workspace-changes-fixture.ts) are synthetic.

```sh
node --test admin/main.test.ts runner/review-*.test.ts runner/workspace-changes-browser.test.ts
node scripts/workspace-changes-demo.ts 0 en light current
```

1. Open the printed Owner and Contributor URLs and select PR 44 in each. Owner assessed revision A and raised a concern about a warning. Contributor assessed B after the wording fix. At C the wording has changed for Owner and is unchanged for Contributor.
2. Both should see the new log field `importerId` and the update to `road-parser` 1.1.0. Check the shared dependency under UI and security. Follow the open investigation. Reload and confirm that the comparison still starts from the same revisions.
3. Stop with Ctrl+C and restart with `0 de navy policy`. Open **Seit deiner letzten Prüfung** as Owner. The commits are unchanged and security now requires review. Repeat with `first`, `unavailable`, `rebase` and `force` for a first visit, withheld history, a changed base and a replacement head.

Record the environment, commands and outcomes in the PR for [#219](https://github.com/thorsten-reitz/software-factory/issues/219) and [#130](https://github.com/thorsten-reitz/software-factory/issues/130#shared-acceptance-criteria-for-every-slice).

- **AC-1–3, D1–2** Use keyboard and pointer in both languages and themes at 200% text zoom with reduced motion. Check visible focus, text status, loading, missing history, interrupted reads, retry and return to the selected review.
- **AC-4–5, D3–4** Exercise direct links across projects, withheld originals and revoked access. In the HTTP tests a push interrupts a specialist decision. Verify that the old form fails, the fresh decision replays once with the same ID, private source data stays hidden and the checks and gates remain unchanged.
- **D5–6** Verify the existing review and GitHub link on PR 45 without reports. Live publication, repository writes and branch protection tests are inapplicable because the comparison only reads existing records.

## Host integration, recovery and rollback

Upgrade the runner and workspace together. Keep the [specialist registration](specialist-review.md#host-integration-and-upgrade), [revision-specific reports](review-findings.md) and [protected history](action-history.md). New [assessment records](../runner/review-assessment-journal.ts) include digests of what was visible in that perspective. The private report index also keeps opaque finding IDs so a missing grant cannot silently move the baseline back. Both use existing checkpoints. Earlier records remain readable without migration. When the earlier inventory cannot be verified, request a fresh review.

When scenarios or measurements change, the optional host callback `retained(login, target, finding, attachments)` must independently confirm current access to those exact previous captures and their source obligations. Without confirmation the comparison withholds that history. It never sends capture digests to the browser. A fresh assessment can establish a new baseline.

The [handler](../admin/workspace-perspective-api.ts) accepts only `GET /workspace/changes?revision=<revision>&ref=<ref>`. The host resolves the caller and PR and rechecks access to the current and retained evidence. It withholds historical attachment text when the original source is no longer current. The [comparison](../runner/review-changes.ts) returns per-perspective reasons, finding references and open questions in `selection.review.changes.topics`. The [operator console](decisions/admin-page-only-writes-requests.md) retains its request-only boundary.

After an interruption, reopen the PR. If another push arrived, check the new base, head and findings before submitting a fresh decision. After an uncertain save, check [specialist history](specialist-review.md#recovery-and-rollback) first. If evidence is inaccessible, check current and retained grants with the operator. Preserve the journals, originals and matching witness during recovery. Roll back both services together and verify ordinary Review and My Work still open. An older writer may omit comparison metadata, so treat that interval as unverified after re-upgrading.
