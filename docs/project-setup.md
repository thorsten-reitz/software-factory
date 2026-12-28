# Set up a project in the browser

A lead can register an offering, save an unfinished brief, review access and connect repositories in **Projects → New**. Start with the project alone if the repositories or security decisions are still open. A project can serve several offerings. Its primary offering supplies display defaults. Every link still contributes its restrictions.

## Rehearse before using a real project

Run these commands with Node 24 in an isolated checkout. The example uses a temporary data directory, two fixed local identities and simulated GitHub and proxy responses. It needs no credentials, model, live issue or deployment.

```sh
node --test runner/project-setup*.test.ts
node scripts/workspace-setup-demo.ts 0 normal
```

1. Open the lead URL. Register `publish` as Data publishing and `validate` as Data validation, independently. Wait for each request to complete. The same offerings can host [Common Context watches](context-watches.md) before a project exists.
2. Choose **New → Project**, name `off`, enter its purpose, save and reload. Resume the private draft. Describe users, intended outcome, constraints, sensitivity, responsibilities and exclusions. Use information suitable for the entire project. Keep secret values out of all fields.
3. Select both offerings and a primary. Choose the accountable owner. Give `consultant` the contributor role and `auditor` read access. The host checks these choices against the exact project. Later changes to grants use the [full map review](workspace-map.md).
4. Attach `example/engine` and `example/checks` as delivered components. Verify their current registration, visibility, branch and files. Compare the effective roles, FOSS revision, controls, evidence, assistance and engineering routes. Confirm once. The console only records the request. The runner checks it and refreshes sign-in on a subsequent tick.
5. Open the consultant URL. Check the two repositories, briefing and permitted files. The consultant has no setup authority or operator console. Open the project through each offering. Switching primary as the owner preserves one project, its history and its [deliveries](project-deliveries.md). The project card links to context and work. Follow the existing delivery links to contributions and sessions when available.
6. Repeat with `existing` for a map with unrelated work. Try `lost` for a dropped reply or `admission` for a proxy failure. In `owner`, `collision` and `timeout`, select **example/starter** for a private repository. The first two stop at preview. The last loses the creation response. Retry from request status and verify one registration and one review PR.

The [browser scenarios](../runner/project-setup-browser.test.ts) use English and German, pointer and keyboard, light and navy, 200% text and reduced motion on Linux with Chrome. The [service tests](../runner/project-setup.test.ts) cover stale authority, source revocation, shared access, recovery, a synthetic Legacy effect completing and mandatory work staying held. The [policy tests](../runner/project-setup-policy.test.ts) exercise signed baselines, owner adoption and effective routes. The [adapter tests](../runner/project-setup-repo.test.ts) interrupt individual GitHub writes and check registration with Bash and jq. None authorise a live OFF change.

## Enable setup on a configured host

Deploy matching runner and admin versions and enable `admin.workspace.enabled`. Provision only the setup scopes that the host has reviewed. Add this optional top-level entry to the **private** factory configuration. Replace the example identifiers with the actual approved resources. Use the existing organisation ID on a configured map. The organisation defaults below seed a first installation only.

```json
{
  "projectSetup": {
    "organisation": {
      "id": "example",
      "name": "Example",
      "defaults": { "language": "en", "theme": "light" }
    },
    "offerings": [
      { "id": "publish", "leads": ["lead"] },
      { "id": "validate", "leads": ["lead"] }
    ],
    "projects": [{
      "id": "off",
      "leads": ["lead"],
      "owners": ["lead"],
      "members": [
        { "login": "consultant", "roles": ["contributor", "auditor"] },
        { "login": "auditor", "roles": ["auditor"] }
      ],
      "offerings": ["publish", "validate"],
      "attach": ["example/engine", "example/checks"],
      "create": ["example/starter"]
    }]
  }
}
```

Refresh proxy admission after the host configuration changes with `sudo factory-admin install`. This one-time operator step admits the listed leads to the shell. It grants no general access to projects. A missing active record in an existing map directory stops setup. Project owners can extend their own configured project with the allowed resources. Sign-in, operator status, runner trust and GitHub write permission alone grant no setup rights. Remove a lead from the relevant scopes to revoke them. Review existing owner roles separately.

