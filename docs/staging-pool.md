# Connect an isolated staging pool

Use the [Linux pool adapter](../runner/staging-pool.ts) on a separate controller. It operates one pre-onboarded pool through a local broker and an independent read-only observer. The installation under test has no access to either endpoint or to controller storage. The pool owner supplies both services and the staging-only credential issuer. The factory ships the client and a [synthetic protocol peer](../runner/staging-pool.test.ts). Without an approved broker and observer, keep real staging pending and use the [local recording](staging-local.md).

## Onboard once

1. Reserve an isolated disposable pool. Restrict the broker to that pool and synthetic data. Deny routes to production, arbitrary egress and writes outside the disposable repository. Give only the broker access to short-lived staging identities. Bind each credential reference to the exact deployment, target, repository, policy and expiry. Keep a separate authority for fencing, revocation and removal even if the run grant expires.
2. Pin the controller worker's Linux identity as the sole allowed client. Check socket peer credentials on both services. Install root-owned directories `/etc/software-factory-staging` and `/run/software-factory-staging` with mode `0750`. Use a dedicated worker group. Install `pool.sock` and `inspect.sock` under the runtime directory as root-owned Unix stream sockets with mode `0660`. The broker and observer must survive candidate restarts. Give the observer independent access to the hypervisor's immutable resource IDs, installed image metadata, CI, credential inventory and private evidence.
3. Register the exact [profile](../runner/staging-contract.ts) independently in the broker and controller. Use `provider` set to `pool`, a `staging-` target and credential reference, an `isolated-` boundary and a `synthetic` fixture or named `synthetic-` variant. Review both manifests and the limits in euro cents, minutes and MiB. The controller, browser and candidate receive no credential values. Publish active profile approvals through the reviewed configuration pipeline in root-owned `/etc/software-factory-staging/pool.json` with mode `0640`. Use exactly one entry per profile, keyed by [fingerprint](../runner/security-action-storage.ts) of the complete validated profile.

```json
{
  "protocol": "factory-staging-pool/v1",
  "profiles": [
    { "profile": "<lowercase SHA-256 of canonical profile JSON>", "mode": "active" }
  ]
}
```

4. Pre-stage the exact baseline and candidate artifacts. Keep them immutable throughout the run. Verify the [supported reader combinations](supervised-compatibility.md), including baseline commits, and the effective job image including any project derivation. Keep a known-clean baseline available for preflight before leasing a slot. A profile revision or artifact change requires fresh independent approval. The operator selects the registered run without making configuration edits.

## Pool contract

The [adapter](../runner/staging-pool-operations.ts) opens a new connection per request. Exchange one UTF-8 JSON line and EOF in each direction. Limit replies to 65,536 bytes and respond within 10 seconds and the command deadline. Long operations acknowledge promptly, record a durable claim and expose `pending` through the observer. A write reply never establishes success.

Both requests carry `protocol`, `profile` (digest), `run` (UUID v4), `owner`, `id`, `step`, `expiresAt` (Unix milliseconds) and a fresh `nonce`. The controller sends no host, script, credential, path or unreviewed manifest. Reads go to `inspect.sock`. Only writes to `pool.sock` add `ifVersion`, the observer's last version digest.

The broker must atomically compare that version against the complete admission and resource state, recheck scope, clock, approval, budget and expiry, enforce [step order](../runner/staging-contract.ts), and reserve the operation ID before any effect. Derive the stable ID from `fingerprint(["staging-operation/v1", owner, step])`. Reject conflicting bindings. Maintain durable ownership and receipts across restarts, including tombstones after removal. Repeated IDs must yield the same operation. Never allocate a replacement because a reply was lost. A fence invalidates earlier versions and prevents late work. Apply an independent expiry fence if the controller disappears.

### Observer replies

