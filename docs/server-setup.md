# Set up Software Factory on your own server

This guide takes you from a fresh server to the first pull request the Factory builds for you. Allow about 30–45 minutes, including installation time.

You need Ubuntu 24.04 with at least 2 vCPUs and 8 GB RAM, a Claude subscription or Anthropic API key, and a GitHub account. Install Git, the GitHub CLI (`gh`) and [Claude Code](https://code.claude.com) on your workstation.

Recovering an existing installation or changing domains? Follow [Recover or move a factory](#6e-recover-or-move-a-factory) before starting any services.

## 1. Prepare the server

Use a VPS or your own Ubuntu server. The job image provides Claude Code for agents. For HTTPS previews and the admin page, give the server a public IP address and use a domain whose DNS records you can edit.

## 2. Connect to the server

Find the server's IP address in your provider's console. From your workstation, connect over SSH:

```bash
ssh root@SERVER_IP
```

On the first connection, verify the host key fingerprint against your provider's console. A browser terminal from your provider also works. Run steps 3 through 6 on the server in a root shell. If you connect as another user, use `sudo -i` and leave the root shell with `exit`.

## 3. Install the Factory

Replace `FACTORY_REPOSITORY_URL` with the HTTPS or SSH clone URL from the **Code** button in the Factory repository. You can use your own fork, for example if you want improvement runs to open PRs there.

```bash
git clone FACTORY_REPOSITORY_URL /opt/software-factory
cd /opt/software-factory
./setup.sh
```

The script installs Docker, the GitHub CLI and Bun, creates the configuration under `/etc/software-factory/`, prepares the job image and installs the runner as a systemd service. It uses the newest release tag and its registry image. If the repository has no release, it uses `main` and builds locally. When the release image cannot be pulled, it builds the image locally. Use `./setup.sh --main` to install from `main` explicitly. You can rerun the script to finish an incomplete setup.

## 4. Configure Claude authentication

For a Claude subscription, run `claude setup-token` on your workstation and follow the browser sign-in. Add the resulting token using `CLAUDE_CODE_OAUTH_TOKEN` in `/etc/software-factory/secrets.env` on the server. The runner shares your subscription's usage limits.

For usage-based billing, generate an API key in the [Anthropic Console](https://console.anthropic.com) and use `ANTHROPIC_API_KEY` in that same file. Choose one of these settings.

Edit the file as root using a local editor, keep any existing settings, and verify its mode with `chmod 600 /etc/software-factory/secrets.env`. Paste the credential as a single line after the equals sign. See [Claude Code authentication](https://code.claude.com/docs/en/authentication) and [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance).

## 5. Configure GitHub access

Use a private GitHub App per repository owner. You can migrate one owner at a time. Repositories owned by accounts without an app entry use the legacy server login.

### GitHub Apps and Infisical

#### Set up a GitHub App for the Factory controller

Register one private app under each account that owns repositories the Factory will manage.

1. Open the registration form. For an organization, use your profile menu → **Your organizations** → **Settings** next to the organization → **Developer settings** → **Registered GitHub Apps** → **New GitHub App**. (Personal account: profile menu → **Settings** → **Developer settings** → **GitHub Apps** → **New GitHub App**.) You can also open `https://github.com/organizations/OWNER/settings/apps/new` (personal account: `https://github.com/settings/apps/new`).
2. Fill out the form from top to bottom.

   | Form field or section | What to enter |
   | --- | --- |
   | GitHub App name | Use `factory-controller` if available, or give each owner a distinct name such as `factory-controller-example-org`. GitHub app names are globally unique. |
   | Description | Optional. For example, “Runs Software Factory jobs in selected repositories.” |
   | Homepage URL | Enter the full HTTPS URL of your Factory repository or the GitHub profile of the account that will own the app. |
   | Identifying and authorizing users | Leave **Callback URL** blank. Keep **Expire user authorization tokens** at its default if shown. Leave **Request user authorization (OAuth) during installation** and **Enable Device Flow** off. The admin page has its own OAuth App. |
   | Post installation | Leave **Setup URL** blank and **Redirect on update** off. |
   | Webhook | Clear **Active** and leave the webhook URL and secret blank. The Factory polls GitHub, so it needs no webhook event subscriptions. |
   | Permissions | Set the permissions listed below. |
   | Subscribe to events | Leave all events unselected if the section is visible. |
   | Where can this GitHub App be installed? | Select **Only on this account**. |

   Under **Repository permissions**, set these values. Leave **Administration** and other unused permissions at **No access**.

   | Permission | Access |
   | --- | --- |
   | Actions | Read & write |
   | Checks | Read-only |
   | Commit statuses | Read-only |
   | Contents | Read & write |
   | Deployments | Read-only |
   | Environments | Read-only |
   | Issues | Read & write |
   | Metadata | Read-only (automatic) |
   | Pull requests | Read & write |
   | Variables | Read-only |
   | Workflows | Read & write |

   These are the permissions of the controller installation. Keep Issues write for the host, which publishes labels and comments. Individual jobs get [narrower repository tokens](#tokens-per-run). The runner requests Actions write only for builds that may re-run failed CI jobs. If the App has Actions read-only, those runs start with read access and report the refused re-run as a question.

   Under **Organization permissions**, set **Projects** to **Read & write** only if the Factory will manage an organization board. (Personal account: skip Projects for personal repositories.) Leave **Account permissions** at **No access**.

3. Click **Create GitHub App**. On the app's **General** page, record the numeric **App ID** for `appId`. The alphanumeric **Client ID** shown in the registration settings is a separate identifier.
4. With the app settings page open, look in the browser address bar. The last segment of `https://github.com/organizations/OWNER/settings/apps/factory-controller-example-org` is the app slug (personal account: `https://github.com/settings/apps/factory-controller-example-user`). Use your actual last segment as `slug`. There is no form field called `APP_SLUG`. If the address has an extra section such as `/permissions`, take the segment immediately after `/settings/apps/`.
5. In the app sidebar, open **Credentials → Key pairs → New key**. If the settings page displays **Private keys** under **General**, use **Generate a private key** there. GitHub downloads the signing key as a PEM file. Keep it for the [Infisical or local-key configuration](#set-up-infisical-and-the-host-credential).
6. In the app sidebar, open **Install App** and click **Install** next to the owning organization (personal account: next to your username). Select **Only select repositories**, choose the repositories, and click **Install** again to confirm. Include the improvement PR repository and any release or pipelines repository under that owner if the Factory should use this app to access them. Set `"pipelinesRepo": ""` to disable automatic pipeline-version PRs.
7. Find the **installation ID** on the installed app's **Configure** page. In organization settings, go to **Third-party Access → GitHub Apps → Configure** next to the app. (Personal account: **Settings → Applications → Installed GitHub Apps → Configure**.) Copy the number from the browser address bar after `/settings/installations/`. For example, use `201` from `https://github.com/organizations/OWNER/settings/installations/201` (personal account: `https://github.com/settings/installations/201`). This number goes in `installationId` and appears once the app is installed.

If you have the **Client ID** and PEM but cannot locate the numeric IDs or slug, use GitHub's [JWT instructions](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app) to authenticate as the app. Call [`GET /repos/OWNER/REPO/installation`](https://docs.github.com/en/rest/apps/apps#get-a-repository-installation-for-the-authenticated-app) for one of the selected repositories. Its response contains all three values:

| Response field | Factory setting |
| --- | --- |
| `app_id` | `appId` |
| `app_slug` | `slug` |
| `id` | `installationId` |

For an optional organization board, create it in GitHub and configure it using `project`. The Factory synchronizes cards belonging to the board's owner in App mode. Leave the controller app out of branch-ruleset bypass lists.

See GitHub's [registration form guide](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app), [key management guide](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps), [installation guide](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app), [installed app settings](https://docs.github.com/en/apps/using-github-apps/reviewing-and-modifying-installed-github-apps) and [permissions reference](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps).

#### Set up Infisical and the host credential

##### 1. Store the GitHub App keys in Infisical

Create or open a **Secrets Management** project called `software-factory` dedicated to the controller's signing keys. In the project's **Settings**, copy the **Project ID** for `infisical.projectId`. Open **Secrets** and select **Production** (environment slug `prod`). This is where the controller reads its keys. It does not require a GitHub deployment environment.

At the root of that environment, create one folder per GitHub owner. Enter a single name without slashes. The leading slash belongs only in the path in `config.json`.

| GitHub owner | Folder name in Infisical | Path in the Factory configuration |
| --- | --- | --- |
| `example-org-a` | `github_example-org-a` | `/github_example-org-a` |
| `example-org-b` | `github_example-org-b` | `/github_example-org-b` |

Open each folder, add a secret named `APP_PRIVATE_KEY` and paste the corresponding PEM as a multiline value, including the BEGIN and END lines. Save it in `prod`. For a personal account, follow the same steps with `github_example-user` if you use Infisical. The example below uses a local file for that account.

##### 2. Give the controller read access

Use one [project machine identity](https://infisical.com/docs/documentation/platform/identities/machine-identities) for all the GitHub owners served by this controller. A project identity can access only its own Infisical project. You can complete this setup entirely within the project.

**Before granting access**, check that the controller may read every secret in this project, including anything added later in other folders or environments. If the project also holds unrelated credentials, use a dedicated project for the signing keys or follow the shared-project instructions below.

1. In `software-factory`, open **Access Control → Machine Identities**. In **Project Machine Identities**, open `factory-github` if it already exists. Otherwise, select **Add Machine Identity to Project**, choose to create a new project identity, enter `factory-github` and select **Viewer** as the project role.
2. Open `factory-github` and check **Details → Managed by**. For a project identity this says **Project**. There is no organization role to configure. Under **Project Roles**, expect a single **Viewer** row with **Permanent** duration for ongoing access. Use **Edit Roles** if needed. Leave **Folder Access** empty. If the card says folder access controls are unavailable on your plan, you can continue without upgrading.
3. Under **Authentication**, open **Universal Auth**. If it is missing, select **Add Auth Method → Universal Auth** and complete the setup. Copy the **Client ID** from Universal Auth. The **ID** in the Details card identifies the machine identity. The server needs the Universal Auth client ID.
4. If you already saved the matching **Client Secret**, continue to [save the credentials on the server](#3-save-the-infisical-credentials-on-the-server). Otherwise, select **Add Client Secret**, enter a description such as `Factory controller host` and create it. Copy the secret immediately. The runner logs in repeatedly, so avoid a single-use limit. If you set an expiry, schedule rotation before that date.

**Check the result.** The project list should show `factory-github` with **Project Role** set to **Viewer** and **Managed by** set to **Project**. **Last Logged In** can be blank until the first successful login. After saving the credentials and configuring the owner mappings, run the repository check in step 3 to verify access.

**Already using an organization identity?** You can keep it. If it is missing from the project, use **Add Machine Identity to Project → Assign Existing** and select the existing identity. For a dedicated signing-key project, use **Viewer** in the project and **No Access** at organization level. Use the credentials from that same identity.

**Alternative for a shared project with [folder-level access controls](https://infisical.com/docs/documentation/platform/access-controls/folder-rbac)** (paid feature)

1. Create or open the project identity as above. Choose **No Access** as the only project role instead of **Viewer**. Configure Universal Auth as above.
2. Open **Secrets → Production** and enter the first signing-key folder, for example `github_example-org-a`. Select **Manage Access** at the right of the folder path.
3. In **Manage Permissions**, search for `factory-github` or expand **No Access**. Select **Grant Access → Read**. Changes save automatically. **List** alone hides the key value. Leave subfolders out when the key is directly in this folder.
4. Repeat for each signing-key folder the controller needs. Leave other folders unassigned. A folder grant overrides the project role inside that folder only. Giving the identity **Viewer** at project level would still allow it to read other folders by default.

If folder controls are unavailable, use the dedicated project described above.

See [Universal Auth](https://infisical.com/docs/documentation/platform/identities/universal-auth) and [Infisical roles](https://infisical.com/docs/documentation/platform/access-controls/role-based-access-controls).

##### 3. Save the Infisical credentials on the server

Run these commands in an interactive root Bash shell on the Factory server after `setup.sh` has installed Bun. Create the private directory first.

```bash
install -d -o root -g root -m 0700 /etc/software-factory/credentials
cd /etc/software-factory/credentials
```

Paste the entire block below, then enter the two **Infisical** values when prompted. The secret stays hidden. The command writes `infisical-github.json` with the fields `clientId` and `clientSecret` and refuses to overwrite an existing file.

```bash
(
  set -e
  umask 077
  cd /etc/software-factory/credentials
  read -r -p 'Infisical Client ID: ' client_id </dev/tty
  read -r -s -p 'Infisical Client Secret: ' client_secret </dev/tty
  printf '\n'
  printf '%s\n' "$client_id" "$client_secret" | /root/.bun/bin/bun -e '
    const [clientId, clientSecret] = require("node:fs").readFileSync(0, "utf8").split("\n")
    if (!clientId || !clientSecret) throw new Error("Both values are required")
    require("node:fs").writeFileSync("infisical-github.json",
      JSON.stringify({clientId, clientSecret}), {flag: "wx", mode: 0o600})
  '
)
```

Check ownership, permissions and JSON contents without printing either value. Expect `root:root 700` for the directory, `root:root 600` for the file and `true` for the JSON check.

```bash
stat -c '%U:%G %a %n' /etc/software-factory/credentials{,/infisical-github.json}
jq -e '[.clientId, .clientSecret] | all(type == "string" and length > 0)' \
  /etc/software-factory/credentials/infisical-github.json
cd /opt/software-factory
```

The default services and host CLI can now read this file. After configuring the [owner mappings](#configure-owner-mappings), run `bun run runner/github-cli.ts OWNER/REPO` from the Factory directory with an installed repository. Success prints its full name.

**Optional systemd configuration.** To have systemd supply a copy at startup, run `systemctl edit software-factory.service` and add the following lines above the editor's discard marker. Repeat for `software-factory-admin.service` if installed. Restart active services after saving.

```ini
[Service]
LoadCredential=infisical-github.json:/etc/software-factory/credentials/infisical-github.json
```

Keep the source file for the host CLI and temporary admin unit used during repository attachment.

**[Optional encrypted R2 backups](remote-backups.md).** Omit `references.backup` below unless you also configure backups. Give a separate `factory-backup` identity read access only to `/backup` (folder name `backup`) and supply only `infisical-backup.json` to the backup service. With project-wide roles, use a separate backup project and configuration. Target projects keep their own deployment credentials.

#### Configure owner mappings

Merge the fields below into `/etc/software-factory/config.json`. Replace the owner names, slugs, numeric IDs and reference names with your own values. The two organization examples use Infisical. The personal account example uses a local PEM, which must be a root-owned file under `/etc/software-factory/` with mode `0600`. Configure exactly one of `keyRef` and `keyFile` for each owner.

```json
{
  "githubApps": {
    "example-org-a": {
      "appId": 101,
      "installationId": 201,
      "slug": "factory-controller-example-org-a",
      "keyRef": "org-a-app",
      "reviewFallback": "example-reviewer"
    },
    "example-org-b": {
      "appId": 102,
      "installationId": 202,
      "slug": "factory-controller-example-org-b",
      "keyRef": "org-b-app",
      "reviewFallback": "example-reviewer"
    },
    "example-user": {
      "appId": 103,
      "installationId": 203,
      "slug": "factory-controller-example-user",
      "keyFile": "/etc/software-factory/github-personal.pem"
    }
  },
  "infisical": {
    "url": "https://infisical.example.com",
    "projectId": "INFISICAL_PROJECT_ID",
    "environment": "prod",
    "references": {
      "github": {
        "org-a-app": { "path": "/github_example-org-a", "name": "APP_PRIVATE_KEY" },
        "org-b-app": { "path": "/github_example-org-b", "name": "APP_PRIVATE_KEY" }
      },
      "backup": {
        "r2-access-key-id": { "path": "/backup", "name": "R2_ACCESS_KEY_ID" },
        "r2-secret-access-key": { "path": "/backup", "name": "R2_SECRET_ACCESS_KEY" }
      }
    }
  },
  "allowedUsers": ["example-operator"]
}
```

Set `url` to `https://app.infisical.com` (US), `https://eu.infisical.com` (EU) or the HTTPS origin of your self-hosted instance. Put everyone authorized to answer issues or request changes in `allowedUsers`. When a PR reaches Review, the runner first tries to request a review from the issue author. Set `reviewFallback` for each organization to a human with permission to review. For a personal repository, the default fallback is the owner.

#### Migrate one owner at a time

1. Roll out the runner and its matching job image. For custom job images, rebuild against the app-capable base. Pause the owner's repositories if needed and let active jobs finish.
2. Find the old host login with `gh api user --jq .login` and record the actual UTC cutover time. For that owner's app entry, set `legacyLogin` to the old login and `legacyMarkersBefore` to the timestamp in ISO 8601 format. The runner adds the old login to the effective `allowedUsers` list and recognizes its historical markers from before the cutoff. Once affected issues are complete, remove both migration fields and keep authorized humans explicitly in `allowedUsers`.
3. From the Factory installation directory, run `bun run runner/github-cli.ts OWNER/REPO` for each attached repository under that owner. It prints the repository name after validating app access. Restart the runner and admin service if installed, resume paused repositories, and watch a cycle. Use a test issue to check the bot's comments, commit authorship, PR and review request. Check an issue from before the cutoff as well. The runner logs access problems as `repo:error`. The admin status endpoint shows reference names and the latest repository health.
4. Repeat for the other owners. Keep the legacy login while any repository or enabled feature still depends on it. After migration, run `gh auth logout -h github.com`, remove legacy `GH_TOKEN` and `GITHUB_TOKEN` settings, and revoke any legacy tokens issued exclusively for the Factory. To return one owner to legacy mode, remove that owner's app entry, restore the intended host login, and restart the services. For an app key or installation error, correct that owner's configuration.

#### Rotate credentials and recover a host

- **App signing key.** Generate a second key and replace the value at the existing Infisical secret name, or replace the root-owned PEM atomically at the same path. Run the host CLI check to mint a fresh token, then delete the old key from the GitHub App. The host renews cached tokens within five minutes of expiration and reads the current key when it mints them. Running jobs keep working: the runner renews their tokens before they expire (see below).
- **Universal Auth client secret.** Create a new secret for the same identity. Replace its root-protected JSON file, restart services that use `LoadCredential`, verify access, and revoke the previous secret. Rotate the backup identity independently.
- **Replacement host.** Follow the [recovery procedure](#6e-recover-or-move-a-factory) and verify access owner by owner. Keep bootstrap files, PEMs and API tokens outside the Factory data directory and archives. Audit the date, owner, reference name and outcome.

#### Tokens per run

The runner selects the private App mapped to the repository owner. It mints a separate, single-repository token for each job, using the role, mode and spec determined on the host. Changing the model or reporting another phase cannot change this grant. Metadata read is automatic.

| Run | Contents | Pull requests | Issues | Workflows | Actions | Checks, commit statuses |
| --- | --- | --- | --- | --- | --- | --- |
| Check | read | – | read | – | – | – |
| Build, rework, change request, update | write | write | read | – | read (write for `ci-failed` and `retry`) | read |
| Build of a platform spec | write | write | read | write | as above | read |
| Acceptance | read | read | read | – | – | – |
| Acceptance of a platform spec | read | read | read | – | read | read |
| Improvement run (Factory repository only) | write | write | write | – | – | – |
| Clone for a preview or triage | read | – | – | – | – | – |

The runner loads the spec on the default branch at launch. Check can look up dependencies. Platform acceptance reads the completed CI run as evidence. The host uploads screenshots for read-only jobs. Triage itself receives no GitHub credential.

**Protect the default branch.** Require human review, restrict updates to authorized people and keep the App off all bypass lists. GitHub's [Contents write](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) also covers merging and [Pull requests write](https://docs.github.com/en/rest/issues/comments#create-an-issue-comment) can authorize comments. Removing Issues write from builds narrows the grant but cannot isolate every GitHub operation. The Factory never requests a merge or a bypass.

The token is not in the container's environment. It is a file the runner mounts read-only at `/run/factory/github/token` and replaces before the token expires (GitHub tokens last one hour, runs up to `jobTimeoutMinutes`). The image's `gh` and git credential helper read it on every call. When a run ends, the runner revokes every token it gave that run. The host keeps the token files under `<dataDir>/run-tokens/` while a run is active.

When GitHub refuses a call for lack of rights, the agent asks a question naming the call. The runner logs it once per run as `github:refused`. Check with `journalctl -u software-factory | grep github:refused`. Repositories without an App entry keep using `GH_TOKEN` from `gh auth token` and direct publication by the CLI.

#### Rolling out host publication

1. Rebuild the job image and any custom images based on it. Check the image you will run with `docker image inspect --format '{{ index .Config.Labels "software-factory.report" }}' IMAGE`. Expect `1`. An older runner leaves the new protocol unset, so the new image still publishes directly.
2. Install the matching runner. It requires the image label before starting a new App job and sets `FACTORY_REPORT_PROTOCOL=1` for that attempt. An incompatible image blocks the launch. Rebuild it before retrying. In-flight jobs keep their original publication path and their GitHub access until they end, including jobs started by 0.4.0. A paused session whose GitHub permissions changed needs a fresh retry.
3. On a test issue, check that the board shows the active step, a question appears once and acceptance evidence reaches the correct PR. Verify the read-only grants for check and acceptance in `github:run-token` in the runner log.
4. Before rolling back, stop new starts and let active jobs and pending publications finish on the new runner. `factory-rollout` refuses to install an older version while jobs run, unless you add `--force`. Reverting while an App job still has an unpublished report can strand its evidence. Never rerun the CLI manually to recover a pending comment.

#### Upgrading to supervised calls

No new GitHub App permissions or secrets are needed. Keep `agentExecution` absent for an ordinary legacy installation. A reviewed [mandate](agent-mandates.md) identifies an unattended job and its exact installation. The only supervised adapter currently available records synthetic calls locally. Setting `deployment` to `test` holds legacy jobs on that host. Use a separate test installation.

1. Set `"enforcePolicies": false` and follow [Opt in step by step](security-policy.md#opt-in-step-by-step). An upgrade alone holds no issue, report, preview or requested triage: a host without a map, policy sources and required sources stays **Legacy**. The exception is scheduled improvement (`improve.everyDays`), which stays held until a runtime supports it. Active jobs from 0.4.0 keep running and keep their GitHub access. Drain jobs, triage, improvement and pending reports before you enforce a policy, not for the upgrade itself. Upgrade the runner, admin and report-capable images together.
2. Preserve the private host configuration, workspace map, policy cache and adoption history, `action-events`, `action-position`, `agent-limits`, [action-reviews](action-reviews.md), `execution-runs`, `execution-effects` and the host queue registry together. Verify the current revisions, access and ownership after restore. Keep these records out of session exports. Never reset a claim or remove a restriction to resolve a hold.
   Follow [protected action history](action-history.md) to provision and verify the independent witness outside `dataDir` before using the recording adapter. The top-level `actionHistoryDays` defaults to `0` (indefinite). A positive integer authorizes permanent removal after that many days. See the [route matrix and release checks](protected-route-matrix.md).
3. Check the execution notice for each repository. Eligible FOSS and Off jobs show **Legacy**. **Observed only** marks a repository that a policy would hold where it is not enforced yet. An enforced mandatory policy on any linked project holds the repository, including reports and previews. A restricted session cannot resume through Claude Code. The runner rechecks at host operations and interrupts an ineligible container on its next cycle. If it cannot read the map or a setting, it starts and publishes nothing for the affected repositories and logs `agent:undecided`, but lets active issue and triage containers continue up to their time limit. It does not renew their GitHub access meanwhile. Stops still apply. With an invalid `config.json` the heartbeat also stops, so your monitoring alerts you. An already running legacy agent has independent network access. Drain it before tightening policy.
4. Verify a user-requested dependency triage on an eligible repository. The agent receives no GitHub token. Review scheduled improvement separately. Even a valid mandate cannot make the existing image enforce per-call checks, so a due schedule stays held. Manual improvement reads the whole archive and is available only on an eligible legacy host.
5. Check the [OFF demonstration](security-actions.md), [session limits](agent-limits.md) and [interrupted work](execution-recovery.md). For an interrupted publication, compare the destination with the last confirmed step before starting a fresh review. Keep affected jobs, repositories and schedules disabled during a rollback to a version that cannot enforce their policy.

### Legacy GitHub CLI authentication

For owners without an app mapping, run `gh auth login -s workflow` as root on the server. Choose GitHub.com, HTTPS and browser authentication. For an already authenticated login, use `gh auth refresh -h github.com -s workflow`. The workflow scope lets the Factory update files under `.github/workflows/`.

GitHub Projects is optional in both modes. Issue status is available in labels and on the admin page. With legacy authentication, use `gh auth refresh -h github.com -s project` to grant board access. Set `project` to `{"owner":"OWNER","number":1}` for an existing board or create one when attaching a repository with `./scripts/add-repo.sh OWNER/REPO --new-board`. If the board is unreachable, the runner logs the problem and continues with issue labels.

## 6. Start the Factory

```bash
systemctl restart software-factory
journalctl -u software-factory -f
```

Look for `runner:started` and its `version` and `image.created` fields. A server running behind `origin/main` can log `runner:outdated`; use `factory-rollout --main` on a server that tracks `main`. The admin page shows newer tagged releases. Press Ctrl+C to leave the log view. Until you attach a repository in step 8, the example repository in the configuration can produce `repo:error`.

## 6b. Enable HTTPS previews

Create a DNS A record such as `preview.example.com` pointing to the server. Set `preview.domain` in `/etc/software-factory/config.json` and restart the runner:

```bash
systemctl restart software-factory
curl -sI https://preview.example.com | head -1
```

Caddy obtains the certificate automatically. Open TCP ports 80 and 443 for certificate provisioning and HTTPS. The previews start at port 4001. A direct IP preview uses HTTP and sends its password without TLS.

### Serve other sites from the same host

Save each site block to `/etc/software-factory/sites.d/SERVICE.caddy`, owned by root with mode `0644`. The Factory imports these files when it regenerates its Caddy configuration and validates the result. If custom files fail validation, it logs `caddy:sites-invalid` and keeps preview service running. To reload changes in an already imported file immediately:

```bash
docker exec sf-caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
```

The Factory writes `/etc/software-factory/Caddyfile`. Use `sites.d` for edits. If your site serves the preview hostname itself on port 443, set `preview.domainBlock` to `false` and restart the runner. Preview ports still work.

## 6c. Set up monitoring and alerts

You can enable observability, incident intake and the runner heartbeat independently. Budget about 1.5 GB of RAM for observability. On an 8 GB host, consider setting `maxParallel` to `1` when observability and previews share the host with agent jobs.

### Observability stack

With HTTPS previews configured, point a DNS record such as `grafana.example.com` at the server. Set `observability.domain` to that hostname and run `./setup.sh` from the installation directory. You can also run `factory-obs install` on an existing installation. The installer saves the Grafana admin password and runner read token in `/etc/software-factory/secrets.env`.

Open Grafana and sign in as `admin` using `GRAFANA_ADMIN_PASSWORD` from that file. Create ingestion credentials per project and environment, for example:

```bash
factory-obs ingest-user example-app-staging
```

Save the four values it prints (`OBS_LOGS_URL`, `OBS_METRICS_URL`, `OBS_USER`, `OBS_PASSWORD`) in the target project's environment secrets. The password is shown once. The host uses Grafana Alloy to collect logs and metrics. Its template is `ops/observability/alloy/host.alloy`. Grafana has a project dashboard under **Dashboards → Factory**, with 30 days of retention. See the [observability guide](../ops/observability/README.md) for the stack and commands such as `factory-obs compose ps` and `factory-obs ingest-remove NAME`.

### Turn alerts into issues

1. In healthchecks.io, name checks `PROJECT-ENVIRONMENT`, `PROJECT-ENVIRONMENT-backup` and `PROJECT-ENVIRONMENT-restore-test`, or tag them with the project name.
2. Create a read-only API key under **Settings → API Access**. Store it as `HEALTHCHECKS_API_KEY` in the root-protected `/etc/software-factory/secrets.env`.
3. Set `incidents.enabled` to `true` and map each project name from `.factory/delivery.json` to its repository under `incidents.projects`, for example `{"example-app":"example-org/example-app"}`. You can direct unmapped alerts to `incidents.fallbackRepo`. Restart the runner.

The runner opens one issue labeled `incident` per active alert. On recovery it comments and closes the issue if the source is reachable. If you close it while the alert is active, a new issue opens only after recovery and another alert. You can hand over an incident or a deployment failure by adding `factory` yourself. If an alert recovers during a Factory run, the runner comments and leaves the issue open while work continues.

### Monitor the runner heartbeat

Create a healthchecks.io check such as `factory-runner`. Match its period to `pollSeconds` (one minute by default), add a grace period such as ten minutes, and enable notifications. Set `heartbeatUrl` to the check's private ping URL in `config.json` and restart the runner. It pings after each cycle, including cycles in which an individual repository reports an error.

## 6d. Set up the admin page

The admin page runs as a separate service. It shows runner health, version, active jobs, deployments, issues awaiting action, timelines, and logs. It also supports starting or stopping selected operations. It uses the Caddy installation from [HTTPS previews](#6b-enable-https-previews).

1. Add a DNS A record for a subdomain such as `sf-admin.example.com`. Add AAAA if you serve IPv6. If using Cloudflare DNS, keep the record DNS-only for this setup. Check that `nslookup sf-admin.example.com` returns the server's public address.
2. In GitHub under **Settings → Developer settings → OAuth Apps**, create an OAuth App named **Software Factory Admin**. Set its homepage to `https://sf-admin.example.com` and its redirect or authorization callback URL to `https://sf-admin.example.com/oauth2/callback`. Leave wildcard matching and Device Flow off. Generate a client secret and record the client ID. OAuth2 Proxy uses the token at sign-in and maintains its own session cookie.
3. On the server, run:

   ```bash
   sudo factory-admin configure
   ```

   Enter the hostname, a comma-separated list of GitHub logins, the OAuth client ID and the client secret. The permitted admin-page logins are stored in `admin.users`. A blank secret on a later run keeps the existing one. The command installs the admin service on loopback port 4190, OAuth2 Proxy on loopback port 4180 and the Caddy site.

Open the configured URL and sign in. Use `factory-admin status` to check the services and `journalctl -u software-factory-admin` for `admin:action` and `admin:denied` events.

### Enable the optional workspace

The workspace is off by default. GitHub establishes identity. A reviewed map on the factory host supplies explicit project grants. **Projects** shows the signed-in account’s roles, defaults and active revision. It reads [repository counts and clarification eligibility](workspace-map.md#verify-a-scoped-read) using the existing host GitHub credentials and requires a grant in every linked project. [My Work](workspace-map.md#use-my-work) is the default workspace view. It groups current decisions, waiting work and running jobs across those same repositories. Open a GitHub item to [write a shared Workbench document](workbench-documents.md). Include the document store in protected host backups. Common Context and the separate Recent drafts provider are still pending.

| Access on the host | Opening `/` | Opening `/workspace` |
| --- | --- | --- |
| Operator in `admin.users` only | Console | Access denied |
| Explicit project member only | Redirect to workspace | Workspace |
| Both | Console with workspace link | Workspace with console link |
| Neither | Denied | Denied |

Keep Caddy in front of OAuth2 Proxy. Caddy strips incoming identity headers, OAuth2 Proxy supplies `X-Forwarded-User` and both backend ports stay on loopback. Never expose either port to clients. OAuth2 Proxy admits the combined list at sign-in. The service independently checks each request against the current host configuration. The proxy can refuse an unlisted login before it reaches the service.

Follow [Review and activate a workspace map](workspace-map.md) to validate a private draft, preview gains and losses, activate a reviewed revision and verify access. Set `admin.workspace` to `{ "enabled": true }` only after activation. Run `sudo factory-admin install` to refresh proxy admission. Keep `admin.users` and `allowedUsers` separate.

**Upgrading from the entry-only workspace** requires moving the temporary `admin.workspace.memberships` entries into a reviewed map with matching projects. Inline memberships no longer grant access. Without a readable active map, the workspace is unavailable and the existing operator console remains independent.

**Disable the workspace** by setting `admin.workspace.enabled` to `false` and running `sudo factory-admin install`. The reviewed map stays on disk for the next enablement. No runner restart, change to runner trust or edit to queued requests is needed.

### Find issues and inspect their history

The status bar shows the runner state, agent slots, version and operator controls. Rollout, rollback and restart wait until jobs, including triage, are idle. The interface refreshes every five seconds and keeps your selection, focus, search and drafts. Theme and language preferences are stored in the browser. Collapsed repository groups last for the current page so that repository names stay out of shared browser storage.

The **Waiting for you** cards show open questions, failed or paused work, PRs ready to review, deployment approvals, incidents, outstanding prerequisites, and planned specs ready to hand over. Use search to filter by repository, issue, spec ID, title, status or dependency. The timeline's Planned, Active and Closed filters control its rows. Choose a window from 6 to 144 hours.

Each timeline row shows phases and gates backed by `events.jsonl` and `metrics.jsonl`. A triangle marks a run that starts after a wait. Older records fall back to status changes recorded in GitHub. The selected issue's detail shows who acts next, the evidence for timestamps and applicable roadmap, spec, review, merge, release and deployment events. Release and deployment appear when a commit or explicit reference ties them to the change. **Full history** shows the jobs, their outcomes and the time spent waiting for a human, an agent slot, CI, dependencies or a usage-limit reset. It links to the issue, PR, CI and preview where available.

Use **Statistics**, **System**, **Repos** and **Runner log** for detail. Repository headers show deployment state, pending approvals, health checks, pipeline version and dependency updates where applicable. The statistics view and `factory-stats` share the same calculations for merge lead time, build steps and CI wait time. Compare 7, 14, 30 or 90 days, or equal periods on either side of a date. The server capacity view counts agent memory limits, observability, previews, current deployments, and system overhead. It warns when reserve memory falls below 1 GB or disk use exceeds 85%.

### Act from the board

| Item | Action | Effect |
| --- | --- | --- |
| Question | Answer with an option or free text | Posts an issue comment and resumes work |
| Review | Request a change | Posts an issue comment and continues work on the same PR |
| Failed issue | Retry, optionally with a note | Posts a comment and queues another attempt |
| Incident or failed deployment | Hand over to the Factory | Adds the `factory` label |
| Platform prerequisite | Confirm completion | Comments on the waiting issue |
| Spec ready for handover | Hand over | Opens a labeled issue pointing to the spec |
| Issue [on hold after a move](#release-held-issues) | Release | Removes the hold, the runner continues from the issue's status |

For App repositories, actions and triage require a login in `allowedUsers`. In legacy mode, the host's legacy login also counts. The admin service records the request, and the runner validates and performs it. Stale requests are rejected when the issue has moved on and repeat requests are deduplicated. Board handover skips the local `/to-factory` preflight and still goes through the Factory's normal spec check. Use the GitHub links to merge, grant deployment approvals, close issues or edit specs.

### Triage dependency updates

Dependabot and Renovate updates appear in each repository's dependency group, with versions, update level (patch, minor or major), age and check status where available. Factory branches, marked security updates, and Renovate updates for Factory pipelines remain in the PR list.

Select **Triage** or **Triage all** to queue an assessment of up to ten PRs per repository run using a free agent slot. The agent receives read-only repository material, PR metadata and CI evidence, plus Claude access. The runner validates the output and comments with a recommendation to merge, reject or defer, the risk, rationale and evidence. A new head commit makes the recommendation stale. Triage leaves merging and closing to you and is tracked separately in the statistics. Use `models.triage` to choose its model.

### Manage repositories

The **Repos** view lists readable repositories from configured apps, known owners and `admin.repoOwners`. The **Attach** and **Repair** actions run the same steps as `scripts/add-repo.sh`. The checklist tracks labels, deployment environments and reviewers, boards, Factory config and conventions, workflow files, CODEOWNERS, project Infisical variables, monitoring assignments and host deployment setup. Use a human administrator for environment setup in App mode.

**Pause** lets current work finish and suppresses new jobs, triage, CI follow-ups, rebases and previews for the repository. **Resume** picks up waiting work. **Detach** requires the repository to have no active runs. It removes it from the Factory configuration and stops its previews on the next cycle. The repository's GitHub labels, issues, board entries and environments remain available. On the server, use `./scripts/repo-control.sh pause OWNER/REPO`, `resume` or `detach`. Create projects and configure project deployment infrastructure from the CLI.

## Planned migration with both hosts available

Use this path to move the runner, admin page and previews while keeping existing deployments and Grafana on the source. For a lost host, an older recovery point or a custom selection, use [manual recovery](#6e-recover-or-move-a-factory).

**Before the maintenance window**

- [Roll out](#11b-publish-deploy-and-roll-back-releases) a version with `factory-migrate` and runner drain support on the source. Check `factory-backup status`, resolve alerts and verify a current checkpoint in the [R2 bucket](remote-backups.md#planned-migration).
- On a clean destination follow [steps 1–3](#1-prepare-the-server), substituting **`./setup.sh --recovery`** for ordinary setup. Use a checkout and release with recovery support on both hosts. For an unreleased version on main use `./setup.sh --main --recovery`. Older scripts can ignore the flag and start services. Recovery setup leaves runner, admin and backup timer disabled, even with credentials present. Avoid rollouts and ordinary setup until the move is complete.
- Follow the [host checklist](#prepare-the-destination) for DNS, firewall, preview ports, a second OAuth App and fresh credentials. Prepare separate Infisical identities and IP allow lists. Install the destination's [backup capture keys](remote-backups.md#provision-the-destination) before preparation. Give the old sites independent Caddy routing, verify them and keep `DEPLOY_HOST` unchanged. Enter the old Grafana HTTPS URL during preparation. If moving monitoring too, install it separately with `factory-obs install`.
- To continue paused sessions, use the same Claude credential as the source. With a different one every pause allows only a fresh retry.
- Preparation doesn't ask for `backup.heartbeatUrl` or for a project mapping in `incidents` (`enabled` and `projects`). Add them to the destination's `config.json` before you prepare. A later change to the file requires a new preparation. Approvals for [session exports](sessions.md#exports-and-a-move-to-another-host) are missing too. You can add those after the activation.
- Running jobs finish before the source stops. Issues that then wait for a slot or for CI continue on the destination on their own. An issue arrives [on hold](#release-held-issues) if its last run, report or pause can't be confirmed.
- Hidden acceptance scenarios move only for repositories whose archive mode is [`recoverable`](local-archives.md). With `history`, the default, the review marks the affected issues `"scenarios": "not archived"` and their next acceptance derives the scenarios from the spec. To keep them, set the mode on the source and wait for the next successful backup.

**1. Prepare on the destination.** Use a private interactive root shell with temporary access to the source's [recovery keys](#rehearse-and-protect-the-keys). Set file paths only.

```bash
export FACTORY_ARCHIVE_IDENTITY=/mnt/recovery/recovery.pem
export FACTORY_ARCHIVE_VERIFY_KEY=/mnt/recovery/verifier.pem
factory-migrate prepare
```

Enter the trusted endpoints, host settings and missing credentials. Review repository access, GitHub App mappings, backup policies and users before saving. Check the trial restore, unreadable objects and excluded sessions while the source still runs. Correct problems and repeat preparation as needed. Only the latest printed command applies.

**2. Hand over on the source.** Run the exact `factory-migrate handover <uuid>` command from step 1 as root. It first runs a complete backup pass while the source still works. If that finds a problem, it names the affected sessions and stops nothing. Then it blocks new jobs, disables admin and the timer, waits for jobs and backups to finish, disables the runner and verifies the final checkpoint. Waiting can take about 20 minutes longer than `jobTimeoutMinutes`, so use `tmux`. Keep the source fenced. If interrupted, inspect jobs and backup status, then run the same command again.

**3. Activate on the destination.** Within 24 hours run `factory-migrate activate` in the recovery shell. Review the final GitHub reconciliation, held issues with their reasons, exclusions and pauses restricted to a fresh retry. A pause that can't be taken over, for example because its spec changed, puts only that issue on hold. Confirm the import only after checking source isolation, DNS, TLS and OAuth. The command starts and checks admin, runner and the backup timer. The runner's first cycle may build project images, so the check waits for up to an hour. Use `factory-migrate activate --no-start` instead to inspect the import with services disabled. When ready, follow the [manual startup steps](#verify-or-roll-back) and enable the [backup timer](remote-backups.md#install-and-smoke-test).

Remove temporary recovery key access. Verify sign-in, heartbeat, repository access, preview links, the old sites, Grafana and the first successful backup readback. Share the new preview password privately. Inspect [held issues](#release-held-issues) and paused sessions before releasing work. The source keeps its last previews running. Remove them there:

```bash
docker ps -aq --filter label=sf.preview=1 | xargs -r docker rm -f
```

**Retry or cancel before startup.** If you declined activation, retry it while the ticket remains valid. For an interrupted import, check [the journal](remote-backups.md#planned-migration) and [activation state](#verify-or-roll-back) first. To cancel, keep the destination fenced. Run `factory-migrate rollback` there to retire the ticket and move any completed `--no-start` import aside. Only after confirming the destination never started and cannot activate, move `<dataDir>/.migration-drain` on the source to a private directory outside `dataDir` and restore its previous service states. **If startup may have begun, even after a failed health check, keep the source fenced.** Fix the cause on the destination and finish with the [manual startup steps](#verify-or-roll-back). To return to the source instead, reconcile new activity and plan a fresh move back.

## 6e. Recover or move a factory

Use this manual procedure after host loss or when the [planned migration](#planned-migration-with-both-hosts-available) cannot select the recovery point you need. The restore CLI runs only on the host. **Keep the replacement runner, admin service and backup timer off until the final checks pass.** Different domain names still allow two runners to act on the same issue.

### Rehearse and protect the keys

Run the isolated drill before a move and after changing the backup format or recovery procedure. Use a private directory outside the Factory data directory.

```bash
umask 077
install -d -m 700 /root/factory-recovery
cd /root/factory-recovery
factory-backup drill last-success.json
```

The drill uses disposable fixtures with no production write credentials. Retain the report off-host with the date of the last successful drill, checkpoint age and elapsed recovery time. Measure the actual move separately, including provisioning, DNS and the time to verify admin access. Use [R2 discovery](remote-backups.md#clean-host-discovery-drill) to check real objects with read-only access.

Keep the private RSA recovery key and independently trusted Ed25519 verification key offline with a record of their fingerprints, the bucket, endpoint and applicable dates. Never accept a verifier from the bucket. Of the archive keys, only the public recipient and private signing key belong on the backup service. For [rotation](local-archives.md#keys), install new capture keys, verify a new backup with the new recovery pair and retain each previous recovery pair for as long as its objects exist, including preserved sessions. Keep private keys root-only, outside job mounts. Follow [credential rotation](#rotate-credentials-and-recover-a-host) separately.

### Prepare the destination

1. On a clean host follow [steps 1–3](#1-prepare-the-server) using a version that supports `./setup.sh --recovery`. Run that command in place of ordinary setup. Check that runner, admin and backup timer are inactive and disabled. Avoid further setup, rollouts and service restarts during preparation. The configured `dataDir` must be empty apart from the new installation's `release.json` and empty `jobs/`. Never empty a working factory to meet this condition.
2. Provision a new Infisical machine identity for this host and a separate [backup identity](remote-backups.md#provision-the-destination). Install fresh bootstrap credentials. Add the new IP to applicable Infisical trusted IPs and GitHub IP allow lists. Configure the destination and backup credential references from your trusted records. Prefer list and read access during recovery. Supply the archive key files temporarily from protected storage.
3. Rebuild `/etc/software-factory/config.json` under current policy. Use the staged configuration below as a reference. Set `repos` to the archived repositories or an approved subset. Check every [owner mapping](#configure-owner-mappings), App installation, key reference, repository permission, allowed login and admin user against the intended access list. Review repo pauses, workflow, model settings, backup retention and native conversation policy. Provision [provider access](#4-configure-claude-authentication) separately.
4. Set all six host-specific settings in the table. Follow [6b](#6b-enable-https-previews), [6c](#6c-set-up-monitoring-and-alerts) and [6d](#6d-set-up-the-admin-page), deferring service startup. `factory-admin configure` starts the service, so prepare its settings and secrets directly for the move.

| Setting | Decision on the new host |
| --- | --- |
| `preview` | Set the new host, domain and a new password. Open the preview slot ports you use. |
| `admin` | Register a second GitHub OAuth App with callback `https://<admin.domain>/oauth2/callback`. The admin page checks the exact origin. Set the new domain, client ID and users. Put a fresh `ADMIN_OAUTH_CLIENT_SECRET` and `ADMIN_COOKIE_SECRET` (generate with `openssl rand -hex 16`) in the root-only `secrets.env`. Keep the old App available until cutover. |
| `observability` | Set the new Grafana domain if moving it. Run `factory-obs install`, recreate each ingest user with `factory-obs ingest-user NAME` and update each project's `OBS_*` environment secrets. The previous 30 days of logs and metrics stay in the old stack. If Grafana stays there, use `"observability": {}` and the remote HTTPS URL below. |
| `incidents` | Set `incidents.enabled` explicitly and review project mappings and read credentials. For remote Grafana set `incidents.grafana.url` to its reachable HTTPS address instead of `http://127.0.0.1:3300`. |
| `heartbeatUrl` | Move the `factory-runner` healthchecks.io check to the new runner at cutover. Retire the old alert. Use an empty string to disable the heartbeat. |
| `improve` | Set `everyDays` explicitly. Use `0` to keep automatic improvement runs off. |

Before activation, point preview, admin and any moving Grafana records at the new server. Check A and AAAA, use DNS-only records on Cloudflare and allow TCP 80 and 443. Verify TLS on the new names using a temporary Caddy configuration with the `sf-caddy-data` volume if necessary. Release the ports before starting the runner. Caddy requests certificates on first use. Avoid repeated production issuance during rehearsals to stay within Let's Encrypt limits.

**If deployments stay on the previous host**, first give their sites a Caddy service independent of the runner. The runner manages the `sf-caddy` container and imports `/etc/software-factory/sites.d/*.caddy`. Preserve the site blocks needed there, reuse the `sf-caddy-data` volume for certificates and verify both staging and production routes independently. Keep `DEPLOY_HOST` unchanged. Skip `scripts/enable-operations.sh` on the new server for those projects.

### Select and stage a recovery point

Use a private root shell outside `dataDir` and the same configuration as the service (`FACTORY_CONFIG` defaults to `/etc/software-factory/config.json`). Keep the plan, inventory and history private.

```bash
umask 077
cd /root/factory-recovery
export FACTORY_ARCHIVE_IDENTITY=/mnt/recovery/recovery.pem
export FACTORY_ARCHIVE_VERIFY_KEY=/mnt/recovery/verifier.pem
factory-backup inventory > inventory.jsonl
```

Select a verified factory object and the session objects to recover. A factory object includes available run history and up to 30 days of Factory events and metrics. Session archives travel separately. Use one object per session and check its repository, issue, UUID and timestamp. For pushed history, prepare a trusted [mirror clone](local-archives.md#inspect-and-stage-on-an-isolated-host). Replace the illustrative object keys and session ID in this example `plan.json`.

```json
{
  "version": 1,
  "previousHost": "old.example.com",
  "factory": "factory/v1/regular/01234567-89ab-4cde-8123-456789abcdef.sfa",
  "sessions": [
    {
      "key": "factory/v1/regular/13572468-9abc-4def-8234-56789abcdef0.sfa",
      "repo": "one/example",
      "issue": 7,
      "sessionId": "11223344-5566-4788-99aa-bbccddeeff00",
      "baseRepo": "/root/factory-recovery/base.git"
    }
  ]
}
```

```bash
factory-backup restore plan.json --dry-run
factory-backup restore plan.json --staging "$PWD/rehearsal"
```

Dry-run makes no GitHub writes or provider calls. Staging uses a new private directory outside live storage. Inspect `config.review.json`, `report.json` and the recovered records and sessions. Check the age of each checkpoint against the expected work. Compare the allowlisted settings with the new configuration. Fix missing setup, resolve every trust change and stage again in a new directory after any change. The review digest binds the plan, sealed inputs and destination configuration. Never copy the staged tree into live storage. Keep checker scenarios private and out of builder workspaces.

### Fence the old runner and activate

**Stop here until the previous host is fenced.** For planned moves, drain running jobs, stop and disable the old admin service, runner and backup timer, and wait for any backup pass to finish. On the previous host, check the units and containers before taking the final checkpoint.

```bash
systemctl disable --now software-factory-admin.service software-factory.service software-factory-backup.timer
systemctl show software-factory-admin.service software-factory.service software-factory-backup.timer \
  --property=Id,ActiveState,UnitFileState
systemctl show software-factory-backup.service --property=ActiveState
docker ps -a --filter label=software-factory=1
factory-backup run --checkpoint
factory-backup status
```

Confirm inactive and disabled units, no remaining job containers, no other automatic restart path and successful readback of the final checkpoint. Keep the host up for its deployments. Repeat inventory and staging on the destination with the final objects and refreshed clones. After total loss, isolate the former server at the infrastructure level and revoke its access, including any independent App signing key and bootstrap credentials. Ensure it cannot restart or reconnect.

On the destination, supply the new provider credential and both admin secrets in the private activation environment. Avoid exposing secrets in shell history. Confirm the OAuth callback, DNS, certificates and firewall. Substitute the final reviewed digest in the command. The two flags record the operator's checks. They cannot stop another machine or verify your network for you.

```bash
factory-backup restore plan.json --activate REVIEW --fenced old.example.com --network-ready
```

Activation verifies the sealed inputs again and checks current GitHub issues, branches, PRs, CI and publication evidence. It starts no job and imports no credentials, locks, container identities or queued commands. Merged work stays complete. Imported pauses wait for an explicit [Admin UI decision](sessions.md#recover-a-session-from-the-admin-page). If only a fresh retry is eligible, fix the [resume blocker](local-archives.md#activate-one-paused-session), select history for inspection, or add `"retryOnly": true` to that session in the plan and repeat review. This accepts the restriction without requesting a run.

The activation output lists every issue on hold. The runner skips them until you [release them](#release-held-issues) on the board. Do not replay pending comments, queued requests or old reservations.

### Release held issues

Open issues on hold appear on the admin board under **Needs you** as **On hold**, with the reason and what happens after the release. Compare the issue, branch, PR, CI and last factory comment on GitHub, then select **Release**. This removes only the hold and needs a login in `allowedUsers`. On its next pass the runner continues from the issue's current status. An issue in progress gets a new run on its existing branch. A paused issue is reported as failed first, and you can then retry it. If the latest PR is already merged, close the issue instead.

An issue that was closed or lost its `factory` label is not on the board. It appears there on hold if you reopen it or restore the label.

### Verify or roll back

Before starting services, inspect the result and run `factory-sessions list`. On any failed check, keep services stopped and preserve the sealed inputs. After a crash, protect the private `<dataDir>/.activation` directory and inspect it together with `factory-restore.json` and the live data. A leftover `.activation` blocks the runner and backup worker. Never clear it to force a start when the import is incomplete or ambiguous.

To undo a successful import before either service starts, move the imported data and receipt to a new sibling of `dataDir`. This example uses the default directory and the original review digest.

```bash
factory-backup rollback REVIEW /var/lib/software-factory-rejected
```

Preserve the rejected copy privately. Repeat on a clean destination or, after fencing the replacement, return control to the original host if it is still trusted. After either service starts, treat a reversal as a new migration. Stop all writers, reconcile new activity and take a fresh recovery point before transferring control.

When satisfied, remove access to the recovery keys and exit the recovery shell. Then, from a fresh root shell on the replacement, start the services.

```bash
systemctl enable --now software-factory.service
factory-admin install
factory-admin status
```

Check sign-in, the runner heartbeat and repository access. Previews for eligible open PRs restart on the new domain. Old links in PR comments can stop working. Share the new URLs and distribute the replacement password privately. Restore the [backup service](remote-backups.md#install-and-smoke-test) with its own write credentials and new capture keys, then verify the first readback and backup heartbeat. Retire old access after confirming the move.

## 7. Prepare your workstation

Clone the Factory repository locally using its clone URL and install its Claude Code skills:

```bash
git clone FACTORY_REPOSITORY_URL software-factory
cd software-factory
./scripts/install-local-skills.sh
```

On Windows, use Git Bash. From PowerShell:

```powershell
& "C:\Program Files\Git\bin\bash.exe" ./scripts/install-local-skills.sh
```

The script uses directory junctions on Windows and backs up existing standalone skills to `~/.claude/skills-backup`. Restart open Claude Code sessions. In a project, use `/init` to configure it, `/write-spec` to draft a feature, `/to-factory` to hand it over, or `/document-architecture` to record and verify its architecture. The installed skills link to the clone. Pull updates in that directory or rerun the installer after moving it.

## 8. Attach a project

The Factory works on attached repositories. It creates its status labels and the `incident` and `deploy-failed` labels, then adds the repository to its configuration. In App mode, grant access to the repository in the owning account's installation before attachment. For repositories that deploy through GitHub Actions, see [project deployment environments](#configure-deployment-environments-for-a-project). Legacy attachment can also set up environments and an optional board.

### Create a new project

From your local projects directory, run:

```bash
export FACTORY_SERVER=root@SERVER_IP
~/software-factory/scripts/new-project.sh example-project
```

Adjust the script path to match your local clone. It creates a private GitHub repository from the template by default (`--public` changes visibility), clones it into the current directory, and attempts attachment over SSH. If you're using selected-repository App access, grant access to the new repository on GitHub and run `add-repo.sh` after creation.

In the project directory, write `docs/briefing.md` describing what to build, for whom and what matters. Run `/init` in Claude Code to create the project description, stack and design guidance, feature index, and `.factory/setup.json` containing install, start and check commands. Review and push the result.

### Attach an existing repository

Use the admin page's **Repos** view or run this on the server:

```bash
cd /opt/software-factory
./scripts/add-repo.sh OWNER/REPO
```

Run `/init` in the project on your workstation so the Factory knows its stack and checks. The runner reads the updated repository list on its next cycle.

### Configure deployment environments for a project

Create `staging` or `production` only in a target repository whose GitHub Actions workflows deploy to those environments. The Factory controller and this repository's standard release workflow require neither environment. The controller's read-only **Environments** permission lets it inspect setup in the repositories it manages.

1. Open the target repository's **Settings → Environments → New environment** as a repository administrator (personal account: as the repository owner).
2. Use the name referenced by the workflow, such as `staging` or `production`, then click **Configure environment**.
3. Add the protection rules the project needs. For production, set human **Required reviewers** where your plan supports them. Under **Deployment branches and tags**, use **Selected branches and tags** and add a rule for the default branch if that is the only branch that should deploy. Save the protection rules. Open GitHub's [environment setup guide](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) for plan availability and branch rule details.

You can also run `./scripts/add-repo.sh OWNER/REPO --environments-only` with a human administrator's GitHub CLI login to create `staging` and `production` with default-branch policies. Verify the resulting production approvals in GitHub (organization repository: add the human reviewers there).

### Deploy a project on the same host

For a project environment using the `compose` or `kamal` deployment mode on this server, create a project-specific Infisical Universal Auth identity with read access to the environments hosted here. Run:

```bash
cd /opt/software-factory
./scripts/enable-operations.sh --repo OWNER/REPO
```

The script attaches the repo, installs the project's deployment host scripts and Infisical CLI, provisions the host identity using `systemd-creds`, configures deployment keys and sets up incident mapping. It asks for the Universal Auth client ID and secret. Save its `DEPLOY_HOST`, `DEPLOY_HOST_KEY` and first-run `DEPLOY_SSH_KEY` outputs in the project environment secrets. See [project operations conventions](../conventions/README.md).

## 9. Hand over the first task

1. Run `/write-spec` in Claude Code. It works through the requirements with you and saves the result under `features/PROJ-1-name/spec.md`.
2. Review the spec, then commit and push it. The Factory builds from the spec and leaves edits to you.
3. Run `/to-factory`. Its preflight checks for contradictions, missing contracts or prerequisites, and unmerged dependencies. It opens a GitHub issue with the `factory` label and a link to the spec.

The runner usually picks it up on the next polling cycle. Follow the issue labels, the admin page or the optional GitHub board.

| Status | What happens | Your action |
| --- | --- | --- |
| New | The issue is queued for inspection | |
| Checking | A check agent validates the spec and writes acceptance scenarios | |
| Question | The Factory needs clarification | Reply in the issue |
| Rejected | The spec needs revision | Revise and push the spec, then comment |
| Waiting | A required feature has been handed over and is still unmerged | The runner rechecks after merge or asks what to do if the dependency closes without merging |
| Approved | The task is waiting for a free slot | |
| In progress | A build agent designs, implements and tests the change | |
| Acceptance | An independent agent tests the scenarios. Failed acceptance or CI can send work back for up to two retries | Check any unresolved acceptance findings at review |
| Review | The PR has evidence and CI results. The runner keeps its branch current with a rebase and checks any new head | Review and merge the PR |
| Done | The PR has been merged | |
| Failed | A technical failure stopped work | Fix the cause and comment to retry |
| Paused | Claude usage limits interrupted the run. It resumes automatically with its working state after reset, up to five times | |

For a bug, open an issue with the `factory` label and describe the actual and expected behavior. A feature spec is optional for a bug.

## 10. Review and merge the result

The PR summarizes the implementation, acceptance criteria, assumptions, checks, screenshots and independent acceptance report. Review any findings and comments before merging. If you want changes, comment on the issue or use the admin board to request a change. The Factory continues on the same PR. Leave branch updates to the runner. A human merges the PR.

When the app responds over HTTP, the runner posts a preview link, such as `https://preview.example.com:4001`. Sign in as `factory`. Retrieve the password on the server:

```bash
jq -r .preview.password /etc/software-factory/config.json
```

The default limit is one simultaneous preview (`preview.max`). It is removed when the PR merges or closes. Set `"preview": false` in `.factory/setup.json` for a library, CLI or worker. The runner retries a crashing preview up to twice for the same revision. It stops a running preview after ten minutes without an HTTP response. The preview container receives no GitHub or Claude credentials. Use HTTPS and sample data for previews.

## 11. Measure and improve

```bash
factory-stats
factory-stats --tage 7
factory-stats --seit 2026-01-01
factory-stats --modell build=sonnet
```

The CLI reports timings per task and build step, question frequency, first-pass acceptance, and CI waiting time. To request an improvement run:

```bash
factory-improve
```

An agent uses run metrics, questions, acceptance findings and change requests to identify recurring issues. When it finds a pattern with at least two examples, it opens a PR in the repository configured as `factoryRepo`; otherwise it records its findings in an issue. Around 20 runs gives it a useful sample. Set `factoryRepo` explicitly for App mode and include the destination in the appropriate installation.

## 11b. Publish, deploy and roll back releases

From the Factory repository on GitHub, choose **Actions → release → Run workflow** on `main`. Enter a higher version such as `v1.3.0`. The workflow runs the Node tests, builds and publishes the job image to `ghcr.io/OWNER/REPO/job:VERSION`, and tags the tested commit with generated release notes. To correct a release without newer changes from `main`, create `release/1.3` from its tag, merge the fix there and to `main`, then run the workflow on that branch with the next patch version, such as `v1.3.1`. The workflow can use the optional `JOB_IMAGE` and `IMAGE_PLATFORMS` repository variables. The default platform is `linux/amd64`; set `linux/amd64,linux/arm64` to build both architectures.

Flag changes that an earlier release cannot read or undo under **Not reversible**. Use the `not-reversible` PR label or the release workflow's `not_reversible` field. The admin page shows this section before you confirm a rollback.

A new registry package may start private. Change visibility under **Packages → Package settings** to publish it. The image contains the Factory tools and skills. For a private image, sign in to GHCR as root with a registry credential authorized for `read:packages`. Use `docker login ghcr.io --username GITHUB_LOGIN` and enter the credential when prompted.

| Command | Result |
| --- | --- |
| `factory-rollout` | Installs the newest release and restarts the runner and admin services |
| `factory-rollout v1.2.0` | Installs a specific tag |
| `factory-rollout --previous` | Restores the previous installation. Refused while jobs run |
| `factory-rollout --main` | Updates from `main` and builds locally |
| `factory-rollout --status` | Shows installed, previous and latest versions and local images |
| `--force` with a version or `--previous` | Goes back to an older version although jobs run. Their results may be lost |

The admin page also offers **Rollout** and **Roll back** when jobs are idle. Custom project job images rebuild against the new base on the next run. The previous version's image stays on the server until the next rollout. The installed state is recorded in `/var/lib/software-factory/release.json`. Setup and every rollout also reinstall the `factory-*` commands in `/usr/local/bin`, so new ones arrive with the version that adds them. Commit or remove local edits from the Factory checkout before rolling out.

If the image pull fails, the rollout leaves the current version in place. If an error occurs later, check `factory-rollout --status`, then use `--previous` or target a specific version. Rollback restores code, service units and the job image. Any incompatible data formats remain as written by the newer release. If the admin page is unavailable, run the commands over SSH.

To move from an older installation that updates by pulling `main`, run once:

```bash
cd /opt/software-factory && sudo git pull --ff-only && sudo ops/rollout.sh
```

The next successful rollout records a previous version for rollback.

## 12. Configuration reference

Edit `/etc/software-factory/config.json` on the server. See the [example configuration](../factory.config.example.json).

| Setting | Default | Purpose |
| --- | --- | --- |
| `githubApps` | Empty | App mapping by GitHub repository owner |
| `infisical` | Unset | Host credential project, environment and service-specific references |
| `allowedUsers` | `[]` | GitHub logins authorized to answer and request changes. The host login also counts in legacy mode |
| `project` | Unset | Optional GitHub Projects board with an owner and project number |
| `admin.workspace` | disabled | Optional project memberships for [workspace entry](#enable-the-optional-workspace) |
| `enforcePolicies` | `true` | Where policies hold work: everywhere, nowhere (`false`, observe) or in the listed repositories. See [Opt in step by step](security-policy.md#opt-in-step-by-step) |
| `admin.repoOwners` | `[]` | Additional owners whose readable repositories are candidates for attachment |
| `paused` | Empty | Repositories paused through the admin page or `scripts/repo-control.sh` |
| `maxParallel` | `2` | Concurrent check, build, acceptance, improvement and triage jobs across repos |
| `containerMemory` | `3g` | Memory limit per agent container |
| `jobTimeoutMinutes` | `90` | Maximum agent runtime |
| `ciWaitMinutes` | `60` | Maximum wait for CI results after a push |
| `model` | `opus` | Default Claude model |
| `models` | Empty | Per-phase model and effort overrides |
| `language` | `de` | Language for the admin page, board and host messages. Project output language comes from `.factory/setup.json` |
| `preview.max` | `1` | Concurrent previews |
| `preview.domain` | Unset | HTTPS preview hostname |
| `preview.domainBlock` | `true` | Set to `false` when a custom Caddy site serves the preview hostname on port 443 |
| `pipelinesRepo` | Built-in Factory pipelines repository | Source for automated pipeline-version PRs. Set to `""` to disable |
| `improve.everyDays` | `0` (off) | Interval for scheduled improvement requests. The legacy image cannot run them unattended. |
| `heartbeatUrl` | Unset | Runner heartbeat URL |
| `observability.domain` | Unset | Hostname for Grafana and ingestion endpoints |
| `incidents.enabled` | `false` | Opens issues for healthchecks.io and Grafana alerts |
| `incidents.projects` | Empty | Map from project names to repositories |
| `incidents.fallbackRepo` | Unset | Destination for unmapped alerts |
| `releaseImage` | Derived from the clone's origin | Registry image name without a tag. Set it explicitly if the release workflow overrides `JOB_IMAGE` |

The runner reloads its configuration each polling cycle. Restart it after editing service environment credentials and for changes that require services to be reloaded.

To set the Claude model and reasoning effort per phase, merge these fields into the configuration:

```json
{
  "model": "opus",
  "models": {
    "check": { "model": "opus", "effort": "high" },
    "build": { "effort": "high" },
    "accept": { "model": "opus" },
    "update": { "model": "sonnet" },
    "triage": { "model": "sonnet", "effort": "medium" }
  }
}
```

`build` covers implementation and fixes from review, failed CI or acceptance. `update` covers branch-update and re-verification runs. `triage` assesses dependency updates. Omitted model settings inherit `model`; omitted effort settings use Claude Code's default. The runner validates effort against the installed job image. Invalid startup config reports exit code 78; invalid live changes produce `config:warning` and the previous valid configuration remains active. Resumed runs retain their original model and effort.

Use `factory-stats --seit DATE --bis DATE --modell build=opus` or `--aufwand build=high` to compare phases across periods. Use `default` to filter runs without an explicit effort. Model and effort are recorded in `metrics.jsonl`, run summaries and job logs.

## 13. Secure the host

- Allow SSH and only the preview or HTTPS ports you use. For example, use `ufw allow OpenSSH`, `ufw allow 80,443/tcp` and `ufw allow 4001:4003/tcp` when exposing three preview slots. Verify SSH access before enabling the firewall.
- Configure SSH keys and verify key-based access before disabling password authentication. Keep credential files root-readable only. Give each deployment host its own observability ingestion credentials.
- Set `allowedUsers` to the humans who may answer and request changes. Repository users who can apply the `factory` label can hand over work.
- For production approvals, configure a human reviewer and leave the Factory app out of ruleset bypass lists. If your plan does not support required reviewers on private repositories, use a manually started production deployment until you can enforce the approval policy.
- See the [architecture trust boundaries](architecture.md#security-and-trust-boundaries) for container credentials, storage and the admin page.

## 14. Troubleshoot

| Problem | What to check |
| --- | --- |
| Nothing happens after `/to-factory` | Confirm the repository is attached and the issue has the `factory` label. Run `journalctl -u software-factory -f` |
| Claude credential is missing | Set one of the values in step 4 and restart the runner |
| App reports `repo:error` | Run `bun run runner/github-cli.ts OWNER/REPO` from the installation directory. Check the owner mapping, installation access and signing-key source |
| One issue does not move on, the log has `issue:error` | Read the `error` in that line. The runner tries the issue again on every tick and goes on with the others. `Ambiguous report target`: close every open pull request whose branch is called `factory/<n>`, forks included, except the factory's own |
| Admin page is unreachable | Check DNS and `factory-admin status`. For `redirect_uri`, check the OAuth callback. For a 403 after sign-in, check `admin.users` |
| Runner cannot find its job image | Run `factory-rollout` or `factory-rollout --main`. Check scheduled Docker cleanup and exclude images with `--filter "label!=software-factory.keep"` |
| GitHub Projects reports `unreachable` | Check the app's Projects access or the legacy login's `project` scope. The runner continues using labels |
| Issue is marked Failed | Read the issue comment, fix the cause and reply there |
| Preview link is missing | It appears after a successful HTTP probe. Check `preview.max`, the preview command in `.factory/setup.json`, DNS, ports and logs for `preview:crashed` |
| Claude usage limit was reached | The Factory resumes after the reset. If it happens repeatedly, lower `maxParallel` or use an API key |
| New image is unavailable or rollout fails | Confirm the release workflow finished. Check registry access. Use `factory-rollout --status` to see the installed version |
| Admin page cannot fetch release notes | In App mode, add the Factory repository to the app's installation (**Repository access**), even if it is public. The page names the app and the repository. Otherwise check the configured authentication. Until then the page takes the latest version from the Git tags, like `factory-rollout`, and cannot show notes or **Not reversible** sections. It asks GitHub again after ten minutes |
| Grafana is unreachable | Check DNS, `preview.domain`, `factory-obs compose ps` and Caddy validation. Use `factory-obs site` to regenerate the Caddy site |
| No issue appeared for an alert | Check `incident:unmapped` or `incident:source-error` in the logs. Verify the project mapping and source access. Restart after changing `secrets.env` |
| A closed incident did not reopen | The runner opens another issue when the alert recovers and fires again |

The Factory keeps specs as written, asks for clarification when requirements are unclear, and leaves merging to a human.
