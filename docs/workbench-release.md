# Rehearse the 0.7 Workbench release

[Milestone A](https://github.com/thorsten-reitz/software-factory/issues/224) supervises bounded model calls and permitted reads. The owner controls local document edits. Independent engineering remains **Legacy**. Keep protected engineering, publication by the assistant, and automatic handover held. A successful rehearsal cannot enable those routes.

**Existing OFF work can continue through 0.7.** Keep using `/to-factory` or the normal intake label on eligible repositories. Leave map-free hosts and policy settings alone. [#136](https://github.com/thorsten-reitz/software-factory/issues/136) will attach the existing repositories to a project in the browser. Common Context follows [#173](https://github.com/thorsten-reitz/software-factory/issues/173). Neither requires re-enrolment for this release.

## 1. Check the candidate offline

Run with Node 24 and Git from the repository root. Keep the temporary directory writable by Node and Git, outside the checkout. Use a private copy of the [release record](workbench-release-record.md).

```sh
git rev-parse HEAD
node --test runner/workbench-release*.test.ts
node --test runner/workbench-*.test.ts runner/foss-*.test.ts runner/agent-gate.test.ts admin/main.test.ts
node --test --test-name-pattern="#23[12]" runner/workspace-security-browser.test.ts
```

The [Linux workflow](../.github/workflows/session-isolation.yml) runs these alongside the [protected route matrix](protected-route-matrix.md). The Chrome cases cover English and German, both themes, keyboard and pointer, reduced motion and 200% text. The new commands add no browser controls. Tests use synthetic identities, real local Git objects and simulated receivers. The upgrade test substitutes version markers, systemd, containers and GitHub. CI needs no pilot credentials. A skipped check remains pending.

## 2. Upgrade a representative staging host

Use an isolated installation with existing eligible repositories, a queued issue, an active attempt, a prior result and retained sessions. Start without a workspace map or assistant. Compare operator sign-in, `factory-rollout --status`, `factory-admin workspace routes`, queue identities, attempts, report protocol, image digests and credential bindings. Record references only. [Back up](server-setup.md#select-and-stage-a-recovery-point), hold new work, drain jobs and outstanding reports, then use the normal [rollout procedure](server-setup.md#11b-publish-deploy-and-roll-back-releases). Verify the same records, release the hold and check pickup once. Never bypass a mandatory hold or change global enforcement.

## 3. Opt in to the real provider separately

Use the candidate's clean Linux checkout on that same host. Confirm the existing `agentExecution` is **staging**, with a matching target, and `FACTORY_CONFIG` points to that installation. A test deployment holds Legacy. Use an already enrolled disposable repository with an eligible Legacy route and at least one required GitHub Actions check. Synchronize the clocks. Obtain separate approval for the model spend and disposable issue.

Prepare the [private Messages settings](workbench-model.md#configure-the-trusted-host) with audience `engine-team`, both tools and an approved output budget sufficient for two edits and citations (for example 1,024 tokens). Use mode 0600 and a persistent private parent directory (0700) outside the checkout and factory data. Inject only `SF_WORKBENCH_ANTHROPIC_KEY` into the pilot process. Keep secrets out of commands, logs, CI, jobs and the admin service.

```sh
RUN=/var/lib/factory-rehearsals/run-01
node scripts/workspace-release.ts --live "$RUN" owner/disposable /etc/software-factory/pilot.json
```

1. Check the [four fixed tasks](../runner/workbench-release-pilot.ts) before confirming up to 16 billable calls. The command provisions an isolated synthetic OFF workspace, saved issue, named test owners, FOSS access reviews and two disposable Git repositories. It invokes the existing Workbench API and worker in process. The registered model is real. There is no public endpoint, production map change or general chat input.
2. Open each private `review-N.json` as plain text. Check the answer, exact cited passage, source revision, provider, destination and request and result references. Treat model text as untrusted. After the first answer, submit the independent task below. Wait at least one second after the runner adds `factory:new` before continuing. Check issue events if the label has already changed.
3. Review the remaining two answers and two proposed edits. Confirm only if you intend to accept the first and reject the second in the disposable draft. Otherwise stop. The worker checks each outcome against the witness, compares the Git contents with their initial inventory, disables the pilot and rechecks local editing. Remove the key from the environment.

## 4. Check the independent Legacy PR

Submit a small, tested specification through `/to-factory` or apply the configured intake label (normally `factory`) once. Keep the title and body fixed. Use a fresh issue with one check, build and independent acceptance. Wait for `factory:review`. Leave the same-repository PR from `factory/<issue>` to the default branch open, ready and unmerged.

Use a separate read-only `SF_WORKBENCH_LEGACY_READ_TOKEN` scoped to that repository for metadata, issues and events, pull requests, branches, branch rules and checks. Supply the issue number, PR number and full tested SHA.

```sh
node scripts/workspace-release.ts --verify-legacy "$RUN" 42 43 "$TESTED_HEAD"
node scripts/workspace-release.ts --status "$RUN"
```

The [verifier](../runner/workbench-release-legacy.ts) checks retained attempts and build verification, independent acceptance, required CI and the current head on GitHub. It requires successful check runs from their designated App or GitHub Actions. Rework, ambiguous runs, status-only checks, missing records, pagination and a changed head leave this first-pass proof incomplete. Inspect before retention expires. The staging observer supports a metrics file up to 32 MiB. Remove the read token. Status uses local evidence only. Keep the release record separate from the redacted output.

## 5. Disable, recover and roll back

Interrupt the pilot with Ctrl+C or disable its private settings to prevent later calls. For any registered host also disable [assistance](workbench-routing.md), drain or cancel operations and remove provider credentials. Reopen the editor, verify local decisions, then run another eligible Legacy check. A lost reply or missing outcome requires [operator investigation](workbench-investigation.md). Preserve the entire run directory, including the sibling witness. Never reuse a run directory or repeat a possible send to obtain a passing result.

Follow the [recovery and rollback procedure](workbench-recovery.md#upgrade-and-rollback). Drain and rehearse a compatible downgrade. Compare the private records and check that the next eligible Legacy issue still runs once. Keep incompatible sessions held. A downgrade cannot recall transmitted data, refund charges, reverse published changes, recover pruned history or erase claims. Record the result and remaining holds manually. Live rollout stays pending until the operator reviews all three evidence sources.
