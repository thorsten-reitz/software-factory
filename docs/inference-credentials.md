# Manage a personal Anthropic API key

From **Preferences** in the workspace, open **Manage my Anthropic API key** in a new tab. Within a work item, choose **My account** first. Check the GitHub login shown before entering anything. The credential service accepts current project members with at least one non-auditor role. Operator access alone grants no personal key access.

1. **Add key** stores an Anthropic API key in [Infisical](inference-vault.md) under your authenticated login. Keep Claude subscription sign-in in the native runtime. The form clears the entry on submission and page exit. Secret drafts deliberately do not survive a refresh.
2. **Validate key** checks the format, accessibility and current version in Infisical. It makes no model request and cannot establish remaining balance or provider acceptance.
3. Share only the opaque **Version for account setup** with the operator reviewing the [billing policy](inference-accounts.md). Each linked project must allow personal use. Saving a key grants no spending permission. In Workbench, review the payer, task and limits and opt in for each submission.
4. **Replace key** invalidates the previous version. Seek fresh approval for the new version before resubmitting. **Revoke key** requires confirmation and removes the key from Software Factory. Revoke the old key separately at Anthropic. A call already sent can still incur charges.

If a reply is lost, the page checks the request ID before offering a retry. **Check again** reads current state without sending a secret. A second device may have changed the version. Review the displayed state before entering a key again. A held or unavailable record stays blocked pending reconciliation. If your login or permissions changed, return through the workspace. After departure an operator should withdraw the grant, and the owner can revoke the key directly at Anthropic.

The service records a local withdrawal before contacting Infisical. If the vault is offline or rejects the deletion, that version remains blocked across restarts. Check again and retry revocation to finish removing it. If delivery is uncertain, reconcile the pending operation first.

## Service and proxy

Use the [rollout and rollback plan](inference-rollout.md) for a separately approved installation. The default is off. The service runs on the trusted factory host, with a private state directory and two separate Unix sockets.

- Caddy reserves `/credentials/*`. When enabled it removes client identity headers, verifies the session through oauth2-proxy at `/oauth2/auth` and copies only the authenticated user as `X-Forwarded-User`. Its auth subrequest uses GET. Caddy strips the cookie and Authorization before passing the original request to the dedicated service. Admin supplies only a settings link and never handles this route.
- The browser uses `GET /credentials/` for a page with a fresh script nonce and `POST /credentials/status` or `POST /credentials/manage` for bounded JSON. Both require the same HTTPS origin and a service token bound to the actor and workspace revision. Keep body logging, tracing, debugging and caches off at every proxy. Do not put untrusted scripts or service workers on this origin.
- The service creates `web.sock` in the root-owned `/etc/software-factory/sites.d/credentials` directory (0700). The existing `sf-caddy` read-only mount sees that directory at `/etc/caddy/sites.d/credentials`. Only the trusted proxy and root should have access. The private assistant channel uses `/run/software-factory-inference/dispatch.sock` outside the mount. Neither service publishes a credential TCP port.

## Operator handoff

1. Provision the [dedicated vault identity](inference-vault.md) and `inference-infisical` encrypted credential. Keep `/etc/software-factory/inference` root-owned 0700 and `infisical.json` inside it 0600. The service keeps its private operation history under `/var/lib/software-factory-inference`. Keep the vault bootstrap, identity files and channel credential out of the factory data directory, project mounts and backups.
2. For the first installation, generate an independent random channel credential of at least 32 bytes. On the host as root with an existing private systemd encrypted credential store, use the following once. Both units load this same credential. Rotate it only with both units stopped.

   ```bash
   set -o pipefail
   umask 077
   test ! -e /etc/credstore.encrypted/inference-channel &&
     openssl rand 32 | systemd-creds encrypt --name=inference-channel - /etc/credstore.encrypted/inference-channel
   ```

3. Install [the unit](../deploy/software-factory-inference-credentials.service) under `/etc/systemd/system` and [the assistant drop-in](../deploy/workbench-inference-accounts.conf) under `/etc/systemd/system/software-factory-assistant.service.d`. Run `systemctl daemon-reload`. With active workspace membership and HTTPS already configured, set `admin.inferenceCredentials` to the JSON boolean `true` in the root-managed factory config and run `factory-admin install`. This creates the private socket directory and refreshes both proxy configurations. Allow the factory to validate and reload the Caddy site.
4. Run `systemctl enable --now software-factory-inference-credentials` and restart the assistant as described in the rollout plan. Verify access with a signed-in contributor, a denied login and a synthetic test identity before enabling spending. A missing service must fail closed. Never weaken directory permissions or point the route at Admin.
5. To disable, withdraw the billing grants and drain work. Set the flag to `false`, rerun `factory-admin install` and verify `/credentials/*` returns 404 before retiring the unit. Keep this deny rule through any downgrade to protect old tabs. Preserve the operation journal and follow the rollback plan for the assistant drop-in.

## Reproduce the checks

Run `node --test runner/inference-credentials*.test.ts runner/inference-vault.test.ts`. The service tests exercise membership changes, CSRF, malformed requests and response redaction. The Linux proxy fixture renders both Caddy branches. The Linux Chrome fixture uses a loopback test origin and synthetic keys for keyboard and pointer interaction, English and German, light and navy, 200% text size, offline recovery, a missing write reply, stale state and revocation. The vault fixture uses an isolated Infisical double. These tests do not install a unit, contact a live vault or send a model request.