- Bind every response to `request`, the fingerprint of the complete received request including nonce, and fresh `observedAt` in Unix milliseconds. Maximum clock skew is 30 seconds. Include the independently observed `deployment` set to `staging`, `target`, `boundary`, `fixture`, `repo`, `synthetic` and `isolated` (both true).
- Supply `slot` as null for a vacant pool or an object with the live `owner`, `run`, `profile` and immutable resource `uid` digest. Supply `allocated` from the original broker claim independently of the live resource. Any mismatch blocks removal. Use `credential` (reference only), `policy`, `allowed`, `fenced` and cumulative `costCents` for ordinary operations.
- Return `status` as `absent` only after ruling out the claim and all effects. Supply a SHA-256 `version` digest for this snapshot. Use `pending` for unresolved work, `failed` for definitive failure, and `confirmed` only with an independently verified private receipt. A confirmed response includes original observation time `at`, `costCents` and immutable SHA-256 `reference`. Keep raw provider replies, tokens, paths, logs and keys out of the response.
- For `installed` and `staged`, return one row per `runner`, `admin` and `job` with resolved OCI image `id`, effective selected digest `selected` and image `labels` for `org.opencontainers.image.version`, `org.opencontainers.image.revision` and `software-factory.report`. For installed services include `running` and the actual container `runningImage`. For the Legacy job include the executed `pickupImage`. A supplied candidate tag or checkout marker cannot establish any of these.
- The [state fields](../runner/staging-contract.ts) are digests of the original protected queue, reservations, reports, sessions, approvals, grants and independent witness, plus integer pickup counts. Preserve stable sort order when sampling them. Exclude the separately counted synthetic Legacy attempt from the protected state comparison.

| Step | Broker operation and independent evidence |
| --- | --- |
| preflight, provision | Before both commands verify baseline `installed`, candidate `staged`, `storageMiB`, `estimatedCents`, `recovery` and successful `ci` rows with each required name, result, exact candidate commit and original reference. Provision the isolated slot with representative fixtures. Return baseline inventory and initial `state`. |
| hold, drain, backup | Close intake and verify `held`. Resample state at hold and drain. Confirm `drained` before capturing the [encrypted backup](supervised-operations.md). Report `backup` digest and `backupSequence`. |
| upgrade, restart, observe | Install only the reviewed candidate by immutable digest under hold. Restart both services. Record candidate inventory and hold at restart and observation. Observe the retained state. |
| restore | Restore into a separate held location with no promotion path. Report `held`, `promoted` false, `restored` digest, `backupSequence`, state, and zero `running`, `unknown`, `pruned` counts. |
| rollback, legacy | Retain latest records. Confirm independent pause and policy denial for every protected repository before switching back and after restart. Return `paused`, `denied`, baseline inventory and state at both steps. Verify exactly one eligible Legacy pickup and zero protected pickups. |
| fence, revoke, remove | Confirm `fenced`, revoke temporary credentials and confirm `revoked`. Require both plus zero `inflight` operations before ownership-checked removal. Confirm `removed` and a vacant slot. Reconcile safe absence even when provisioning failed. |

## Recovery and verification

Set a withdrawn profile to `retiring` in both registries. Keep its original binding until fencing, revocation, reconciliation and removal are verified. Resolve uncertain work against the original operation and owner. Never repair a missing receipt by submitting a second job. If identity, outstanding effects or costs cannot be reconciled, leave the resource fenced, retain the private evidence and route the residual to the pool owner. Retire active runs before rolling back the controller or removing its socket access.

Run `node --test runner/staging-pool.test.ts` with Node 24. Linux additionally exercises actual framing over a private temporary Unix socket. The peer uses synthetic image metadata, claims and receipts. The suite exercises both baseline versions, lost replies, fresh clients, drift, revoked authority and foreign ownership without infrastructure access.

Live acceptance requires separate permission. Record two successive clean runs against the approved pool, interrupt the first provisioning reply, restart the controller and compare operation IDs with the provider's allocation history. Inspect original running component digests, denial checks and recovery evidence. Reconcile every resource, credential, charge and removal against the pool's inventory and billing after each run. Record those results privately, separately from the simulation.
