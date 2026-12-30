# Local Claude Code handover

[PROJ-83 / #306](https://github.com/thorsten-reitz/software-factory/issues/306) is the first contributor-device path for [#141](https://github.com/thorsten-reitz/software-factory/issues/141) and [#298](https://github.com/thorsten-reitz/software-factory/issues/298). It is **off by default**. The supplied OFF walkthrough uses a synthetic repository and a recording of a contribution. It runs without Claude Code, a provider connection or a personal account.

## Rehearse with two contributors

Use Node 24 and Git in a disposable checkout. Run `node scripts/workspace-local-demo.ts` on a private development machine. Anyone with access to the two loopback ports can use the corresponding fictional identity. Never expose the ports or add real data. Stop with Ctrl+C.

1. Open the two printed Workspace links in separate windows. Each user sees the same reviewed road-network task with a different device. Read the brief, exclusions and destinations. In the first window confirm the **simulation** and choose **Claim this work**. Use **Check status** until the runner acknowledges it.
2. Check status in the other window. The current owner is visible and a second claim is blocked. Reload the first window and resume. Download the synthetic JSON and check its digest. Do not start a CLI or sign in for this exercise.
3. Stop the simulated work, acknowledge that it has stopped and abandon the claim. Refresh the second window, review and claim. Use the proposed branch and change one digit in the printed commit before submitting. Compare the refusal with the observed commit.
4. Submit the exact printed commit and optionally the printed evidence digest. Check status again. Verify the commit and proof appear once. The candidate has no protected test verdict or publication authority.

## Contributor start and return

**Separate consent gate.** A real walkthrough still needs the contributor's voluntary consent, eligible public material, approval of the exact device and external services, an independent reader for the real contribution and separate authorisation for calls and any spend. The recording aliases and Git objects cannot authorise it.

1. In **Local handover** check the repository, issue, base, branch, objective, context, decisions, allowed files, exclusions, acceptance criteria and verification instructions. Check the device, CLI configuration, model, deployment, personal account choice and every service destination including telemetry. A local CLI can send material off the computer. Stop if an extra endpoint, extension, hook, tool or source would be involved.
2. Confirm only the exact review you accept. Wait for a confirmed claim, then download `local-brief.json`. Compare the displayed SHA-256 using `sha256sum local-brief.json` or `Get-FileHash -Algorithm SHA256 .\local-brief.json`. Read the file before using it. A different digest requires investigation.
3. Use an isolated, clean checkout of the reviewed repository. Verify the remote identity, `git rev-parse HEAD` against the base and `git status --porcelain` before creating the proposed branch at that revision. Limit the working directory and accessible material to the approved public inputs. Keep private tests, other projects, transcripts and credentials outside it. If the boundary cannot be maintained, stop.
4. Start the unmodified `claude` CLI interactively on your own approved device. Use [direct Claude Code sign-in](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) yourself. Keep login state and subscription credentials on that device. Verify the account, model and destinations again before providing the approved context. Review prompts and run the listed checks yourself. No factory service starts, drives or resumes the CLI.
5. Stop local work. Inspect the full diff and produce one commit directly on the reviewed base, changing only listed existing ordinary text files. Make it available to the independent reader through a separately approved channel. The handover grants no push, PR or publication permission. In Workspace choose the reviewed branch, exact commit or existing PR number, enter the full candidate SHA and optionally a SHA-256 reference to approved evidence. Review, confirm and check status. Never upload logs, a checkout, a key, a session or a local test verdict.

A verified return identifies the exact candidate for [independent engineering checks](supervised-build.md). It cannot attest a scan, test, CI or acceptance result. [Publication](supervised-publication.md), human review, merge, deployment and acceptance retain their own gates. No personal usage or cost is inferred for #305.

## Host integration and limits

- Start with a confirmed [#137 / #242 reservation](supervised-handover.md) and an enabled test or staging [#244 recording host](supervised-pickup.md). Choose the local path before submitting a factory attempt. A pre-existing factory request blocks local transfer. Legacy remains held on the reserved issue.
- Supply one [LocalHost](../runner/local-handover.ts) per item to `localHandover(load, registry)`. The [brief reader](../runner/local-brief.ts) needs a reviewed, runtime-independent `factory-local-brief/v1` export with the original source chain. Pin the exact recipient, opaque configuration and account-choice revisions, expiry, reviewed device and all known service aliases. Never derive these revisions from credentials. Reissue them for any change behind an alias. A Workbench grant or model preference is insufficient.
- Require public or synthetic FOSS inputs without obligations. Each linked project must approve access and disclosure independently for the device and each external destination. Reopen provenance, current membership, policy and the #302 placement rules including source ancestors. Hold Strict EU, Self-hosted, their combination and every mandatory restriction the personal CLI cannot enforce. Matching deployment facts alone cannot enforce personal CLI behaviour.
- Give [Admin](../admin/workspace-local-api.ts) only the read function via `QueueSources.local`. The authenticated page at `/workspace?view=local` reads `GET /workspace/local`. A download rechecks the claim and the reviewed digest. Same-origin, CSRF-protected POST writes a signed request with a stable UUID. HTTP 202 acknowledges queuing only. Run `tick()` under the exclusive host worker, separately from HTTP. The worker revalidates before committing. Read `?requestId=<uuid>` to reconcile the outcome. See the [recording fixture](../runner/local-handover-fixture.ts) for wiring.
- The [candidate reader](../runner/local-candidate.ts) must independently bind the authenticated contributor, claim, repository identity, current base, selector, exact head and eligible evidence. Use a factory-owned object store. Never obtain its path, remote or Git options from the request. The verifier compares observations before and after isolated Git inspection, applies #225 edit and protected-file rules and reconstructs the exact tree. The runner rechecks the grant and queue before recording the result. A contribution reference never runs code.
- The [witnessed queue](../runner/supervised-queue.ts) atomically records owner, handover, approval and policy digests, actor-scoped changes, timestamps, evidence references, candidate tree and proof. Successful requests commit with the state change. Refusals have separate private receipts. Claims and resumes share a bounded allowance of one quarter of the 256 checkpoints, including reserved revocation and closure space. At capacity hold new work and reconcile with the operator. Never delete checkpoints to make space.

## Recovery, rollout and rollback

| Observation | Safe action |
| --- | --- |
| Pending, lost response or restart | Check status or reload with the same login. The request UUID is bound to one actor and command. A repeated return cannot record a second result. An unprocessed request expires after 60 seconds. Re-read the claim before retrying. |
| Interrupted local work | Reopen the same claim and review the current material before resuming. A resume records another attempt. The factory has no native CLI session to restore. |
| Base or candidate moved | Compare the displayed hashes. Verify the current commit through the trusted reader. A changed base requires a newly reviewed handover. A changed head requires a fresh return review. No automatic rebase or acceptance. |
| Changed device, runtime, model, account, deployment or policy | Stop work and retire the old claim. Re-review the changed route, evidence and material before confirming a new claim. An incompatible change cannot resume an old attempt. |
| Abandonment, stop, expiry or access loss | Stop the CLI and follow the deletion policy for local copies. Withdrawal blocks further releases. It cannot recall downloaded bytes or data already sent. A revoked claim continues to block competing work until the contributor acknowledges stopping. If access is lost, an operator must independently confirm the stop and record the evidence digest through the offline `acknowledgeLocalStop` host function. Never infer a stop from silence or expiry. |

For rollout, fence writers and capture a [private recovery point](supervised-operations.md) including the registry, full data directory, signed request inbox and bindings, signing key, session snapshots, grants and independent action witness. Upgrade all readers and writers together. Run the rehearsal, verify cross-project denials and register only the reviewed recording host. Confirm the default installation has no local entry. Monitor open local claims in the supervision preview.

For rollback, drain the repository, stop new intake and keep the worker and status view available for reconciliation. A drain revokes outstanding claims on the next tick. Confirm every stop or completed return, check pending requests and verify the journal before disabling supervision and removing the local registration. The first local claim upgrades the shared queue from v2 to v3. Keep a v3-capable reader even after all claims close. Earlier workers reject v3. If rolling binaries back, keep those workers fenced. Never overwrite later claims with an earlier snapshot. Restore only to a fenced sibling and verify the independently held reference and witness.

## Reproducible evidence

```sh
node --test runner/local-brief.test.ts runner/local-candidate.test.ts runner/local-handover.test.ts
node --test admin/workspace-tests.ts admin/workspace-local-view-tests.ts runner/workspace-local-browser.test.ts
node --test runner/supervised-pickup.test.ts runner/supervised-pickup-race.test.ts runner/supervised-operations.test.ts runner/supervised-backup.test.ts
```

| [#130](https://github.com/thorsten-reitz/software-factory/issues/130) | Evidence |
| --- | --- |
| D1, D2 | English and German UI, light and navy, keyboard and pointer at 200% text size in Linux Chrome. No new motion. Scoped selection and pending request survive reload. Status refresh preserves draft references in memory, while access loss clears them. Empty, denied, failed and recovered states use the portable view tests. |
| D3, D4 | AC-1 through AC-3 exercise recipient-specific grants, derived inputs, marker exclusions, immutable release, competing contributors and independent request consumption. AC-4 exercises exact Git objects, forged results, changed inputs and lost acknowledgements. |
| D5, D6 | AC-5 covers interruption, duplicate submissions, revocation, drain, abandonment and private restore. The two-person fixture and host contracts above cover the recording boundary. Live sign-in, external calls, hosted personal jobs, OpenCode, IONOS and deployment are outside this rehearsal. |
