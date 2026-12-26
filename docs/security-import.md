# Import a private policy release

A host maintainer can stage a reviewed policy dependency from a dedicated private GitHub repository. Keep the ISMS, customer annexes, evidence and signing key with the publisher. Distribute only the scoped profiles, TOMs, assignments and approval statement. **Staging grants no access and activates nothing.** [Project adoption](policy-adoption.md) is a separate decision for every affected project.

This page describes explicit project releases (v1). For the reusable organisation rule, see [experiment releases (v2)](experiment-baselines.md). Both formats use the same trust anchor, approval checks and release chain.

## Configure the host

Start with a reviewed [active workspace map](workspace-map.md). Add a source to the private `/etc/software-factory/config.json`. This fragment uses fictional identifiers and a placeholder public key. Verify the repository ID, initial tag and full commit, issuer, audience and public key independently of the release.

```json
{
  "securityProfiles": { "mode": "foss", "requiredSources": { "example-org": "company-isms" } },
  "policySources": {
    "company-isms": {
      "repo": "example-org/policy-distribution", "repoId": 101,
      "projects": ["alpha"], "issuer": "publisher", "audience": "factory-east",
      "anchor": { "tag": "v1.0.0", "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
      "publicKey": "-----BEGIN PUBLIC KEY-----\n<Ed25519 SPKI>\n-----END PUBLIC KEY-----\n",
      "app": { "appId": 102, "installationId": 103, "slug": "policy-reader", "keyRef": "policy_reader" }
    }
  }
}
```