Use empty lists for unused options. Omit the project facts for existing ordinary FOSS work unless a policy requires them. For an experiment set the project's `facts` on the host using the [reviewed classification fields](experiment-baselines.md), for example `{"kind":"experiment","data":"synthetic","production":false,"customerObligations":false,"requiresProfile":false}`. The signed organisation rule determines eligibility. Labels and free text never select a baseline or weaken a managed policy. Observe the automatic decision after activation. Managed projects use the existing owner review. Registration without provisioning can establish the identity and bind already registered, already held resources for that review. Unresolved mandatory controls block new provisioning.

For an experiment under an organisation rule, register the project first. Wait for **Applied automatically**, then connect a new repository. Under the same effective release, an unchanged experiment can prepare an isolated paused resource. The next map revision needs its own automatic decision. New grants, policy changes or conflicts cannot use the previous decision.

Check the actual [execution routes](workbench-routing.md). Only the trusted host can supply an assistant catalogue or the current ACL revision for existing evidence. Missing inputs leave availability or verification outstanding. New map revisions require fresh matching evidence. A change that would move existing work into or out of Legacy is blocked, including changes hidden by a pause. Active or pending revision-bound owner approvals require coordinated policy rebinding. Resolve these through the existing host and owner process before proceeding. Never disable enforcement to complete setup.

## What confirmation does

- **Source.** From a saved Workbench document or a permitted watched passage, start a project with a private versioned reference. The source service checks the original permissions again. Only the reviewed, manually entered briefing is shared. The reference retains its original access restrictions. Setup never sends the source to a model.
- **Existing repository.** The lead must have personal write access. The service must be able to inspect the exact repository. The review binds its numeric identity, default branch, revision and observed configuration files. Shared resources require membership in every linked project. Review the counts of gains and losses. Already registered repositories receive no writes. Files, decisions, labels, runs, approvals, pauses, credentials and jobs are left in place.
- **New repository.** The actor needs authority over the namespace. For a personal repository use the owner. For an organisation use an active admin. Legacy hosts also verify the service account. App-managed owners need a separate `projectSetup.creatorApps` owner mapping in the same format as `githubApps`, with independent credentials, template access, generation authority and visibility of the created repository. The preview requests only read permissions. The regular job installation must be able to read and propose file changes and a pull request on the new repository. If necessary, grant that access after creation and retry. Keep creation privileges out of job, policy and watch Apps.
- **Review.** The runner generates a private repository from `thorsten-reitz/factory-template`, verifies the initial tree and opens one review branch and PR with the briefing, PRD, stack, operations, design decisions, feature index and setup files. The selected operating model controls environment and credential prerequisites. Confirm open technical choices in the PR. Subsequent changes use ordinary review. No service is purchased or deployed.
- **Registration.** A repository newly added to the job inventory starts paused in one [locked configuration update](../scripts/project-register.sh). Complete the normal repository onboarding checks before resuming. A setup request never starts a build.
- **Activation.** The request binds the actor, exact proposal, prior revision, inventory, observed policy and evidence. A preview expires in 15 minutes. The host checks again before acting, publishes through the existing activation lock and refreshes OAuth admission in a separate unit. Only a confirmed proxy health check completes the request. The private receipt under `project-setup/` records steps, review identity, actor, time, policy and resulting revision. The map records the same `setup/` review ID. Preserve this directory with the private data, map history and admin secret.

## Recover and roll back

After a lost reply, reload status before doing anything else. **Retry** reconciles the recorded operation. A timeout after generation allows only a lookup of the original repository. The host verifies its marker, owner, private visibility, ID and expected tree. A collision, ambiguous history or another map revision stops the operation. Do not delete or replace a repository. Check the pending request, permissions and default branch with the responsible owner. If the inventory already changed, leave the resource paused while resolving the discrepancy.

A failed admission switch attempts to restore the previous proxy. An already published map stays active. Check access as the lead and consultant and retry the admission step. If the proxy remains inaccessible, an operator can restore it from the reviewed active map with `sudo factory-admin install`.

For a downgrade, stop new requests, reconcile outstanding receipts, back up private state, remove the optional setup configuration and refresh admission. Roll back runner and admin together. Use the existing [reviewed workspace rollback](workspace-map.md) for grant changes. Check eligibility again, including unrelated work. Preserve projects, repositories, PRs, history and pauses. Rolling back software cannot undo a GitHub write or restore a previous policy signature.
