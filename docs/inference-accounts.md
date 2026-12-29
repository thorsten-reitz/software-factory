# Approve a payer for Workbench inference

Follow the [installation and rollback procedure](inference-rollout.md) before enabling this optional path. A payer approval answers who may spend on a particular [active deployment](model-deployments.md). The [issue profile](workbench-installed-authority.md), current project roles, source checks and tool permissions still apply independently. The GitHub App, the original operator credential and Legacy runtime credentials have separate authority. Keep subscription sign-in in the native runtime.

## Private policy

Review grants with the payer and the owners of every linked project. As root, replace `/etc/software-factory/assistant/inference-accounts.json` atomically with a private regular file, mode 0600. Keep it outside project checkouts, job mounts and the factory data directory. Use at most 512 KiB, 512 grants and 512 entries per list. Use unique IDs and omit duplicate list entries. Unknown fields, secret paths, credentials, invalid entries or duplicate account IDs make the policy unavailable.

This synthetic example is deliberately expired. The two 64-character placeholders must be replaced independently.

```json
{
  "version": 1,
  "personalKeysAllowed": ["off-engine", "off-portal"],
  "accounts": [{
    "id": "off-engine-personal-1",
    "label": "My OFF key",
    "owner": { "kind": "personal", "id": "off-contributor" },
    "version": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "repo": "off-demo/shared",
    "projects": ["off-engine", "off-portal"],
    "members": ["off-contributor"],
    "mandates": [],
    "deploymentId": "off-pilot",
    "registration": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "deployment": "staging",
    "target": "off-east",
    "provider": "anthropic",
    "model": "claude-haiku-5-5",
    "destination": "anthropic-messages",
    "audience": "engine-team",
    "validFrom": 1,
    "expiresAt": 2,
    "revoked": false,
    "exhausted": false
  }]
}
```

| Fields | Review |
| --- | --- |
| `id`, `label` | Assign a distinct billing grant ID and a clear, safe label. Never recycle a withdrawn ID for another payer. Use up to 80 characters for the label, starting with a letter or digit. |
| `owner`, `version` | Pin the [credential owner and opaque Infisical version](inference-vault.md). The version comes from service metadata. Do not compute a digest of the key. |
| `repo`, `projects` | Use the configured repository spelling and its complete current project set. Use separate grants for other repositories. |
| `deploymentId`, `registration` and receiver fields | Copy the exact ID and base catalogue revision from the active registration, together with its environment, target, provider, model and model route. Only direct Anthropic Messages is available. Review the account-specific registration in the issue profile. |
| `validFrom`, `expiresAt` | Use Unix milliseconds. Start is inclusive and expiry is exclusive. The earlier of the applicable grant, work and mandate deadlines wins. Session limits may stop work sooner. |
| `revoked`, `exhausted` | Either flag holds the next check. A later service rejection, removed key or version mismatch also holds dispatch. Reconcile provider usage before approving more spending. |

## Who can use a grant

**Personal.** Use the authenticated owner's lowercase GitHub login as the owner ID and sole member. Leave `mandates` empty. Every linked project must appear in `personalKeysAllowed`. Remove a project from this list to prohibit personal funding for all work involving it. An empty list prohibits personal funding everywhere. The owner must approve each submission with the displayed payer, scope and limits. Assignment, a label, handover or a previous approval cannot select a personal key.

**Project or organisation.** Use `owner.kind` of `project` or `organisation` with the reviewed shared credential ID. List allowed lowercase logins in `members`. Each contributor must still have write access across the repository's projects and be eligible to use the installed assistant. Operator status alone confers no spending permission.

**Unattended.** An empty `members` list allows no human submissions. An empty `mandates` list allows no jobs. For a shared account the [resolver](../runner/inference-accounts.ts) requires both a unique, live [mandate](agent-mandates.md) for the observed service and trigger and the exact `fingerprint(mandate)` in `mandates`. This is the same complete canonical grant digest used by the action checks. The job must match the installation, session, repository, complete project set, model operation, provider/model, destination and audience. A changed mandate needs a new review. The installed Workbench credential channel rejects jobs. These checks alone cannot activate unattended model calls.

## Recheck and recovery

The trusted host binds each submission to the authenticated actor or service, workspace revision, exact issue and saved revision, task, session, limits, payer and receiver. The [resolver tests](../runner/inference-accounts.test.ts) exercise rechecks across queue delays, restarts, grant changes and departure. The credential service checks current authority again when resolving the pinned version. A rejected reference never selects another payer automatically.

To withdraw permission, revoke the key through the [credential service](inference-credentials.md) or withdraw the relevant grant. Remove departing users from the live workspace and all grants. After a rotation, obtain the new version, review the updated policy and registration, and submit again. Preserve prior receipts. A withdrawal cannot recall a request already sent.