- Give each source its own GitHub App and installation. Select only the distribution repository and grant Contents read and implicit Metadata read. Each refresh obtains a fresh, single-repository token and checks the installation, effective permissions, repository name, ID and private visibility. Never enrol this repository in the factory or share a job App.
- Use a dedicated Infisical GitHub `keyRef` or replace it with `"keyFile": "/etc/software-factory/policy-reader.pem"` (root-owned, mode 0600). The App key authenticates the reader. The Ed25519 public key verifies the publisher.
- Factory owner sign-off defaults to requiring a person distinct from the opaque author. Until the identity integration exists, strict projects can inspect the comparison and cannot sign. See [reviewed project exemptions](policy-adoption.md#configure-owner-sign-off) before rollout.
- Assign a project to at most one source. Configure [required sources](security-policy.md) separately to enforce the mapping even in FOSS or Off mode. With no `policySources` the runner makes no policy pulls.

## Publish a dependency from the private approval process

1. Commit UTF-8 `policy.json` at the repository root. The required fields are `format` = `factory-policy/v1`, `catalogues` (an array of v1 `proposal` documents) and `plan` (the [pinned composition plan](security-catalogue.md#inputs-for-the-host)). Increment changed TOM and profile revisions. Use the complete project, offering and work-item assignments. Keep the payload within 4 MiB and the combined project and work-item count within 128. The optional [reviewed display wording](workspace-security.md#publish-reviewed-wording) also belongs in these bytes. Upgrade all readers before publishing it.
2. Construct the [release manifest](../runner/security-manifest.ts) below. Substitute the exact lowercase commit and SHA-256 of the **committed bytes**, including whitespace. Use UTC epoch milliseconds, distinct opaque author and reviewer IDs, and the precise approved project set. Approval must precede or coincide with issuance. Both expiries must follow issuance and the effective time. Match the current workspace revision and every linked offering and repository. Supply `coverage.mandatoryBaseline` as an organisation profile pin when required. Use a shared `compatibility` identifier only for compatible revisions.

```json
{
  "format": "factory-policy-release/v1", "source": "company-isms",
  "issuer": "publisher", "audience": "factory-east",
  "repo": "example-org/policy-distribution", "repoId": 101,
  "tag": "v1.0.0", "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "issuedAt": 1800000000000, "notices": [],
  "bundle": {
    "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "coverage": {
      "bindingRevision": "map-1", "compatibility": "series-1",
      "targets": [{ "project": "alpha", "offerings": ["north"], "repositories": ["example-org/app"] }]
    },
    "effectiveAt": 1800000000000, "expiresAt": 1810000000000,
    "approval": {
      "author": "author-1", "reviewer": "reviewer-2", "projects": ["alpha"],
      "approvedAt": 1799999999000, "expiresAt": 1810000000000
    }
  }
}
```

3. For every subsequent release use a new commit, increasing `vX.Y.Z` and nondecreasing `issuedAt`. Add `previous` with the preceding `tag`, `commit` and `digest` (lowercase SHA-256 of its canonical manifest). Keep all predecessors available. For a mandatory update or withdrawal add a notice such as `{"type":"withdraw","project":"alpha","revision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","action":"send","effectiveAt":1800000010000}`. Omit `action` or `repo` to cover all. Use `require` with the replacement commit to set a deadline. A notice-only release omits `bundle`.
4. After independent approval, sign the canonical UTF-8 manifest with Ed25519. In the private publisher, given the parsed `manifest` and authorised `privateKey`, use the factory helper as follows.

```js
import { sign } from "node:crypto";
import { canonicalJSON } from "./runner/security-catalogue.ts";

const bytes = Buffer.from(canonicalJSON(manifest), "utf8");
const signature = sign(null, bytes, privateKey).toString("base64url");
const body = JSON.stringify({ manifest, signature });
```

5. Tag that commit and publish a stable GitHub Release with exactly `body` as the release description. Disable generated notes. Set this release as latest. The reader starts at GitHub's latest published release, resolves lightweight or annotated tags to exact commits, verifies the signature and walks signed predecessors back to the last trusted release or initial anchor. It fetches only `policy.json` at a full commit SHA. Drafts, prereleases, changed pins and broken chains fail verification.

## Refresh and inspect

The runner checks configured sources on the hourly release cadence. For an immediate check, use the same locked command as root. Replace the example commit with a full commit returned by `list`.

```sh
sudo factory-admin policy refresh
sudo factory-admin policy list company-isms
sudo factory-admin policy inspect company-isms aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
```

`refresh` reports staged and pending payload counts and failed sources. Investigate nonzero counts for pending or failed imports. `list` returns locally verified candidates matching the current map. `inspect` adds coverage. The digest identifies the signed manifest. Scheduled, verified and expired describe time validity only. List and inspect work offline. Keep output private.

## Outages, recovery and rollback

- **Outage or interrupted refresh.** The host rechecks the signed journal and selected payload locally. It can use an independently adopted pin only while bindings still match and both bundle and approval remain valid. A verified notice survives even a failed payload download. New notices cannot arrive while offline. Refresh after reconnection and verify the latest digest independently. A retry can recover a missing staged file by its signed commit. A missing required revision keeps affected actions on hold.
- **Recovery.** Back up the private source settings, active map and complete `dataDir/policy-cache` separately under host controls. Restore a consistent, trusted copy with root-only permissions (directories 0700, files 0600). Compare the journal head with the publisher, refresh and inspect before resuming. Never delete history to bypass a rejected revision. Publish corrections as new releases.
- **Credential rotation.** Replace the GitHub App key in the secret store or root-only file. Refresh, check the expected pin and revoke the old key. For compromise revoke immediately. Changing the publisher public key invalidates historical signatures. That requires a separately reviewed trust migration.
- **Rollback.** Stop the poller before reverting the importer. Preserve required mappings, cache, signed notices and owner decisions. Keep affected work on hold if the previous code cannot honour them. Verify the previous host configuration and checks before resuming. Never move a release tag backwards.

## Verification and [shared checks](https://github.com/thorsten-reitz/software-factory/issues/130)

Run from the checkout with Node.js 24. Tests use synthetic releases and ephemeral keys. The shell guard also needs Bash and jq.

```sh
node --test runner/security-source.test.ts runner/security-release.test.ts runner/security-payload.test.ts runner/security-import.test.ts
```

- **D1 Interaction** covers the local CLI directly. There is no browser surface or HTTP endpoint to test.
- **D2 Resilience** covers repeat refresh, outages and recovery in the [import tests](../runner/security-import.test.ts).
- **D3 Authority** covers [source isolation](../runner/security-source.test.ts), [read-only credentials](../runner/security-release.test.ts) and workspace access across every linked project.
- **D4 Evidence** uses signed manifests, payload hashes and [binding checks](../runner/security-payload.test.ts). Import issues no execution receipt because it runs no project action.
- **D5 Compatibility** compares offline resolution with the existing [PROJ-19 resolver](security-policy.md) using identical inputs and simulated adoption.
- **D6 Completion** requires a successful refresh, matching inspected coverage and digest, and a second unchanged refresh staging zero new payloads. No rollout or activation is part of import.
