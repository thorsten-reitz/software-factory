# Review the infrastructure behind a deployment

[Issue #302](https://github.com/thorsten-reitz/software-factory/issues/302) treats the model, runtime, tools and their downstream services as one disclosure decision. An operator must review every service handling the request, selected content, output or operational data. Use the [closed evidence format](../runner/deployment-facts.ts) only on the trusted host. The examples here are synthetic and make no claims about a provider or contract.

Follow the [eligibility rollout and rollback procedure](deployment-eligibility.md) to apply these reviews alongside the existing project and source policies.

## Choose the controls independently

| Profile | Required for every reachable service |
| --- | --- |
| `strict-eu/v1` | The operator is established in the EU and all processing is in the EU. This conservative profile also requires all storage, applicable jurisdictions and operational access to be in the EU. |
| `self-hosted/v1` | Hosting is reviewed as `self` and the reviewed operator matches the self-operator approved by policy. Geography alone never establishes control. |
| Both | Every service satisfies both tests. |
| Explicit restrictions alone | The exact target needs complete, approved evidence and must meet the applicable restrictions. |

Version 1 fixes its [EU membership set](https://european-union.europa.eu/principles-countries-history/eu-countries_en) and uses uppercase [ISO 3166-1 alpha-2 codes](https://www.iso.org/iso-3166-country-codes.html). A change to the country sets or meaning of either rule needs a reviewed profile version. Switzerland (`CH`) can qualify for Self-hosted alone. A German region with a US operator fails Strict EU, as does a German operator with US processing. A self-hosted runtime relying on an external hosted tool fails Self-hosted even when the model runs locally.

## Assemble one record per exact target

Use `version: 1`, `target`, `selfOperator` and `services`. The rules must independently approve the self-operator's identity for Self-hosted. Use opaque aliases for identities, services and evidence. Keep raw files, contracts, keys, endpoints, user content and operational details out of browser responses and diagnostics.

1. Bind the observed `deploymentId`, `registration`, `provider`, `model`, `runtime`, `account`, `accountRevision`, `destination`, `audience`, `operation` and complete `tools` list. The registration and account revision are lowercase SHA-256 references. An operation is `ask`, `edit` or `engineering`. An inference approval does not authorise a coding runtime.
2. Where the [active preset](model-deployments.md) declares `operator` and `locations`, include both. They must match the model service's independently reviewed operator ID and full processing country set. A placeholder such as `unspecified` cannot prove geography.
3. Include a service with `kind` of `model` and `id` matching the destination, one `runtime` matching the runtime alias and one `tool` for each tool alias. Give each service its own ID. Include a `dependency` for every additional onward destination, recursively. A model call, a tool and a logging service can use the same reviewed downstream dependency.
4. Review each field below separately for each service. A missing service, repeated ID, wrong role, cycle, unreachable service, missing or expired review, rejected evidence or unknown country holds the route. The inventory is a reviewed assertion about actual routing. Reconcile it against the approved adapter and infrastructure whenever they change.

| Field | Reviewed value |
| --- | --- |
| `processing` | Nonempty list of all processing countries, including fallback regions. |
| `storage` | Countries holding retained data, backups and caches. An empty list explicitly attests to no storage. |
| `operator` | Object with the operating entity's `id` and country of establishment in `country`. |
| `jurisdiction` | Nonempty list of relevant jurisdictions. |
| `access` | Countries from which operators and support staff can access the data. An empty list requires a review of the absence of access. |
| `hosting` | `self` or `hosted`, based on verified operational responsibility. |
| `retentionDays` | Nonnegative whole days. Review the maximum retention period, including temporary copies. |
| `onward` | Object containing four lists of dependency IDs, `services`, `subprocessors`, `logs` and `telemetry`. Provide each list even if empty. |

Each field wraps its value in a review object like the following deliberately expired example. Use distinct `evidence` references for independent findings within one record, a reviewer alias, positive integer revision and Unix milliseconds. The start is inclusive and expiry exclusive. Only an explicit approval counts.

```json
{
  "value": ["DE"],
  "evidence": "synthetic-processing-01",
  "reviewer": "offline-reviewer",
  "revision": 1,
  "reviewedAt": 1000,
  "expiresAt": 2000,
  "approved": true
}
```

## Check the decision offline

Run `node --test runner/deployment-facts.test.ts` with Node 24. The [matrix](../runner/deployment-facts.test.ts) exercises the same geographic and operational cases on Ask, Edit and a coding tool's downstream subprocessor. The [fixture](../runner/deployment-facts-fixture.ts) constructs complete synthetic records for these tests. Never install its generated approvals as operational evidence.

Infrastructure eligibility grants no project access, source release, spending authority or tool execution. Preserve the [FOSS input limits](foss-assistance.md) and obtain separate managed-source authorisation before any broader use.
