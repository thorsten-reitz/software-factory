# Review a coding deployment

[Issue #302](https://github.com/thorsten-reitz/software-factory/issues/302) adds an independent engineering decision to the [handover](supervised-handover.md), [pickup](supervised-pickup.md) and [checkout](supervised-checkout.md). Only the existing test and staging recording receivers are supported. A Workbench choice, contributor key or accepted draft grants no coding, billing or publication authority.

## Prepare the private registration

Before [activating the repository](supervised-operations.md), populate the trusted registration's `coding` field with the reviewed recording route (`recording.provider`, `model`, `destination`, `audience`, `revision`), synthetic `account` alias and lowercase SHA-256 `accountRevision`. Keep these on the host. Never accept them from a request, issue or job.

Use [engineeringTarget(registration)](../runner/engineering-eligibility.ts) to derive the exact target for the [deployment facts](deployment-facts.md). The installation target identifies the deployment. The registered worker capability identifies the runtime. The operation is `engineering`. The registration digest binds the entire installation, including the recording revision, images, capabilities and credential grant version. Review the model, runtime and every supported tool, including `github-issues`, `github-board`, `github-branch`, `github-pulls` and `isolated-test`. Include their downstream processing, storage, logging and telemetry services. These are synthetic receiver aliases. They make no claim about real services.

Strict EU and Self-hosted apply independently to every service. For example, a self-operated Swiss log collector can pass Self-hosted alone and blocks Strict EU. A hosted German collector operated in the EU can pass Strict EU alone and blocks Self-hosted. Both restrictions together require every service to satisfy both.

## Verify each decision

1. At handover, verify the specification and the complete provenance of the outgoing issue. The host checks every linked project, the specification work item, contributing file identifiers and inherited source rules. It binds the decision into the preview and repeats it after reservation, immediately before publication. The browser receives an opaque confirmation or a held reason. Legacy cannot establish its dependencies and remains held where restrictions can apply.
2. Once an issue exists, review the phase using `engineeringEligibility(cfg, issueScope(map, revision, repo, number), registration)`. Require `allowed` and bind its `revision` to `PickupPlan.decision.eligibility`. Repeated signals, claims and restarts recheck the issue and original handover.
3. For the checkout, repeat that review with the full file provenance's `refs` and `handling.deploymentRules` as the fourth and fifth arguments. The host checks `policyWorkItem(repo, "file", id)` for each source ID. Bind the result to `CheckoutProfile.eligibility` **before** computing `checkoutRevision(profile)`. Omit either revision only when the corresponding review was allowed without applicable rules. The host reopens the decision on each tool call and checks the actual recording receiver. Evidence changes require fresh review even if the new service would still qualify.

The [FOSS pilot](foss-assistance.md) remains limited to approved public or synthetic inputs with no additional obligations. Keep independent access reviews, provenance, disclosure checks, worker isolation and usage limits. Internal and customer material would require separate managed-source authority for all contributing projects, exact inputs, audience, operation and destination, plus the corresponding controls in a separately reviewed adapter. Neither deployment profile enables that adapter.

## Roll out and recover

Follow the [eligibility rollout](deployment-eligibility.md). Drain jobs before changing registrations or rules. Rehearse on a disposable host with Node 24, local Git and the synthetic fixture.

```sh
node --test runner/engineering-eligibility.test.ts runner/supervised-handover.test.ts runner/supervised-pickup.test.ts runner/supervised-checkout.test.ts
```

On rollback, close intake, keep affected repositories paused and preserve decisions, witnesses, reservations, usage and receipts. Reconcile uncertain effects by observation. Do not replay a claimed call, clear a reservation or reroute to Legacy. Resume only after a compatible host verifies the required evidence and grants. No browser control, provider connection, live account, network test or deployment is needed for this recording check.
