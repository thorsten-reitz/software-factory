# Ask a specialist to review a finding

Open **My Work → Pull request → Review → Specialist review** on a finding. Check the project, PR, base and head, then choose a [perspective](pr-review-perspectives.md). Your selection filters findings. A recommendation flags relevance. A request names someone to respond. Only policy can require a review.

## Who acts next?

| Action | What happens next |
| --- | --- |
| **Request advice** | Pick an eligible reviewer and ask a specific question. Their next assessment answers it. |
| **Request investigation** | The named reviewer uses **Answer question** on the same finding. Their answer leaves the assessment unchanged. |
| **Record assessment** | Choose **No concern**, **Concern**, **Changes needed** or **Unable to assess** and explain why. Only your own earlier judgement is superseded. |
| **Withdraw assessment** | Give a reason. History retains the judgement and its withdrawal. |

Inspect **Finding sources**, checks, [guided examples](guided-acceptance.md) and [measurements](review-measurements.md) where available. Keep entries to one line of up to 500 characters. Omit credentials, personal data and links. My Work marks the existing PR for eligible reviewers. Discussion stays in the authorised review.

**Required assessments are monitored only.** Check the rule, policy revision, qualification, independence and affected transition. A required perspective applies to findings in that perspective. An eligible **No concern** confirms the requirement unless a current reviewer has raised a concern or requested changes. That reviewer must revisit their judgement. Silence, **Unable to assess** and agent reports cannot confirm it. Optional feedback never blocks delivery. GitHub review, independent acceptance, merge and production approval remain separate.

## Verify with the OFF examples

Use Node 24 and Linux Chrome for the [browser checks](../runner/workspace-specialist-browser.test.ts). The [demo](../scripts/workspace-specialist-demo.ts) prints separate Owner and Author loopback URLs. Both accounts use the same [synthetic PR](../admin/workspace-specialist-fixture.ts). No live credentials are needed.

```sh
node --test admin/main.test.ts runner/review-*.test.ts runner/workspace-specialist-browser.test.ts
node scripts/workspace-specialist-demo.ts 0 en light optional
```

1. As Author on PR 44, choose **Product, Delivery, Domain correctness**. Ask `owner` whether the corrected guide lists the steps in order. Open My Work as Owner. Check for one PR, record an assessment and verify the request is answered. It remains optional.
2. Stop with Ctrl+C. Restart with `0 de navy required`. As Author, open **Fachprüfung** under **Sicherheit & Datenschutz**. Check that self-assessment is unavailable. Ask `owner` who can read the warnings. As Owner, answer the question. The assessment should still be outstanding. Record **Keine Bedenken**, then withdraw it. Check that the requirement reopens and the original checks remain unchanged.

For [#218](https://github.com/thorsten-reitz/software-factory/issues/218) and [#130](https://github.com/thorsten-reitz/software-factory/issues/130#shared-acceptance-criteria-for-every-slice), record the commands, environment and results with the PR.

- **AC-1–3, D1–D2** Repeat with keyboard and pointer at 200% text size and reduced motion. Check focus on return, status without colour, empty history, loading, draft recovery after an interrupted save and the next reviewer.
- **AC-4–6, D3–D4** Use the [direct requests](../admin/workspace-specialist-api-tests.ts) and [runner tests](../runner/review-assessments.test.ts) to check crossed links, revoked access, stale revisions, missing originals, disagreement, denied submissions and replay. Inspect the private history and check that no question text reaches shared receipts.
- **D5–D6** Verify that removing the registration leaves ordinary PR and GitHub links available. No external publication, agent execution or live transition test applies. This workflow performs none of those actions.

## Host integration and upgrade

Upgrade the runner and workspace together. No data conversion is needed. Verify [#183 history and its independent witness](action-history.md) before enabling writes. The demo supplies a local directory. A live registration needs a trusted qualification source.

1. Supply `QueueSources.specialists(repo, pr)` using [specialistHost](../runner/review-assessments.ts), the current [PR evidence](original-checks.md), [review reader](review-findings.md) and any registered scenarios and measurements. Its directory supplies the exact policy binding, qualified human logins, authors, independence rule and merge or release transition. A required perspective must match an effective measure and revision. A team, preference or request cannot grant access.
2. Use a stable access version per reviewer grant. Change it on replacement or revocation. A change invalidates earlier judgements. A recipient must have matching access to the original controls, reports and linked evidence. A different set of sources cannot expose a prior discussion.
3. The [workspace handler](../admin/workspace-perspective-api.ts) reads `GET /workspace/specialists?revision=…&ref=…&finding=…`. POST to the same URL with the matching Origin and `X-CSRF-Token`. A [command](../runner/review-assessment-journal.ts) accepts exactly `version`, `perspective`, `kind`, `text` and one field below. The host rechecks eligibility and supplies the actor, time, policy, scope and evidence.

| Kind | Additional field |
| --- | --- |
| `advice`, `investigate` | `to` names the reviewer |
| `answer`, `withdraw` | `reply` identifies the question or assessment |
| `assess` | `judgement` is `clear`, `concern`, `changes` or `unable` |

For [#138](engineering-evidence.md), `facts(login, target, finding, transition)` rechecks current requirements with `observation-only` coverage. Only a confirmed requirement supplies an evidence reference. Missing or stale evidence cannot provide confirmation. This interface cannot modify a gate. The [request-only admin boundary](decisions/admin-page-only-writes-requests.md) remains in force. External publication needs separate review and confirmation.

## Recovery and rollback

After a lost response, reopen the finding to check for the entry. With current grants and evidence, retrying the same command and version returns its recorded ID without another entry. On HTTP 412, review the current version before resubmitting.

The [private store](../runner/workbench-session-store.ts) keeps up to 256 checkpoints of 2 MiB each per finding and scoped PR revision. On damage or exhaustion stop writers and investigate. Preserve `dataDir/workbench-sessions`, original reports, action history and the matching independent witness. Restore consistent backups with writers stopped. Never delete slots or reset the witness.

To roll back, disable the registration or restore the previous runner and workspace together. Preserve the records and verify ordinary Review, My Work and GitHub access.
