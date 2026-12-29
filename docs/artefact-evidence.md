# Trace a release to its running version

Open a merged PR in **My Work** and expand **Revision and enforcement details**. Under **Release and deployment**, compare **Tested**, **Published** and **Running** for the named destination. Each value is a SHA-256 digest of the actual package. Check staging and production separately. An empty production observation remains unknown after a successful staging rollout.

| What you see | What to do |
| --- | --- |
| A build digest and no tested digest | Check the package test producer for the displayed commit and build. An earlier test of the PR or of another build cannot attest this package. |
| A published digest and a hold | Inspect the named checks, human decisions and tag. The observed asset may exist even when its gates failed. |
| A different running digest | Ask the environment owner to check the controller attempt and independent readback. Keep the release on hold. |
| Unknown with an earlier time | The time belongs to the last permitted observation of that source. Restore the source or permission and let the runner poll. A saved success cannot refresh a decision. |
| Failed, partial or restored | Read the attempts in order. A verified rollback needs its own approval, the superseded event and a new observation of the restored digest. |

The [PR reader](../runner/pr-evidence.ts) is read-only. A monitored boundary reports facts and holds direct requests. It cannot prevent an external deployment. Formal review, publication and production approval remain with their existing owners. There is no workspace action for deploying, rolling back or entering evidence.

## Enable a release watch

Upgrade the runner and admin together. Existing registrations and [v1 engineering records](engineering-evidence.md) require no migration. Without a pipeline, old readers continue to report unknown for these stages. Use a supervised [original checks watch](original-checks.md) with [retained history](pr-review-history.md), a current **release** delivery and a complete [change assessment](change-requirements.md). Limit both reader grants to people with access to the original sources, rollout history and named environments. Current workspace membership, shared repository access and retained grants are checked again on read.

The installation owner can add this illustrative `pipeline` field to a reviewed watch. Supply the exact delivery target and tag, the producing push workflow and the same package name in Actions and the GitHub release. Register the trusted test producer, each applicable scanner and one gate for each mandatory merge or release measure. Replace the sample gate control with its opaque #280 control ID. Omission of a mandatory gate holds publication. The [synthetic installation](../runner/artefact-store.test.ts) derives these IDs from the assessment.

```json
{
  "pipeline": {
    "workflowId": 77, "path": ".github/workflows/package.yml",
    "target": "v1.2.3", "tag": "v1.2.3", "name": "roads.zip",
    "checks": [
      { "kind": "test", "control": "package-test", "producer": "package-verifier" },
      { "kind": "inventory", "control": "sbom", "producer": "inventory-reader" },
      { "kind": "vulnerability", "control": "scan", "producer": "scan-reader" },
      { "kind": "provenance", "control": "origin", "producer": "build-attestor" },
      { "kind": "gate", "control": "example-control", "producer": "release-authority" }
    ],
    "environments": [
      { "environment": "staging", "target": "roads-west", "controller": "stage-controller",
        "observer": "stage-runtime", "approvers": ["reviewer"] },
      { "environment": "production", "target": "roads-east", "controller": "prod-controller",
        "observer": "prod-runtime", "approvers": ["release-owner"] }
    ]
  }
}
```

The [GitHub reader](../runner/artefact-github.ts) uses the same single-repository read grant, response budget and deadline as #281. It checks the observed merge, branch, repository IDs, workflow, latest successful attempt, upload, release, tag object and published asset. A rerun needs a distinct upload after the previous attempt completed. A rebuild has a different subject even if the bytes match. The pilot supports one tag segment and a final release with a single matching asset uploaded before publication. The asset must match the exact Actions archive bytes. Publishing only the extracted contents, attaching a file later, or naming a digest in release notes cannot establish a match.

## Connect original sources

For `github-actions`, the [collector](../runner/check-collector.ts) uses the [Linux reader channel](../runner/artefact-channel.ts). Pipeline owners must supply read-only adapters to their original systems. There is no default scanner, deployment controller or runtime observer. An absent adapter leaves its own evidence unknown. No job, browser or GitHub App token is forwarded to an adapter. The `recorded-actions` test deployment uses isolated doubles and cannot select these sockets.

