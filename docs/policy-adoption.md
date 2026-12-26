# Review and activate a security policy

For [eligible experiments](experiment-baselines.md), the host applies the signed organisation baseline and records the reason automatically. For projects with explicit assignments, use the review flow below.

In **Projects**, select **Review security policy** on a project you own. The review compares the current requirements with the effect of adopting the candidate. The [repository and work-item Security panels](workspace-security.md) remain read-only for all scoped readers.

1. Check the project, previous and candidate commits, effective date and expiry. Expand a repository action to compare requirements, binding, restrictions and evidence. A proposed result describes what would happen after adoption. It grants no approval to execute.
2. Check newly blocked or permitted actions and queued approvals requiring a new check. A project-only summary and a warning replace details of shared repositories outside your access. The host evaluates the full impact. Missing material prevents sign-off.
3. Choose **Approve for this project** or **Refuse for this project**. Check the project and exact commit again before confirming. Repeat separately for each project you own. A refusal stands for that project until a new independently reviewed release.
4. **Check status** after confirming. Pending means the host recorded the request. Active means the host applied the project revision. Check the individual resource before relying on any result. If a response is lost, the workspace reads back state without repeating the write. If status remains unknown, compare the project, revision and decision reference in protected history before trying again.

## Configure owner sign-off

The [signed private release](security-import.md) always requires a publisher-approved review with different author and reviewer IDs. Both IDs stay opaque. **The factory cannot currently establish whether a GitHub account and a publisher ID represent different people.** Strict projects therefore show the comparison without a signing control. This is the default.

For a project whose reviewed governance permits the author to sign as a project owner, a host maintainer may explicitly add the project ID to `allowAuthorSignoff` inside the corresponding private `policySources` entry. For example, add the following field to a source that has both `example-library` and `example-service` in its `projects` list.

```json
{
  "allowAuthorSignoff": ["example-library"]
}
```

Only `example-library` is exempt. Omit the field or use an empty list to require identity separation. The list cannot contain wildcards, duplicates or projects outside the source. No mapping, extra owner roster or GitHub login is needed in the ISMS. Current project ownership is always required. An exemption never removes the independent ISMS review. Removing the exemption prevents new sign-offs and invalidates pending requests when checked. Use a signed withdrawal to stop an existing revision.

## How the host applies a decision

The workspace uses `GET /workspace/adoption` and a same-origin, CSRF-protected `POST` with the choice and review fingerprint. The fingerprint binds the account, project, workspace map, candidate, predecessor, affected scope, policy settings and impact. A changed comparison or role makes stale confirmation unusable. The browser cannot select an arbitrary pin or perform an activation.

The trusted runner checks pending requests on each normal cycle, independently of the hourly release import. It waits until the effective time, verifies the request against the signed cache, checks the owner and current host settings again, then publishes one protected history record. That record changes the active pin atomically. The previous pin stays in effect only while valid. After a deadline, expiry or withdrawal, the [action resolver](security-policy.md) holds affected work even if the runner is offline. New notices can take effect locally only after the host has received them.

- An approved project can use its own resources while a peer is waiting. A release naming both projects requires separate decisions for both before their shared work can proceed.
- A release scoped only to A may coexist with B's earlier active revision. The resolver checks the compatibility declaration, baseline, pins, assignments, notices and combined restrictions. Switching the displayed project leaves that result unchanged.
- A grant or resource change creates a new map revision. Stage a release for the current binding and review it again. A changed material input requires fresh owner review. A failed activation leaves the earlier pin and its validity limits intact.
- The host compares all linked offerings and the union of declared item assignments. Item keys are one-way references. Without a trusted repository locator, the report considers all possible repositories and withholds ambiguous item details from readers who lack access to any of them.

## Inspect and recover on the host

Use these commands as root, replacing the fictional project and correlation ID. Keep output private.

```sh
sudo factory-admin policy impact example-library
sudo factory-admin policy history example-library
sudo factory-admin policy rechecks example-library
sudo factory-admin policy replay 11111111-1111-4111-8111-111111111111
```

