# Inspect an implementation PR

In **My Work**, open the PR and compare the tested commit with the current head. Expand **Revision details** for the base, any tested merge commit and the delivery revision. Each visible CI result identifies its subject, provider, run, attempt and times. Follow the issue, reviewed specification and GitHub links to examine the originals. Refresh before making a decision.

A PR can be **available for review** while verification is incomplete. **Tested** requires a supervised publication, verified build tests, applicable scans, independent acceptance and successful required CI. An explicit exclusion shows why a check does not apply to tested status. Skipped, neutral, pending, missing, contradictory or expired mandatory results block that status. Simulation and Legacy retain their own labels.

Merge and release have independent gates. Withdrawing a required assessment can block both while the tested commit remains available for inspection. The reviewer still decides whether to approve the change in GitHub. Deployment needs separate authorisation. Opening this panel, following a workspace link or refreshing it never submits a review or schedules work.

## Connect a trusted host

To follow independent acceptance, rework, formal reviews and the resulting merge after a PR leaves the queue, see [PR review history](pr-review-history.md).

For the runner's optional GitHub Actions collector and the offline OFF matrix, see [Inspect original checks for one PR](original-checks.md).

1. Provide a [PrSource](../runner/pr-source.ts) per repository and PR. Re-read the actual open PR, stable repository and node IDs, reviewed base, current head, candidate tree, installation, grants and applicable policy. Pin the complete inventory and requirements revision independently of incoming events. Supply the expected CI name, ID, provider, run, attempt and exact head or merge SHA. An incomplete receiver response must be marked unavailable. A webhook can prompt a fresh read but cannot supply the authoritative result.
2. Use [recordingPrSource](../runner/pr-recording.ts) for the existing offline host. It checks the current pickup and access reviews, the [published commit](supervised-publication.md), original build checks and [independent acceptance](supervised-acceptance.md). A commit check can precede PR creation. The reader joins it only to the same origin, tree and commit. Publication and acceptance also require the exact PR identity, base and head. Their receipts remain unchanged.
3. Invoke `importPrCI` in the runner when the receiver changes. It imports only [matched original checks](../runner/engineering-ci.ts) into the [engineering journal](engineering-evidence.md). Use the same decision provider as #138. Re-resolve the requirements, observations and expiry for every operation. The offline `recordPrTransition` service rechecks the subject before recording a rehearsal. No admin endpoint invokes it.
4. Use [readPrEvidence and prEvidenceHistory](../runner/pr-evidence.ts) directly in the runner or from a scoped consumer. The project timeline (#139) and PR review (#212) can consume the same references. The caller must enforce current source access for the issue, specification, PR, delivery, individual controls and original references. Private observations, logs and hidden counts stay out of the response. A history reference alone grants no access.
5. To display evidence in My Work, supply the optional `QueueSources.prEvidence` reader from the same installation. The queue checks current membership across shared projects, project attribution, source IDs and head on each request. With no reader the existing queue remains available. This change installs no live provider and enables no rollout.

## Reproduce the OFF rehearsal

Run with Node 24. The synthetic data uses no live credentials.

```sh
node --test runner/engineering-ci.test.ts runner/pr-evidence.test.ts runner/engineering-evidence.test.ts admin/workspace-pr-evidence-api-tests.ts admin/workspace-work-tests.ts
node --test --test-name-pattern='^CI-Gate' runner/main.test.ts
```

The [runner tests](../runner/pr-evidence.test.ts) move a road-network PR through two heads, delayed results, conflicting producers, reruns, grant changes and a withdrawn assessment. The [API test](../admin/workspace-pr-evidence-api-tests.ts) checks restricted bookmarks and unchanged evidence history. The [Linux workflow](../.github/workflows/session-isolation.yml) also runs the publication and acceptance fixture with Docker and the keyboard and pointer walkthrough in Chrome at 200% in English and German, light and navy. The browser uses synthetic presentation data. The existing My Work loader handles empty, loading, failure and retry states. There is no write to retry from the panel.

## Operations

**Upgrade.** Install the runner and workspace together with the optional reader disabled. Rehearse with original receipts and the current policy before enabling a reader for an approved target. No journal migration is needed. An older aggregate CI result cannot be converted into an original.

**Recovery.** Hold dependent operations when a source or receipt is unavailable. Restore the witnessed journals and re-read the actual PR and checks. Replay the same confirmed CI import after a lost reply. Reconcile a conflict with the producer and obtain a new attempt when required. Keep the previous references for audit. Never replay an old webhook to restore a green result.

**Rollback.** Disable the reader and stop new CI imports before reverting the runner and workspace. Preserve the private journals, receipts and grant history. Keep protected work excluded from Legacy and verify an unrelated Legacy job still uses its existing CI rules.
