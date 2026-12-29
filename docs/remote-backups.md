# Encrypted remote backups

For the optional assistant, also take a [fenced recovery point](workbench-installed.md#back-up-and-verify). Job exports alone cannot recover the protected session history and its independent witness.

Backups are disabled by default. A host timer runs independently of jobs.
No job needs storage credentials or a mount of the archive directory.
GitHub exports have no role in backup verification or expiry.

## Provision the destination

1. Create a dedicated **private** R2 bucket. Disable public access. Use the
   S3 endpoint shown for this bucket, including jurisdiction if applicable.
   The adapter uses HTTPS, path-style SigV4, single conditional PUT, GET,
   ListObjectsV2 and DELETE. Use region `auto` on R2.
2. Create an [R2 API token](https://developers.cloudflare.com/r2/api/tokens/)
   with Object Read & Write restricted to that bucket. In the configured
   Infisical project and environment create folder `/backup` and store
   `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` from the S3 credentials.
   Do not use the bearer token value. Grant a separate Universal Auth
   machine identity read access only to that folder.
3. Install that identity's bootstrap JSON in
   `/etc/software-factory/credentials/infisical-backup.json` (root, 0600)
   with fields `clientId` and `clientSecret`. The oneshot service loads only
   this credential. The root CLI reads the same file directly. Keep the
   runner's GitHub identity separate. See [Infisical setup](server-setup.md).
4. Follow [archive key generation](local-archives.md#keys). In the same
   credentials directory install `recipient.pem` (RSA public) and
   `signing.pem` (Ed25519 private, 0600). Keep `recovery.pem` and an
   independently trusted `verifier.pem` offline. Retain old pairs for old
   archives. Keep a copy of destination settings outside the factory.

Merge the following fields into `/etc/software-factory/config.json`. Keep
existing Infisical URL, projectId, environment and GitHub references. Replace
the example endpoint, bucket and repo. Start with the timer disabled.

```json
{
  "infisical": {
    "references": {
      "backup": {
        "r2-access-key-id": { "path": "/backup", "name": "R2_ACCESS_KEY_ID" },
        "r2-secret-access-key": { "path": "/backup", "name": "R2_SECRET_ACCESS_KEY" }
      }
    }
  },
  "backup": {
    "enabled": false,
    "endpoint": "https://ACCOUNT_ID.r2.cloudflarestorage.com",
    "bucket": "factory-private",
    "region": "auto",
    "intervalMinutes": 30,
    "staleMinutes": 120,
    "minFreeMiB": 1024,
    "factoryLocalDays": 7,
    "factoryRemoteDays": 90,
    "heartbeatUrl": "https://hc-ping.com/YOUR-PRIVATE-UUID"
  },
  "archives": {
    "owner/repo": {
      "mode": "recoverable",
      "native": false,
      "localHistoryDays": 30,
      "remoteHistoryDays": 365,
      "localRecoveryDays": 7,
      "remoteRecoveryDays": 30
    }
  }
}
```

The example excludes native provider state. For same-session continuation
after host loss, both capture and recovery hosts must permit `"native": true`
for that repository. Enable this only where the conversation may be stored.
A paused recovery copy without native state can support a fresh linked retry
if the pause can be verified.

## Install and smoke test

Run from the installed repository as root. Setup and subsequent rollouts
install the units. Run the installer explicitly on the first upgrade from
an older rollout script and after changing the enabled flag.

```sh
bash ops/install-backup.sh
factory-backup smoke
```

The optional live probe writes one encrypted random-key object in the
regular prefix, checks SHA-256 by reading it back, lists it, deletes it and
checks absence. It prints the key for cleanup if interrupted. It sends no
session data. Only use a bucket where deleting this probe is permitted.

Set `backup.enabled` to true and reload the runner when safe for running
jobs. The runner must see the same configuration to guard merge cleanup.

```sh
systemctl restart software-factory
bash ops/install-backup.sh
systemctl start software-factory-backup.service
factory-backup status
journalctl -u software-factory-backup.service -n 30
```

## Operations and retention

- The timer checks once a minute. A terminal or interrupted session write
  sets a pending flag before merge cleanup can run. The worker scans for
  changes and backfills existing sessions. Each session is captured once per
  change of its state; an unchanged paused workspace is not captured again.
  An active attempt cannot be captured consistently by the local producer:
  it waits until the attempt is interrupted or completes. That is routine and
  no alert; `status` lists such sessions under `deferred` once they have run
  longer than intervalMinutes, and the admin page counts them. The recovery
  copy of an earlier session waits in the same way while another run works on
  its issue. A pause that
  ends between scans can be superseded. Already sealed snapshots remain
  queued. Factory snapshots run on config or release changes and daily.
  [Planned migration](#planned-migration) requests the final checkpoint
  automatically. For a [manual move](server-setup.md#fence-the-old-runner-and-activate),
  run `factory-backup run --checkpoint` on the fenced source. Verify the new
  object and all required session copies separately. The latest successful
  upload may be for another object.
- Set `backup.heartbeatUrl` to a private healthchecks.io ping URL. After
  each pass without alerts the worker pings it; after alerts or an error it
  pings `URL/fail`. Give the check a one-minute period and a grace period
  such as ten minutes, so a stopped timer, broken credentials or a full disk
  reach you. The admin page shows the last verified copy, open work and
  alerts under **System → State**. Times in `factory-backup status` are Unix
  milliseconds. Failed captures or uploads, unverified work older than
  staleMinutes and low disk space generate alerts. Check credentials,
  available space, Git state and [quarantine](local-archives.md). Resolve
  the cause and restart the oneshot. Retries back off from one to 60
  minutes. `run --checkpoint` waits for a running pass and retries everything
  at once. Low space blocks
  new captures. Uploads of sealed files continue.
- A session whose recoverable capture is rejected for good (size limits,
  symbolic links, quarantine) or whose repository no longer has backups
  keeps its workspace after merge. Release that hold explicitly:

  ```sh
  factory-backup release "$id"
  ```

  With backups requested it requires a verified history (or metadata) copy
  of the session's current state that reads back intact. It records who
  released it and why in `backup-released.json` in the session folder,
  stops the worker from retrying the recoverable capture of that state and
  prunes a merged workspace at once. It waits for a running pass.
- The private `archives/worker.json` under dataDir records requests, opaque
  keys and receipts. No secrets are needed to inspect status. Keep it with
  the local sealed files. An endpoint or bucket change requires a planned
  migration. The worker refuses to reuse receipts at another destination.
  Drain pending work before disabling or narrowing policies. A factory
  capture sealed but not yet uploaded when the repository list changes is
  dropped with its local file; the next capture covers the new list. A blocked
  upload can leave cleanup pending. Investigate before releasing any guard.
- Repositories in repos default to history. Use off to omit session and
  activity records (the factory configuration still lists repo names),
  metadata for session and attempt records only, or recoverable for a
  separate history and Git recovery pair. Only explicit native inclusion
  adds eligible provider state. Old pruned workspaces cannot be recovered.
  The producer's size, Git and screening limits still apply.
- Lifetimes are in days from scheduling, recorded per copy. Omitted session
  lifetimes default to 7 days local and 30 days remote for recovery copies,
  30 days local and 365 days remote for history. Keep recovery for less time
  than history. The factory defaults are shown above. Records of copies that
  are gone both locally and remotely leave `worker.json`; the newest record
  per session and kind stays so the same state is not captured twice. The
  latest paused and factory remote copies wait for a verified successor. The
  recovery copy of a check whose hidden scenarios its issue still needs is
  kept as well.
  Local session history follows sessionLocalDays independently. Merge
  prunes eligible working data only after the required remote checks.
- Leave provider expiration disabled under `factory/v1/`. The worker
  expires ordinary copies under `regular/`. Session preservation uses
  `keep/` indefinitely. On promotion the worker copies surviving regular
  objects to fresh keys, checks readback and only then retires the old
  keys. Wait for a successful pass before relying on promotion. Previously
  preserved copies stay protected even if future captures are unpinned.
  Consider an [indefinite R2 bucket lock](https://developers.cloudflare.com/r2/buckets/bucket-locks/)
  scoped to `factory/v1/keep/`. A lock over regular keys blocks expiry and
  probe deletion. Without a lock a compromised write credential could
  delete backups. Neither a lock nor preservation recovers expired bytes.

## Planned migration

For a move between two available hosts, follow [planned migration](server-setup.md#planned-migration-with-both-hosts-available).
Both hosts use the same backup endpoint, bucket and region. Keep backups
enabled on the source. The destination needs list and read access during
preparation and its own working write credentials and capture keys before
startup. The source never needs the private recovery key.

The source first runs a backup pass and refuses the handover while alerts
remain, without stopping anything. Then it drains and stops its Factory
services, takes a fresh checkpoint
and reads back the selected session and factory objects. It writes a signed,
encrypted manifest under `factory/v1/handover/<uuid>.sfa`. The destination
checks the ticket, bucket, object identities and hashes before activation.
A manifest expires **24 hours after publication**. Expiry prevents activation
and leaves the object in R2. Ordinary backup listings and retention exclude
these manifests. For an expired handover, prepare a new ticket and repeat
handover with the source still fenced.

The destination records progress in the root-only
`/var/lib/software-factory-migration/journal.json`. A `starting` or `running`
phase means work may have begun. Keep the source fenced. Trial imports and
Git mirrors are temporary. The final handover determines what moves. A repository excluded by archive policy, an expired history or
missing native state cannot be recovered by the migration command.

## Clean-host discovery drill

For recovery after total loss, follow [Recover or move a
factory](server-setup.md#6e-recover-or-move-a-factory). The isolated
`factory-backup drill REPORT.json` uses fixtures. The procedure below reads
real objects and checks which recovery materials still work.

On a separate trusted host install the CLI and configure just the destination
and Infisical access (prefer read-only for discovery). Keep scheduling off.
No local queue or signing key is required. Object names expose only the
retention class and a UUID. The signed, encrypted manifest travels inside
each object. Listing reveals sizes and timestamps to bucket readers.

If this host may hold recovery keys temporarily, set
`FACTORY_ARCHIVE_IDENTITY` and `FACTORY_ARCHIVE_VERIFY_KEY` to trusted
file paths. Run `factory-backup inventory` for a private JSON Lines listing
of authenticated metadata. Select the recovery point by creation time and
identity. To keep the keys entirely offline, download the sealed objects
and verify them on the isolated machine instead.

```sh
umask 077
mkdir drill && cd drill
factory-backup list > keys
while read -r key; do
  factory-backup download "$key" "${key##*/}" || exit 1
done < keys
```

Move the ciphertext to the offline verification machine. Set
`FACTORY_ARCHIVE_IDENTITY` and `FACTORY_ARCHIVE_VERIFY_KEY` to trusted
file paths. Run `factory-sessions inspect-archive FILE` on each file.
Select by authenticated kind, session, repo and creation time. Run
`factory-sessions verify FILE` with `--base-repo CLONE` when a Git delta
requires pushed history. Follow [offline staging](local-archives.md).
For an actual host loss, keep the original downloaded recovery file.
Follow [Activate one paused session](local-archives.md#activate-one-paused-session)
on the replacement host. The operator must provision its configuration,
credentials and images separately. A paused session needs its own
recoverable snapshot. The factory archive contains no job workspace.

The in-memory S3 fixture in `runner/backup.test.ts` generates fresh
encrypted factory and history objects and discards the live directory
before discovery. It also exercises a Git recovery pair on Linux. Run
`node --test runner/backup.test.ts` without cloud credentials.