- **impact** compares the full verified change, including affected and unchanged projects, at one evaluation time. Future releases are assessed at their effective time. Check both the assignment and the rules when comparing results.
- **history** shows original decisions and their outcomes, actor, independent approval, binding, predecessor, candidate, reason, time and correlation. Match the signed manifest digest with `factory-admin policy inspect SOURCE COMMIT`. A confirmed request can be pending without an active outcome. The runner retries unresolved requests. The host's locked `policy reconcile` command performs that same check and accepts no project or revision arguments.
- **rechecks** lists affected queued approval references, input fingerprints and the change of policy revision after activation. [Execution checks](https://github.com/thorsten-reitz/software-factory/issues/133) must resolve the current combined result with current inputs at the execution boundary. This workflow cannot resume work or carry approval forward.
- **replay** verifies the original comparison against the archived workspace binding, the signed releases and notice history at the original cutoff, and the original input references. It preserves the stored decision. The [host adapter](../runner/security-adoption.ts) accepts synthetic queue and evidence samples and an optional lookup of the original samples. A missing or changed original fails replay. No live queue or evidence integration is assumed.

Back up the private `workspace-map`, `policy-cache` and `policy-adoption` directories together with their reviewed host settings. Keep directories owner-only and files mode 0600. Protect backups separately. Restore a consistent set and verify the history chain, decision references and staged digests against a trusted copy. An interrupted write may leave a temporary directory. Only published numbered records count. Never delete an event to unblock an operation.

## Rollout and rollback

Deploy a matching importer, workspace and runner. Start with the synthetic walkthrough, then verify a scoped owner and a denied account, inspect the release and confirm the intended host exemption before accepting decisions. Check the operator console separately. Existing installations without managed sources require no configuration change.

To reverse a policy change, publish a new signed release with a fresh independent review. Repeat impact assessment and owner sign-off. A withdrawal or mandatory baseline cannot be undone by copying a previous payload or moving a tag. A shared resource must still pass the combined checks. For a software rollback, pause reconciliation and affected work, retain all journals and binding history, and restore a compatible reader before resuming. Do not fall back to the public profile.

## Try the synthetic OFF walkthrough

Use Node.js 24 in the repository root. No external service, credentials or live factory are needed.

```sh
node scripts/workspace-adoption-demo.ts 43167 owner lost-response
```

Open the printed loopback URL. The existing release permits a reviewed disclosure. The proposed non-primary offering rule excludes the public destination and shortens approval validity to 30 minutes. Inspect the queued approval, confirm **OFF Engine** and watch the first response fail. **Check status** to see the same decision after the simulated runner cycle. The shared repository waits for **OFF Portal**. Approve it separately to converge, or refuse and inspect the hold. Stop with Ctrl+C. Restart with `partial`, `auditor`, `contributor` or `author` in place of `owner` to exercise other grants. Omit `lost-response` for normal delivery.

## Verification

```sh
node --test runner/security*.test.ts runner/workspace-security*.test.ts runner/workspace-adoption.test.ts admin/main.test.ts scripts/pipelines-version.test.ts
```

- **D1–D2** The [Linux Chrome test](../runner/workspace-security-browser.test.ts) covers pointer and keyboard operation, English and German, light and navy, 200% text, cancellation, focus restoration and reconciliation after a lost response.
- **D3** The [HTTP tests](../runner/workspace-adoption.test.ts) cover access, account changes, origin and CSRF checks, private data and direct submissions.
- **D4** The [impact tests](../runner/security-impact.test.ts) and [host tests](../runner/security-adoption-host.test.ts) cover changed inputs, evidence, queue references, independent comparison and replay. Execution receipts are out of scope because adoption runs no project action.
- **D5–D6** The [integration tests](../runner/security-adoption.test.ts) cover real signed synthetic imports, independent decisions, compatibility, interruptions, deadlines, withdrawal and rollback. See [#167](https://github.com/thorsten-reitz/software-factory/issues/167) for the original acceptance criteria. The reviewed host exemption and deferred identity check described above refine the original owner separation rule.
