# Local factory archives

Use `factory-sessions` on the host. This is manual capture and offline staging.
Local files alone do not protect against host loss. See [remote backups](remote-backups.md)
for scheduling, R2 receipts and expiry. Activation depends on #101 and
the remainder of #103. Full factory import is #114. No command here starts a
job, contacts GitHub, requests provider credentials or changes a live session
into a runnable job.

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
GitHub state and review all permissions before any future activation.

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
objects, and the changed and deleted tracked files. Unchanged tracked files are
not archived. The exclusion list (credentials, `.env*`, `.claude`, `vendor`,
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
