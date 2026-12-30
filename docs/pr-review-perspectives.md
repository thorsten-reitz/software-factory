# Choose review perspectives in My Work

Open **My Work → Pull request → Review**. Check the selected project, repository, PR number, base and head before comparing the intended outcome with the reported change. A shared PR has one work item. Assignment tells you who was asked to review it. The perspectives describe which findings may matter to you.

## Focus the review

Returning after a push? Open [Since your last review](review-changes.md) to compare the current revision with your last assessment in each perspective and revisit open concerns.

All four perspectives start selected. Choose any combination of **UI & UX**, **Security & Data Protection**, **Architecture, Engineering, Operations** and **Product, Delivery, Domain correctness**. Keep at least one selected.

- Changing a selection immediately saves an override for this PR. **Reset this PR** restores the inherited selection.
- **Set as my default** applies the selection to your other PRs without overrides. **Clear default** restores all four for PRs without overrides.
- **Available** means optional. **Recommended** points to a current finding. Open the suggestion or dismiss it for this PR. **Required** stays visible even outside your selection. Inspect the reason and policy revision before acting.

These preferences affect only your account. They grant no access, assign no work and record no review decision. Opening Review starts no job. Formal review and merge remain in GitHub.

A finding shared by two selected perspectives appears once. Start with the requested judgement, then inspect the change, relevance, source accounts, examples, evidence and uncertainty. A builder's pass can coexist with a failed independent check and successful CI. Check the commit each original actually tested. Missing evidence gives no result, restricted evidence is withheld and stale evidence describes an earlier revision. PRs without a structured report retain their permitted details and GitHub link.

When **Walk through scenario** is available, [compare the captured results and record an observation](guided-acceptance.md). The same example supports both domain and UI review.

For security and engineering findings, [compare dependency advisories, data handling and resource use](review-measurements.md). Check the measurement conditions before treating a difference as an improvement.

Use [Specialist review](specialist-review.md) to ask for advice, investigate an open question or record a human assessment. Required assessments are monitored separately from the checks that enforce a transition.

## Links and access

Use the existing scoped work link `/workspace?item=<ref>#review`. The fragments `#review/checks` and `#review/<finding-id>` reopen checks or a finding. Returning to the review preserves your selection. Each entry, drill-down and return resolves the current account, work item and source permissions again. A copied link carries neither access nor the sender's preferences.

The [workspace handler](../admin/workspace-perspective-api.ts) reads `GET /workspace/perspectives?revision=<revision>&ref=<ref>`. A preference change posts JSON `{ "version": "...", "change": { "field": "override", "value": ["ui-ux"] } }` to the same URL with the matching Origin and `X-CSRF-Token`. The fields are `defaults`, `override` and `dismissed`. A null value resets that field. The [request-only operator console](decisions/admin-page-only-writes-requests.md) is unchanged.

## Verification

Run the [#215](https://github.com/thorsten-reitz/software-factory/issues/215) checks with Node 24. Use Linux with Chrome or Chromium for the browser suite. The [demo](../scripts/workspace-perspective-demo.ts) uses the same [synthetic PRs](../admin/workspace-perspective-fixture.ts) as the service tests.

```sh
node --test admin/main.test.ts runner/workspace-perspectives-browser.test.ts
node scripts/workspace-perspective-demo.ts 0 en light
```

1. **AC-1 and AC-2** Open both printed loopback URLs. On PR 44 set the owner's default to Product for the consultant and the auditor's to UI & UX for the frontend expert. Add UI & UX to the owner's selection for this PR only. Reload and check that the other account is unchanged.
2. **AC-3 and AC-4** Check that the finding appears once and the required security review stays visible. Open the counterexample. The second segment was lost on re-import despite passing CI. Return to the review, reset the override and dismiss the suggestion. Verify that the requirement remains.
3. **AC-5** Open PR 45 without reports. Check its inherited selection and GitHub link. The [direct request tests](../admin/workspace-perspective-api-tests.ts) also check that a person without access to every linked project gets no protected content from the PR link.

For [#130](https://github.com/thorsten-reitz/software-factory/issues/130#shared-acceptance-criteria-for-every-slice) use the same fixture and commands.

- **D1–D2** Stop the demo with Ctrl+C and repeat with `0 de navy`. Exercise keyboard and pointer, visible focus, readable status without colour, reduced motion and 200% text zoom. Check loading and selection after refresh. The [preference tests](../admin/workspace-perspective-preferences-tests.ts) simulate a lost reply and stale edits. The page has no draft to recover.
- **D3–D4** The [reader tests](../admin/workspace-perspective-review-tests.ts) exercise revoked grants, failed checks, earlier revisions and retained history. They verify that private references stay hidden and the action history stays unchanged. There is no protected decision or job to execute.
- **D5–D6** Run the workspace regressions above and check the linked interfaces and rollback steps below. No live credentials, GitHub writes or deployments are needed.

## Upgrade, recovery and rollback

Upgrade the workspace service and page together. No preference migration is required. Structured details require the [optional reporting registrations](review-reports.md), the [review reader](review-findings.md) and the matching authorised PR evidence source. The demo supplies them locally. Deploying this view alone does not activate reporting.

If a save is interrupted, reload to confirm the current selection. Repeating the same change is safe. A conflicting edit returns HTTP 412. Reopen the latest settings before reapplying your choice. If evidence becomes unavailable, check the source grants and current revision before retrying.

To roll back, restore the previous workspace service and page. Preserve the private `workspace-perspectives` directory under the data directory and the existing report and evidence stores. Verify normal My Work links and GitHub access after rollback.
