# Local factory archives

Use `factory-sessions` on the host. Capture, inspection and staging work
offline. [Activation](#activate-one-paused-session) is a separate operator
step for a single paused session and requires GitHub access. To move the
whole installation or recover after host loss, follow [Recover or move a
factory](server-setup.md#6e-recover-or-move-a-factory). Local files alone
cannot protect against host loss. See [remote backups](remote-backups.md)
for scheduling, R2 receipts and expiry.

## Keys

Use two independent key pairs. Generate the RSA recovery key on an offline
machine. Keep its private half separately from the factory and archives.
Copy only the public half to the host.

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out recovery.pem
openssl pkey -in recovery.pem -pubout -out recipient.pem
```

Generate the signing key on the trusted host, outside the data directory.
Keep a trusted copy of the verification key off-host alongside the recovery
material. Do not trust a verifier supplied by an archive. Restrict private
files to their owner. Never put keys in repository config or job mounts.

```sh
umask 077
openssl genpkey -algorithm ED25519 -out signing.pem
openssl pkey -in signing.pem -pubout -out verifier.pem
export FACTORY_ARCHIVE_RECIPIENT="$PWD/recipient.pem"
export FACTORY_ARCHIVE_SIGNING_KEY="$PWD/signing.pem"
```

These variables name files. They do not contain the keys. Rotate either pair by
installing new files for future captures and retaining the old trusted verification
keys and recovery identities as long as any corresponding archives exist.

## Capture

The optional config.json entry below sets the most detailed permitted capture
and the default for that repository. Omitted repositories default to history
with no native state. Preservation is independent of mode.

```json
{
  "archives": {
    "one/example": {
      "mode": "recoverable",
      "native": true,
      "localRecoveryDays": 14,
      "localHistoryDays": 730,
      "remoteRecoveryDays": 90,
      "remoteHistoryDays": 730
    },
    "one/audit": { "mode": "metadata" },
    "one/private": { "mode": "off" }
  }
}
```

| Mode | Contents |
|---|---|
| off | No session archive or corresponding run, issue, event or metric payload. Factory repository configuration still records the mapping. |
| metadata | Session manifest and attempt facts only |
| history | Metadata plus task, instructions, decisions, summaries, handovers and evidence |
| recoverable | History plus the Git work GitHub does not hold: unpushed commits and the staged state as a Git bundle, changed and deleted tracked files, untracked files that are neither ignored nor excluded, matching pause information, private check scenarios and optionally native Claude JSONL and the continuation pointer |

```sh
factory-sessions list
factory-sessions archive "$id" history
factory-sessions archive "$id" recoverable
factory-sessions archive-factory
factory-sessions archives
```

Create separate history and recoverable files when their retention differs.
The four lifetime fields travel with the encrypted policy for the future worker.
No automatic deletion of local archive files is enabled here. Existing session
retention still applies. Preserve an important session before merge if it has
not yet been captured. A local archive never clears pendingBackup. GitHub
exports neither create nor satisfy backup receipts.

Capture holds the session writer lock. Active or running work defers.
A recovery snapshot also defers on an active issue reservation. The host checks
two complete reads for equality before encryption. Use a trusted, quiescent
data directory with one runner. No live filesystem snapshot is claimed.
For a factory-wide recovery point, stop writes and capture the factory and
individual required sessions together. Local history can be captured after
the runner has removed the checkout. Recovery then requires a previous archive.

The factory payload selects non-secret config and owner mappings, credential
references, release and schema versions, durable issue records, run decisions,
publication identifiers, and metrics and timeline events of the last 30 days
as one file per UTC day (`factory/metrics/YYYY-MM-DD.jsonl`,
`factory/events/YYYY-MM-DD.jsonl`). Lines without a timestamp, older lines and
lines torn by a crash are left out. The files on the host are not changed. An unavailable runner
version is recorded as unknown. Job logs, action queues, auth stores, locks,
host bootstrap, token directories and production data are outside this format.
Reinstall the host runtime and images, provision secrets separately, rebuild
GitHub state and review all permissions before activation.

## Inspect and stage on an isolated host

Install the CLI and Git. Verification and inspection need no running factory
or AI CLI. Select the trusted key pair and keep this shell away from jobs.

A recoverable archive holds only what GitHub does not. Restoring a workspace
therefore needs a local clone with the pushed history: clone the repository
with your own credentials and pass it as `--base-repo`. A mirror clone is
simplest, since it contains the factory branch and the default branch.

```sh
export FACTORY_ARCHIVE_IDENTITY="$PWD/recovery.pem"
export FACTORY_ARCHIVE_VERIFY_KEY="$PWD/verifier.pem"
git clone --mirror https://github.com/one/example.git "$PWD/base"
factory-sessions verify "$file" --base-repo "$PWD/base"
factory-sessions inspect-archive "$file"
factory-sessions extract-history "$file" --repo one/example --session "$id" --staging "$PWD/history"
factory-sessions restore "$file" --repo one/example --session "$id" --dry-run --base-repo "$PWD/base"
factory-sessions restore "$file" --repo one/example --session "$id" --staging "$PWD/recovered" --base-repo "$PWD/base"
```

Use a new directory under an existing trusted parent outside live data.
Verify checks the complete archive. Its `git` field is `verified` when the Git
work was rebuilt and checked, and `base-not-checked` when the archive needs
pushed history and no `--base-repo` was given; then only the bundle header was
checked. A repository without any pushed commits needs no base. Restoring into
staging always needs the full check. The restore reads the base clone, never
writes it, and contacts no remote. The staged repository is new: it has no
remotes, hooks or credential helpers, and only the original branch.
Inspect and history extraction authenticate the archive without reconstructing
a checkout.
The staged files retain the original session identity and role, with private
host permissions. They grant no runtime credentials. Only check archives may
hold `restricted/scenarios/`. Never mount that folder in a builder. The
revision binding is kept separately when present. Never reuse unbound scenarios.

## Activate one paused session

Use this after host loss to put one interrupted phase back under the runner's
control. Activation verifies the original sealed file again, contacts
GitHub and checks the local runtime. It starts no job. Keep the extracted
copy for inspection only.

```sh
factory-sessions activate FILE --repo OWNER/REPO --session ID --issue N [--dry-run] [--retry-only] [--base-repo CLONE]
```

Start with `--dry-run`. It makes every check, publishes nothing and works next
to a running factory (`stopFirst` then names what to stop later). `canResume`
tells whether the original conversation can continue, and `resumeBlocked` why
not. An activation cannot be repeated, so the real command refuses a session
that could only be retried until the cause is fixed or you accept it with
`--retry-only`.

| `resumeBlocked` code | What to check |
|---|---|
| runtime_changed | Same Claude token as on the original host in this shell, workflow, GitHub account and its permissions |
| native_policy | `"native": true` for this repository in the local archive policy |
| native_missing | Nothing: the archive was captured without the Claude conversation |
| workspace_incomplete | Untracked files that archives leave out (`.env`, test reports) belonged to the workspace |
| runtime_incompatible | Job image with the original Claude Code version |
| model_unavailable, no_observation, no_runtime_proof, legacy_pause | Nothing: only a fresh retry is possible |

1. Fence the old host, including its containers and any automatic restart.
   On the replacement host, drain unrelated work and prevent new launches.
   Stop the timer if installed, let any backup pass finish and stop the
   services. Confirm that no factory containers remain, including exited
   ones. Investigate any remaining work before proceeding.

   ```sh
   systemctl stop software-factory-backup.timer
   systemctl stop software-factory-admin.service software-factory.service
   systemctl show software-factory-backup.service --property=ActiveState
   docker ps -a --filter label=software-factory=1
   ```

2. Use the installed runner's configuration and a trusted data directory.
   The repository must allow `recoverable` archives locally. The session ID
   and the repository's issue slot must both be free. Never clear live state
   to make room. Provision the normal GitHub access, provider credentials
   (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`) and the job image
   separately. Use a private root shell with the runner's environment. If the
   repository has a `.factory/Dockerfile` and its image is missing, the command
   builds it like the runner does, also in a dry run. That can take a while.
3. Select the latest matching recoverable file from [R2](remote-backups.md#clean-host-discovery-drill)
   or local storage. Verify the repo, issue, session and last attempt against
   the incident. Make the trusted archive key files available temporarily
   as above, outside the data directory. For issue 7 with pushed history
   in the mirror clone, run

   ```sh
   factory-sessions activate "$file" --repo one/example --session "$id" --issue 7 --base-repo "$PWD/base"
   factory-sessions inspect "$id"
   ```

   Omit `--base-repo` only if the bundle needs no pushed history. Confirm
   that the session is paused. Remove access to the recovery key and exit
   the recovery shell before restarting services.

4. Restart the intended services on this host only. Start the timer only if
   remote backups are configured and enabled.

   ```sh
   systemctl start software-factory.service software-factory-admin.service
   systemctl start software-factory-backup.timer
   ```

   In the [admin page](sessions.md#recover-a-session-from-the-admin-page),
   open the issue's **Sessions** and review the attempt. This pause waits
   for an explicit **Resume** or **Retry**, even after cooldown. **Resume**
   uses the original driver, model, effort, role and mode. To change models,
   use **Retry** for a fresh checkout and linked session.

### Eligibility and failures

Activation requires a paused session, a matching interrupted attempt and a
trusted pause record. Check the current issue, specification, branch, PR and
comments on GitHub. A conflicting or unverifiable state can block recovery.
Only the rebuilt checkout gets a fresh HTTPS GitHub origin for this repository.

The v1 archive envelope can contain a version 2 `recovery/resume.json`.
The new pause record can carry the GitHub baseline and a session-specific
proof of the original [runtime binding](sessions.md#resume-or-retry-an-interrupted-phase).
Continuation needs the same workflow, provider credential, GitHub identity
and permissions, compatible Claude Code, a matching workspace observation
and the native conversation. The job image itself compares the rebuilt
workspace with that observation, read-only and without network. Set `"native": true` in the repository's archive
policy on both hosts only if permitted. Changing policy after capture cannot
recover missing bytes.

A verified pause without usable native state allows at most a manual linked
retry. The same limit applies to an older unversioned pause because it has
no runtime proof. An unversioned pause also needs a matching published
receipt and an issue with no factory branch or PR history. Acceptance needs
the signed original head and a current CI decision. Archives without a
verifiable pause remain available for inspection and staging only.

On failure keep the services stopped. Preserve the sealed file and check the
reported reason before retrying. After a crash or an aborted command, inspect
the private scratch area `<dataDir>/.activation`, the session directory and the
issue record together. While that folder exists, the runner starts nothing and
logs `activation:pending` once, and backups stop. Keep any partial data private. Never copy a staged tree into live
storage or overwrite an existing session. If publication is incomplete or
ambiguous, preserve the affected directory for investigation and repeat
activation on a clean destination before starting a runner.

## Format and limits

Version 1 uses a flat, bounded collection of regular files. The gzip-compressed
JSON payload includes the manifest, UTF-8 relative paths, executable bits and
base64 file contents. AES-256-GCM authenticates it with a random per-file key
wrapped using RSA-OAEP/SHA-256. The header contains SFARCH01, SHA-256 fingerprints
of the recipient and signing public keys (DER SPKI), wrapped key and nonce.
Ed25519 signs the complete header, ciphertext and tag. A new random name under
`<dataDir>/archives/` becomes visible as a .sfa file only by atomic rename.
Unknown envelope, session or attempt versions fail closed. Keep originals intact.
This is the first version. Future migrations must operate on copies.

Capture supports normal complete SHA-1 checkouts with a clean Git control
structure, including a dirty index and worktree. Git runs only against a private
copy of the object database (up to 8 GiB of temporary disk), never against the
job's checkout. Pushed means reachable from a remote-tracking ref
(`refs/remotes/*`). Unpushed commits and the index, recorded as a commit on top
of HEAD, go into one Git bundle against those refs; `recovery/git.json` names
the branch, HEAD, the bundle's prerequisite commits, a digest of the bundled
objects, and the changed and deleted tracked files. The optional
`untrackedModes` records ordinary permission bits for untracked files so
activation can reproduce the workspace fingerprint. Staging keeps private
permissions. Unchanged tracked files are not archived. That includes files
that differ from the stored version only because Git converts them on checkout,
such as `*.cmd text eol=crlf` in `.gitattributes`.
The exclusion list (credentials, `.env*`, `.claude`, `vendor`,
caches, dependencies and similar) applies to untracked files only: tracked
content is already on GitHub. Hooks, remotes, Git config and alternates are
never captured. Submodules and nested repositories are skipped.

The credential scan covers the working files in the archive and every object in
the bundle, that is everything not yet on GitHub. Pushed history is not
scanned. New or changed symbolic links, merges, rebases and other in-progress
operations defer capture without quarantine. Limits are 50,000 files, 80 MiB of
input, 128 MiB of encoded payload and 192 MiB of decoded Git command output.
Budget additional RAM and private temporary disk space for copying, scanning
and compression.

Secret detection is heuristic. Keep native capture disabled unless permitted.
Rejected unsafe input stays local. The host records a receipt under
`archives/quarantine/` without the rejected bytes. A session's `quarantined`
marker blocks pruning and expiry.

```sh
factory-sessions quarantined                 # ID, issue, phase, time and the rule that matched
factory-sessions release-quarantine "$id"    # after the source was reviewed or corrected
factory-sessions unlock "$id"                # stale writer lock, see sessions.md
```

Inspect the session privately and correct the source before releasing it.
Releasing only removes the marker; the next capture scans again. After a crash,
clear stale writer locks with `unlock` as described in [sessions.md](sessions.md)
and ignore incomplete .partial files.
