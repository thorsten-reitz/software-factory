# Check a change with a guided scenario

Open **My Work → Pull request → Review → Walk through scenario**. A finding that affects both UI & UX and Product, Delivery, Domain correctness has one walkthrough. The [review](pr-review-perspectives.md) keeps your selection when you return. Its usual checks, evidence and GitHub link also work without a scenario.

## What to check

Confirm the project, PR, base, candidate head, criterion and input version. **Reproduce this check** lists prerequisites, steps and limits. Compare the previous result, independently specified expectation and proposed result for each record. A change can fix a problem. A mismatch means the proposed result differs from the expectation.

The [synthetic OFF fixture](../admin/workspace-scenario-fixture.ts) has three separate imports with a gap tolerance of 0.1 metres.

| Record | Previous | Expected | Proposed | Interpretation |
| --- | --- | --- | --- | --- |
| Connected road | Valid | Valid | Valid | Both sections meet at the same node. |
| Disconnected segment | Valid | Gap warning | Gap warning | The change catches a one-metre gap. |
| Bridge without a junction | Valid | Valid | Gap warning | The crossing is on different levels. The warning could lead someone to connect roads that should stay separate. |

**Open preview** checks access again and opens the existing candidate in a separate tab. Use only the bundled synthetic sample. Compare the displayed build with the review head. Check focus order, announced feedback, loading, errors and recovery. If the preview has expired, is for another revision or is unavailable, use the captured results and reproduction steps. Record **Unable to test** if the evidence cannot answer the question.

Under **My observation**, select the record and choose **As expected**, **Mismatch** or **Unable to test**. Describe what you observed without personal data, credentials or links. The note is private to the signed-in reviewer. Other reviewers make their own observations. A saved observation grants no approval and satisfies no specialist review, merge or deployment gate.

## Reproduce and verify

Use Node 24. The [demo](../scripts/workspace-scenario-demo.ts) prints two loopback URLs. Its preview is an isolated interactive replay of the fixture. It runs no PR code, calls no model and publishes nothing.

```sh
node scripts/workspace-scenario-demo.ts 0 en light
```

1. Open the owner URL as the consultant. On PR 44 follow the shared finding to the comparison. Record a mismatch for the bridge, reload and check the note. Return to Review and check that focus returns to the originating finding.
2. Open the contributor URL as the frontend reviewer. Check that the other person's note is absent. Open the preview, select the previous build and run **Check connections**. Select the candidate and simulate an error. Focus should move to **Retry**. Press Enter and check that the same build is selected, the warning count is announced and focus returns to the check button.
3. Stop with Ctrl+C and repeat with `0 de navy`, keyboard navigation and 200% text size. Append `expired` or `stale` to the command to check fallback states. A fresh demo uses disposable data.

Run the [#216](https://github.com/thorsten-reitz/software-factory/issues/216) checks with the repository's Linux Chrome test environment for the browser suite.

```sh
node --test admin/main.test.ts runner/review-scenario.test.ts runner/workspace-scenario-browser.test.ts
```

- **AC-1–3, D1** The [browser journeys](../runner/workspace-scenario-browser.test.ts) exercise the two roles, languages and themes, pointer and keyboard, 200% text, focus and recovery under reduced motion. The [reader tests](../runner/review-scenario.test.ts) verify independent expectations, exact record IDs, revisions and the original acceptance result.
- **AC-4, D2–4** The [observation tests](../admin/workspace-observations-tests.ts) and [workspace script tests](../admin/workspace-work-tests.ts) cover retries, conflicting edits and interrupted saves. [Direct handler tests](../admin/workspace-scenario-api-tests.ts) cover access withdrawal, cross-project denial, read-only membership and unchanged action history. No protected action is submitted, so there is no new approval or enforcement record to verify.
- **AC-5, D5–6** The same handler tests check expired and replaced previews, withheld URLs and a changed head. The [request-only operator boundary](decisions/admin-page-only-writes-requests.md) and [credential-free preview service](decisions/previews-run-without-credentials.md) are unchanged.

## Host integration and rollout

Upgrade the workspace service and assets together. Existing [review registrations](review-reports.md) continue to work unchanged. Enable the optional readers per repository and PR only when the trusted host can supply the following facts.

1. Register `QueueSources.scenarios` with the [scenario reader](../runner/review-scenario.ts). Map the exact PR subject and finding key to one criterion, example, original acceptance control and four versioned source references. Supply the synthetic input, independent original expectation, base capture and head capture through the authorised source registry. Pin each capture to the sample fingerprint and commit. The expectation must come from a separate authority. A report alone cannot register a scenario.
2. Confirm the full provenance chain for workspace review, including current source permissions and inherited restrictions. The reader accepts synthetic inputs only. It compares the proposed mismatch with the independently verified acceptance original. A missing grant, inconsistent evidence, different head or altered sample withholds the scenario.
3. Optionally register `QueueSources.scenarioPreview` with the [preview reader](../runner/review-preview.ts). Resolve the current actor, subject, scenario, running preview, permitted use and expiry from trusted inventory on each read. For installed use, configure a separate HTTPS preview domain and a valid factory slot. Only the demo uses loopback HTTP. Opening the guide neither starts a preview nor runs a test. The explicit launch returns only the existing preview address after rechecking the lease. The preview service remains responsible for access at its own origin.

A shared link uses `/workspace?item=<ref>#review/scenario/<finding-id>`. The [workspace handler](../admin/workspace-perspective-api.ts) reopens that PR for each `GET /workspace/scenario?revision=…&ref=…&finding=…` and POST to the same endpoint. POST requires the same origin, an actor-bound CSRF header, the current binding and exactly one preview ticket or versioned observation. Only contributors and owners with write access across the linked projects may record observations.

## Recovery and rollback

On a lost response, **Try again** reads the current record first. Check the returned note and time. An identical retry preserves the original receipt. For conflicting edits compare the saved observation with the draft before saving again. Drafts stay in tab memory during session refreshes. A full reload or closing the tab prompts before discarding edits. Sign-out or loss of access clears the view.

No migration is needed. The [private observation store](../admin/workspace-observations.ts) retains versions under `workspace-observations` in the data directory, scoped to the actor, project lifetime, policy, PR subject, input versions and evidence. Back it up with the private data directory. Restore a damaged record from a known-good backup before retrying. To withdraw the feature remove the optional registrations or restore the previous service and assets. Preserve the private store and verify that ordinary Review and Workbench links still open.