Give the runner group access to a root-owned `/run/software-factory-artefacts` directory (0750). Mount one root-owned Unix socket (0660) named `<fingerprint([op,source])>.sock` per reviewed authority. Use the [factory fingerprint function](../runner/security-action-storage.ts). Keep the runtime observer independent of the rollout controller. Neither the admin service nor build jobs should be able to create or write these sockets.

Each connection sends one UTF-8 JSON line. Reply on receipt of LF and close after one LF-terminated response. The request carries `protocol` equal to `factory-artefact-reader/v1`, a fresh `nonce`, `expiresAt` in epoch milliseconds, `op`, `repoId` and the fields below. Echo the protocol and nonce in `{protocol, nonce, value}`. Return null for an unavailable original. The limit is 256 KiB per response, two seconds per lookup and ten seconds per watch for local lookups.

| Operation and socket source | Additional request fields | Original value from the [contract](../runner/artefact-contract.ts) |
| --- | --- | --- |
| `check`, producer | subject, digest, kind, control, producer | `Proof` for the same immutable build and digest, with its own reference, result, time and expiry |
| `attempts`, controller | binding, environment, target, controller | `Attempt[]` with a stable ID per attempt, any predecessor, subject, digest, actor, approval and status |
| `runtime`, observer | binding, environment, target, observer | `Runtime` with the actual digest, event, increasing sequence, time, expiry and unique reference |

Resolve original records independently. Never fill in missing facts from the lookup. The [binding and subject](../runner/artefact-observations.ts) include the change, delivery revision, policy assessment, merge, reviewed pipeline and producing build. The [human approval](../runner/artefact-policy.ts) binds the operation, subject, digest, exact destination, actor, policy and predecessor. The approver must be independent of the requester and authorised for that destination. Approval must be valid at the attempt and at evaluation. The runtime source must supply a fresh observation on each poll. Replay and conflicting terminal records hold readiness.

The [delivery reader](../runner/artefact-readers.ts) resolves the current linked PR contributions and returns scoped #197 subjects and observations. #285 owns criterion mapping, completeness and human decisions. The rehearsal reader joins only the matching witnessed #286 engineering step. Neither reader advances a milestone. [#243](engineering-evidence.md) retains its original operations. The additional observations and decisions use separate versioned records.

## Verification, recovery and rollback

Run with Node 24 from a disposable checkout. All evidence is synthetic. The browser cases run on Linux.

```sh
node --test runner/artefact-*.test.ts runner/check-*.test.ts runner/pr-*.test.ts
node --test runner/transition-*.test.ts runner/engineering-*.test.ts runner/rehearsal-evidence*.test.ts
node --test admin/workspace-work-tests.ts runner/workspace-security-browser.test.ts
```

- **D1** exercises keyboard and pointer, English and German, light and navy and 200% text. The existing disclosure preserves selection and focus. It adds no editable fields or animation.
- **D2–D4** exercise wrong repositories and digests, interrupted collection, changed inputs, source loss, revocation, expired approval, partial attempts and replay. The [disposable service](../runner/artefact-service.test.ts) rejects a wrong digest without changing staging, verifies the actual bytes, promotes two generations and restores the first. It checks the original denial, dispatch and readback receipts and reconciles a lost response without a second write.
- **D5–D6** cover v1 readers, #197 and #286, the [request-only admin boundary](decisions/admin-page-only-writes-requests.md) and the isolated host protocol. Live provider and production tests require the pipeline owners' adapters and authority. The disposable service can operate only on a test installation and its fixed staging target.

The [journal](../runner/artefact-store.ts) uses the existing protected session checkpoints and independent [action witness](action-history.md). Plan a bounded watch for the pilot. Each changed snapshot, including fresh runtime evidence, consumes one of 256 slots of at most 2 MiB per binding. End the watch after the decision. Exhaustion or a damaged checkpoint leaves evidence unavailable. Never reset a slot or extend validity by copying a freshness marker.

For recovery, pause writers, reconcile any uncertain request with the destination and restore private data, receipts and witness together using the #251 procedure. Resume collection and require fresh observations. For a reader rollback, drain polling, remove the optional pipeline registration and restore the prior runner and admin together. Preserve the journal and outstanding holds. A software downgrade cannot undo a deployment. Only the environment owner can authorise a new rollback event.
