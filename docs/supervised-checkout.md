# Run engineering tools in an isolated checkout

[PROJ-58 / #245](https://github.com/thorsten-reitz/software-factory/issues/245) gives the owner of a [started pickup](supervised-pickup.md) a disposable working tree and a small set of tools. The Git checkout and Linux test container are real. The source repository is local and the model receiver records synthetic requests. This slice has no production registration, external provider, publishing client or deployment path.

## Host contract

The trusted runner resolves a [checkout profile](../runner/checkout-scope.ts) before the phase decision. Bind `checkoutRevision(profile)` to the worker revision in both the decision and registration. Include the repository name and node ID, exact commit, phase, ACL revision, file records, permitted edits, optional test and model routes, and request limits. A changed profile needs a fresh decision. Keep the repository location, source grants and receiver registry on the host. Never construct them from a model reply or browser field.

1. Provision a separate local Git object store through the trusted host. Keep GitHub App identities and repository credentials outside the checkout. This adapter never fetches, mints a token or mounts a credential. Supply fresh access reviews for every linked project through [the FOSS access service](../runner/foss-access.ts). The shared ACL revision must match the handover.
2. Call [`runCheckout`](../runner/supervised-checkout.ts) with the current owner lease and a trusted driver. Only the driver receives tool replies. It returns a data object for the next call or `undefined` to finish. The driver must never evaluate model output or repository code. Use the [OFF fixture](../runner/supervised-checkout-fixture.ts) and [integration tests](../runner/supervised-checkout.test.ts) as examples.
3. The host verifies the witnessed pickup, session, policy, revocation state, current source permissions and tool limits. Each file needs a reviewed source record bound to its path, repository, shared projects, observed issue and exact revision. Only public or synthetic inputs without additional obligations are supported. Private scenarios and session artefacts stay outside this tree.
4. Inspect the returned operation references before deciding the phase result. A finished driver can include a failed test. The owner receives the scoped edits, content digest and references to [original observations](engineering-evidence.md). The digest covers the selected paths and their UTF-8 contents. Use [supervised build verification](supervised-build.md) for the checked brief, frozen Git tree and commit binding. Recording evidence confers no permission to publish, merge or deploy.

## Tool boundaries

| Request | What the runner permits |
| --- | --- |
| `{tool: "read", path}` | Read an existing approved file in this attempt. Paths outside the list, aliases, symbolic links, Git links, credential files and unexpected tree changes hold the job. |
| `{tool: "edit", path, content}` | Builders may replace approved text files. The reviewed specification, model input and test entry point stay immutable. Checking and acceptance roles cannot edit. |
| `{tool: "model"}` | Send only the approved, unchanged source bytes to the registered local recording receiver. Access, lineage, provider, model, audience, destination and exact disclosure evidence are checked before dispatch. The Workbench assistant cannot grant engineering access. |
| `{tool: "test"}` | Run the reviewed Node test from an exact local Linux image ID with a fixed argument list. The worker gets pass or fail. Standard output, errors, test data and scratch files stay private. |

There is no general shell, URL, Git operation, report, pull request or deployment tool. Additional fields hold the checkout. Routine calls use the existing [operation and session controls](agent-limits.md). The host reserves each attempted call and its encoded request bytes, including tool arguments, against the witnessed budget. Lost replies do not refund charges. The profile allows up to 64 calls and 64 MiB of request data. The tree has separate limits of 128 files, 1 MiB per file and 8 MiB total.

The [tree adapter](../runner/checkout-tree.ts) reads local objects by immutable commit, ignores repository configuration and replacement references, and exposes no Git metadata. Every test uses a [fresh container](../runner/checkout-sandbox.ts) with one read-only tree mount, a read-only root, no external network, no capabilities, an unprivileged user and 16 MiB of disposable scratch. All children share these limits, one CPU, 384 MiB of memory and a 64-process limit. Review the entire pinned image, including the tools available to children. The fixture image contains Node and its runtime libraries. Revocation, lease expiry and timeout stop the container. The 60-second pickup lease can expire before the command timeout.

## Verification

Use Node 24 and Git in an isolated checkout. The command below runs the local checks. Without Docker, two runtime checks appear as pending.

```sh
node --test runner/checkout-tree.test.ts runner/checkout-sandbox.test.ts runner/supervised-checkout.test.ts
```

On a disposable Linux host with local Docker, prefix the command with `FACTORY_DOCKER_TEST=1` as in [CI](../.github/workflows/session-isolation.yml). Image provisioning uses the existing Node test base. The approved job cannot pull an image. Verify the failed and passing road tests around a scoped edit, child-process isolation, fresh scratch, zero withheld bytes at receivers, credential absence, revocation, timeouts and cleanup. No live credentials are needed. #130 D1 and browser loading states do not apply because this service introduces no interactive controls. The [operator console](decisions/admin-page-only-writes-requests.md) remains request-only.

## Upgrade, recovery and rollback

**Upgrade.** Update runner and pickup code together. No data conversion or new secret is required. Keep registrations empty until the host can prove the required isolation. Rehearse on a disposable test or staging installation with [protected history](action-history.md) initialised. Missing images or Docker support hold profiles requiring tests before the first tool call. There is no host command fallback.

**Recovery.** Stop affected writers after a crash or failed cleanup. Identify any abandoned `sf-checkout-<uuid>` container by its image, mount and attempt context. Stop it and verify removal before deleting its private temporary directory. Preserve the session checkpoints, action history, independent witness, budget slots and original observations together. Never reset them to make a retry possible. An authorised replacement owner may call `checkoutRecord` to inspect the last confirmed references. An incomplete checkpoint requires investigation. Reconcile the original receiver before any new attempt. A recovered summary cannot reconstruct discarded file contents.

**Rollback.** Pause affected repositories, drain or cancel active recordings, verify container and directory cleanup, then remove the checkout registrations. Retain the pickup exclusions and private evidence. Keep older runners away from actionable protected issues. Verify an independent Legacy issue before resuming.
