# Factory session files (v1)

For encrypted capture, offline staging and activation after host loss,
see [Local factory archives](local-archives.md).

A session records one phase of an issue using one role and execution configuration.
Each container execution is an attempt. The host can read the history without a
model, CLI, database or checkout. The host reserves a session and attempt before starting Docker. The container's
`sf.session` and `sf.attempt` labels map back to the active issue state.
Existing timeline and metrics identifiers remain valid.

## Inspect a session on the host

Setup and every rollout install the host-only wrapper. It uses the runner's config
(`FACTORY_CONFIG`, default `/etc/software-factory/config.json`) and dataDir.
From a checkout, `bun scripts/factory-sessions.ts` accepts the same arguments.

```sh
factory-sessions list
factory-sessions show "$id"
factory-sessions inspect "$id"
factory-sessions preserve "$id"
```

List and show print ID, issue, phase, driver, model, state, attempt count,
last update and preservation status as tab-separated fields. Inspect returns
validated session and attempt metadata as JSON. None prints task text, logs,
prompts or transcripts. Preserve protects the record from normal expiry.
A missing ID, unexpected schema or invalid record returns a nonzero exit code.
List still prints every valid session and reports each invalid one on stderr
as tab-separated ID, `invalid` and reason, so one damaged record never hides the others.

## Preview a session export on the host

Use the root-only `factory-sessions` command in a private shell. It reads local
history offline, needs no backup receipt or publication token and writes only to
stdout. To propose the files on GitHub, use the [Admin UI](#export-a-session-through-a-pull-request).

To approve a source already listed in `repos`, add a `sessionExports` entry to
`config.json`. Enable it only if the original issue text and eligible build
reports may appear in previews. Factory archives leave this approval out, so
[add it again for a move](#exports-and-a-move-to-another-host).

```json
{
  "sessionExports": {
    "open-fitness-framework/off-evaluator": { "enabled": true }
  }
}
```

Choose a completed, non-quarantined session ID from `factory-sessions list`.

```sh
factory-sessions export-preview "$id" | jq '{path, digest, omissions, diagnostics}'
factory-sessions export-preview "$id" | jq -r '.files[].path'
factory-sessions export-preview "$id" --bundle | jq -r '.preview.overview'
```

The default JSON preview includes the exact README, file paths and byte counts.
`--bundle` wraps it in `preview` alongside a `files` array with the full `path` and
`content` of each file.
Review both the omissions and the actual contents before sharing. Keep previews
and bundles out of CI logs.

A safety refusal produces no partial bundle. It names the rule, the source and
the line, such as `host path in task.md, line 14`, and never repeats the matched
text. The task snapshot is immutable, so a session whose task is refused stays
on the host.

The path rule knows the usual system folders and the job's own folders. API
routes such as `/v1/reports` pass. Look for folders of your own, such as
`/custom/host/config`, during the review.

Read `README.md` first. Relative links lead to the task, decisions, sanitised
`session.json`, numbered attempt summaries and verification. The overview says how
the run ended, and `result` in `session.json` holds the matching word: `approved`,
`waiting`, `question` or `rejected` for a check, `built`, `updated`, `reverify` or
`question` for a build, and `passed`, `unresolved`, `rework` or `question` for an
acceptance. It is absent if the run left no usable report. The builder's report
and assumptions are separate from runner-confirmed checks. Private handovers
and their derived notes, check and acceptance reports, scenarios, native history,
logs and workspaces stay on the host.

Titles, reports and assumptions wrap as plain text. Only text the author marked
as `code` keeps its formatting, and links, mentions and formulas appear as code.
The task and build instructions stay in a code block, with lines over 90
characters broken between words.

Two optional **build-only** flags each require approval on the source entry.

- `--prompts` requires `"prompts": true`. It includes build instructions without
  comment history or local input paths.
- `--evidence` requires `"evidence": true`. It adds check names and exit codes
  for the verified final commit. Commands and log tails stay private.

The path `sessions/<repo>/<issue>-<slug>/<phase>-<sessionId>/` uses the original
task title, so later GitHub edits leave it unchanged. The `sha256:` digest
covers the UTF-8 bytes of the compact JSON array of `[path, content]` pairs
sorted by full path. Limits are 1,000 attempts, 500 detailed checks and 4 MiB
of rendered file content per session.

## Export a session through a pull request

In the Admin UI, open the issue, find the completed session and choose **Export
session**. The board lists finished issues for seven days, under **Closed**.
Select a destination and optionally supply a short PR description.
For a build, the available checkboxes depend on both repositories' policies.

Choose **Preview export**. The preview shows the destination, visibility, base
branch and commit, folder, digest, exclusions and findings. Use the file list to read the
exact Markdown and JSON. Review every file and the description for confidential
material, including unusual local paths. Anyone who can read the destination can
see the new branch even if the PR fails to open. **Create pull request** publishes
the reviewed files on a separate branch. A person reviews and merges the PR on
GitHub.

### Enable an approved destination

Add the following entries to the host's `config.json`, merging any existing
source policies. The example lets two monitored repositories share a context
repository. The evaluator can also propose documentation in its own repository.

```json
{
  "sessionExportDestinations": {
    "context": { "repo": "wetransform/off-cc", "path": "sessions/{repo}", "evidence": true },
    "project": { "repo": "open-fitness-framework/off-evaluator", "path": "docs/sessions/{repo}" }
  },
  "sessionExports": {
    "open-fitness-framework/off-evaluator": {
      "enabled": true, "destinations": ["context", "project"], "evidence": true
    },
    "open-fitness-framework/off-gateway": {
      "enabled": true, "destinations": ["context"]
    }
  }
}
```

- The destination can be outside `repos`. Use a short name such as `context`.
  The default folder is `sessions/{repo}`. You may prefix `{repo}` with one to
  five folders of letters, digits, hyphens or underscores, for example
  `docs/sessions/{repo}`. The placeholder expands to the source repository name.
  In a project with a delivery pipeline choose a folder that counts as
  documentation, such as `docs/`. The pipeline treats the default `sessions/` as
  code, runs every check and deploys staging after the merge.
  The destination's default branch is always the PR base. A branch override or
  direct-write setting invalidates the destination.
- Both entries must explicitly enable `prompts` or `evidence` before that option
  is offered. The operator must then select it. The CLI preview alone gives no
  publication rights. Factory backups omit both approval lists.
- A private or internal source may export to itself or to an approved private
  repository. A public source may export to any approved destination that
  passes the access checks. Approve cross-owner destinations only after
  reviewing their audience.

### Access checks

Use the existing [GitHub App setup](server-setup.md#github-apps-and-infisical) for both owners. Install
the corresponding App on each repository, including a context repository that
the factory does not monitor. The host uses the existing key mapping, with
Contents read on the source and Contents and Pull requests write on the
destination for publication. Each token is scoped to one repository and revoked
after use. There is no additional user token, job credential or backup setting.

The signed-in GitHub user must be in `admin.users`, trusted for the source as
for session recovery, and have effective write access to the destination
(including maintain or admin). The host checks the
[collaborator permission](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user)
for the login supplied by the authenticated proxy. Keep the Admin service on
loopback behind that proxy. This flow creates a branch in the destination.
Fork-only contributions are outside its scope.

The explicit PR flow remains available for ordinary FOSS and Off work. A
mandatory policy on either repository or a session restriction holds this
legacy path. This also applies to destinations outside the monitored list.
The audience includes everyone who can read that repository, including future
readers. Approval covers the repository identity and visibility at review.

The commit and the PR are titled `docs: add factory session <sessionId>`, so they
pass a check for conventional commits.

### Retry a publication

- If no destination appears, check both approval lists, repository visibility,
  the App installations and your write access. GitHub lookup failures hide
  affected destinations. Repository rules may still reject a branch or PR.
- The page gives a general message. The host logs the actual reason, such as a
  missing App, a missing permission or the GitHub request that failed. It also
  logs each publication with its PR. File contents and tokens never appear there.

  ```bash
  journalctl -u software-factory-admin -o cat | grep session-export
  ```

- Previews expire after 15 minutes. The host rechecks source trust, personal
  destination permission, repository identity, visibility, base commit, branch,
  folder, settings and reviewed files before uploading the tree, creating the
  commit, creating the branch and opening the PR. A change stops the next
  write. Earlier uploads may remain visible. Review a new preview after an
  upgrade or a change to the base, selection, files, description or audience.
- After a refusal choose **Edit selection**. The page asks for the destinations
  again and keeps your options and description if the destination is still
  available.
- After an interruption, check the session history. If there is no PR link,
  inspect the destination for earlier uploads. A host log entry with
  `publication` set to `unconfirmed` means a write was attempted and the
  host cannot confirm the complete export. When safe to continue, preview
  the same selection and publish again. The factory checks
  `factory/export-<sessionId>`, its commit, the files and existing PRs.
  It can finish an interrupted proposal or return the original PR, including a
  closed one. A changed file, conflicting path or unrelated branch stops the
  operation. Inspect the destination on GitHub before taking further action.
  The factory never force-pushes, reopens or merges the PR.
- The host records the operator, session, destination, path, digest, request
  time and confirmed PR link under `<dataDir>/admin/session-exports/`. A retry
  that finds a PR also records who reconciled it. Only confirmed links appear
  in session history, subject to current access. Publication and removal of
  exported files leave backup receipts, retention and restore eligibility
  unchanged. Local cleanup leaves the remote documentation intact.

### Exports and a move to another host

Open PRs and exported files stay on GitHub and don't depend on the host or its
domain. Two things stay behind, because backups leave them out:

- **Approvals.** Add `sessionExports` and `sessionExportDestinations` to the new
  host's `config.json`, either before `factory-migrate prepare` or after the
  activation. Keep the GitHub App of every destination owner, including owners
  without a monitored repository.
- **Links in the session history.** To keep them, copy
  `<dataDir>/admin/session-exports/` as root after the activation. An `admin`
  folder that exists earlier blocks the activation. Without the copy, preview and
  publish the same selection again. The factory finds the original PR through its
  branch, creates nothing new and records the link under your name. This needs
  the same GitHub App, folder and options as before.

## Read the folder

Open `<dataDir>/sessions/<sessionId>/SESSION.md`. UUIDs identify sessions
globally. Repository names, issue numbers and native IDs never select a path.
The stable level-two headings are **Objective**, **Execution**, **Outcome**,
**Progress**, **Decisions**, **Outstanding work**, **Limitations**,
**Verification**, **Commits and PRs** and **Attempts**. Use relative links
to evidence and handovers. The store seeds this outline. The runner fills it in,
including interruptions and any stale or missing evidence.

| Relative path | Contents and ownership |
|---|---|
| session.json | Host manifest, current lifecycle and ordered attempt IDs |
| task.md | Original task snapshot with recognised credentials removed. SHA-256 covers the stored UTF-8 bytes |
| decisions.md | Agent-authored choices, alternatives and rationale |
| attempts/<id>/attempt.json | Host facts including attempt, continues, CLI version, image digest, optional native ID, timing and outcome |
| attempts/<id>/prompt.md | Effective instructions with sensitive inputs excluded |
| attempts/<id>/handover.md | Agent progress, outstanding work, limitations and next steps |
| attempts/<id>/report.json and steps.jsonl | Structured report and individual step events |
| evidence/ | Verification bound to the tested Git revision |
| native/ and workspace/ | Optional private provider data and checkout. Both can be absent when reading history |

The last four rows are populated by execution and reporting integrations.
Agent claims cannot replace observed test outcomes, Git SHAs or runner state.
See the first test in [sessions.test.ts](../runner/sessions.test.ts) for a
complete two-attempt folder including a provider interruption.

## Store contract

`new SessionStore(dataDir, { "owner/repo": 14 })` snapshots a per-repository
local lifetime in days on creation. Omission means no expiry. The data directory
must already exist and be trusted. It may be a symlink, for example to a data
disk; links below it are refused. Only the host may write the store, manifest,
attempt directories and their ancestors. Do not mount these into jobs. Pass
only approved text to the API. The runner's credential redactor is a fallback,
not a general secret scanner. Never pass authentication stores, environment
dumps, signing keys or provider folders as inputs.

- Create binds repo, issue, phase, role, originalMode, driver, model and effort.
  Use `default` for unspecified effort. A changed model requires a new session.
  A retry can reference the old session via parentSessionId without copying history.
- Record the existing timeline attempt key with recordAttempt. A new attempt
  must have outcome `running` and no end time. A continuation
  points to the immediately preceding interrupted attempt via continues. Use
  finishAttempt to finalise a running attempt. The host updates status separately
  after reconciling the result. Only lifecycle, Git refs, preserve and pendingBackup
  can change through update. Timestamps use UTC ISO strings with milliseconds.
- canExpire is a policy check only. It protects active, paused, preserved and
  pending-backup records. The retention clock starts at the last host update.
  Merge marks eligible sessions for expiry. The runner checks again hourly.
- eligibleFor checks an artifact and every contributing source. Pass the full
  provenance of derived text. Unknown or private inputs remain private. Scenario
  access is limited to matching acceptance after check. Verification also needs
  an exact revision match. Export eligibility still requires sanitisation and
  authorisation. Never treat a summary as a way to bypass source restrictions.

## Compatibility and interrupted writes

Both JSON record types require schemaVersion 1. Readers reject unknown versions,
unexpected fields, mismatched IDs and invalid references. Keep unsupported
originals intact and migrate copies when a compatible reader is available.

Creation publishes a staged directory by rename. Metadata replacements use
flushed temporary files and same-directory rename. This gives atomic visibility
per file. A session and its attempt files are not a single transaction.
Every writer lock records its process, process start time and host in
`.writing/owner.json`. After a crash or an out-of-memory kill, compare the
manifest with any orphan attempts or finalised attempt facts, then run
`factory-sessions unlock "$id"`. It refuses while the recorded process still
runs on this host. A lock without owner record or from another host needs
`--force` after you have made sure nothing writes the session. Do not delete
unreferenced work or infer permission to resume from a Markdown checkpoint.
Hidden staging folders are excluded from list. `list` and `show` print a final
`quarantined` column (see [local archives](local-archives.md)).

## Runtime and migration

Roll out the job image, playbook and runner together. Pause scheduling and
drain old work where possible. Keep the existing data directory and back it up
before upgrading. The host needs permission to create private directories and
assign the image UID to individual mount sources. Use one runner per data
directory. Never mount the entire session into a container.

- Each attempt gets a new `/work`. Only native Claude state and the checkout at
  `/work/repo` survive a same-session continuation. A fresh retry clones again.
  The runner reuses successful build evidence only for the tested PR head.
- The checker writes private scenarios. The host associates its ID with a
  digest of the specification: the referenced spec path and contents, or the
  issue body when there is no spec file. Title edits and comments do not count.
  Acceptance receives that directory read-only. If the specification changed
  since check, acceptance gets no scenarios and derives them from the current
  spec, as it does without a check. The runner logs `scenarios:stale`.
  Build never receives scenarios, raw handovers or old work trees.
- A known live container keeps its existing mounts until it finishes. Checks
  that can fail without side effects (inputs, scenario folder, GitHub token) run
  before the reservation. An error after the reservation but before `docker run`
  rolls the start back: a fresh session is closed as failed with the reason, a
  continuation returns to paused and stays resumable. The issue then continues
  as before (next tick, or one automatic restart of a lost run). A failed
  `docker run` is ambiguous: the reservation stays until the next successful
  Docker inventory confirms absence. A failed launch without job evidence
  rolls back. If there is evidence of execution the recovery rules below apply.
  Never manually start a second writer. A reservation that does not match its
  session or container blocks only its own issue (`session:reconcile-error`).
- Legacy jobs without session labels finish through the old reader. Before
  fresh work or merge cleanup, old jobs and scenarios move under
  `<dataDir>/quarantine/`. An unbound legacy pause becomes failed and requires
  a fresh retry. Inspect quarantined data privately, retain it until reviewed
  and never import it as a shared checkout.
- At merge the runner removes the recoverable working data of every finished
  session of the issue: `workspace/`, `native/` and each attempt's `work/`
  (raw container output and transcripts). The history stays: `SESSION.md`,
  manifests, task, decisions, prompts, handovers, reports, steps and evidence.
  Active, paused, preserved and pending-backup sessions keep everything.
- Configure `"sessionLocalDays": { "owner/repo": 14 }` in config.json to also
  delete the history that many days after the last update, once merged. Zero
  allows immediate expiry at merge. Omission keeps history indefinitely.
  Preserve and pending backup flags override expiry. A locked or damaged session
  is skipped and logged as `retention:error`; the others continue.
  Sessions of issues that are never merged and quarantine have no automatic
  expiry. Monitor disk usage.

## Resume or retry an interrupted phase

When a provider limit clears, the runner checks the paused session. An eligible
continuation creates a new attempt with `continues` in that session, even if
the configured default has changed. It uses the recorded model, effort, role
and original mode. An update stays an update, including its prompt, permissions,
verification, completion rules and reporting. The attempt gets fresh job
credentials and output files. Ordinary replies cannot override the cooldown.

To start over instead, an authorised user can post **`/factory retry`** as
the entire latest trusted comment on a paused issue. Global holds, repository
pauses and usage limits still apply. The new session records `parentSessionId`,
uses the current phase settings and clones committed state. The old checkout,
native conversation, private handovers and conclusions remain separate. The
replaced paused session is marked `stopped` once the retry has started, so merge
cleanup and backup lifetimes apply to it; its files stay inspectable. Use
this path to switch models. It also works when the paused session can no
longer be resumed or read; a previous session that is gone or unreadable is
simply not linked. The existing failed-issue reply path also creates a fresh
session.

Check the runner log for `session:recovery` with action, stable code and reason.
A blocked continuation leaves the session paused for inspection or explicit
retry. The runner posts one localized comment per reason code on the issue,
naming the reason and pointing to `/factory retry`, and checks again every
15 minutes (at once after `/factory retry`). Host checks include the task
revision, attempt chain, Claude Code version, native session ID, checkout
branch and acceptance head. A rebuilt job image (rollout or project image)
does not block a resume while its `claude --version` matches the interrupted
attempt; the runner reads it from the new image before launching. A private `runtime.sha256`
in the session root binds the workflow, provider credential and GitHub identity
and permissions. It stays outside job mounts and archives. A recoverable
capture can include a session-specific proof derived from this digest in
the pause record. GitHub App token
renewal works under the same installation and scope. Rotating an opaque
provider or legacy GitHub token, including a renewed Claude token, requires a
fresh session until the account can be revalidated; the issue comment names
this cause. Roll out the runner and job image together. Existing
pauses without this binding or a final observation require a fresh retry.

The job container verifies the exact CLI version and compares the final Git
observation before starting the agent. The observation includes HEAD, the
index, tracked changes and non-ignored untracked content. Untracked content
beyond 128 MiB counts by name, mode, size and modification time instead.
Resume skips repository installation scripts to protect in-progress files.
Missing or inconsistent evidence stops startup. A stale Markdown handover
alone neither authorises nor prevents recovery.

## Recover a session from the admin page

After [activation from an archive](local-archives.md#activate-one-paused-session),
the restored pause waits for an explicit admin request. Neither restart,
cooldown expiry nor an issue comment starts it. A retry-only restoration
keeps the original history available for review.

Select an issue in the timeline and open **Sessions** in its history.
You need an admin login trusted to answer for that repository, just as for
a board action. The history shows each retained session and its original
phase, role, mode, driver, model and effort. **Inspect session** expands
a plain-text summary built from host records. It includes attempts, their
continuation links, the last observed commit and any runner build check.
The admin API excludes the private Markdown notes, native conversations,
prompts, logs, credentials and hidden scenarios.

Checkpoint age describes the last handover. A checkpoint is current when
its fingerprint matches the final observation of the latest attempt.
An older attempt or changed workspace makes it stale. Without both
observations, freshness is unknown. The runner checks the actual workspace
separately.

- **Resume** continues the interrupted attempt in the original session.
  The runner keeps the original model and effort even after a configuration
  change. It checks the image, CLI, account, permissions and Git state again.
  Wait for a cooldown to expire. After an authentication failure, verify the
  account first: the button confirms it, like `/factory resume` on the issue.
- **Retry** starts a linked session in a clean checkout of the current
  committed branch. The original session keeps its local changes and native
  history. Choose a model from the factory configuration. The retry uses
  the current phase effort. An explicit provider rejection of the original
  model blocks continuation and removes that choice from this retry list.
  If no alternative is configured, configure one first.
- An issue on hold after a move offers neither action until you
  [release it](server-setup.md#release-held-issues) on the board.
- Completed and stopped sessions are read-only. For an uncertain publication,
  inspect the issue and pull request before deciding to retry.

Confirm the action once. The page queues one private request per issue in
`<dataDir>/recovery/`. It waits as long as necessary for a free slot or for
the end of a usage limit, a hold or a repository pause, so you can choose
another model for a retry during a usage limit. **Withdraw request** removes
it while it waits. While a request waits, the session does not resume by
itself.

Right before launch the runner checks the operator, current attempt,
specification, GitHub issue, branch and PR again. Something relevant that
changed meanwhile, such as a push, a merge or a comment from the factory or a
trusted person, refuses the request. Other comments and a changed title do
not. A stop also removes it. An error before anything is reserved, such as an
unreachable GitHub, keeps it for the next pass. If a retry has to be rolled
back before its container starts, the runner starts it once more with the
chosen model, then marks the issue failed. The session shows why its last
request did not run; the runner log has it as `session:request`.

The page rechecks eligibility once a minute. Deploy the admin service and
runner together. The admin service needs no provider credentials.

## After a crash or provider outage

- Restart with the original data directory. A matching container keeps running.
  Conflicting reservations block scheduling. Operator stops are recorded before
  killing a job. Holds and repository pauses still prevent launches.
- The runner checks the active reservation against a fresh Docker inventory.
  If a container disappeared, it uses an exit observation or the latest
  attempt checkpoint. The container must reproduce its Git fingerprint before
  resuming. With no trustworthy evidence, inspect the files and explicitly
  retry. No Git commands run against the job checkout on the host.
- Lost work and transient provider errors use per-issue delays of 1, 5 and
  15 minutes, within the existing total continuation budget. Usage limits
  still pause the whole provider. Authentication failures wait for an
  authorised `/factory resume` after checking credentials. A different token
  requires a fresh retry under the existing identity policy.
- Before resuming, the runner compares the current specification, remote
  branch, open PR and comments with the saved launch state. A build may
  resume after its own work: a branch head that equals the HEAD or the pushed
  branch recorded with its last observation, and a first PR opened by the
  factory's account. Acceptance also checks CI and the original head. A foreign
  push, any comment on the PR, another remote change, an older
  pause without a baseline, multiple matching PRs or incomplete comment
  history (more than 100 comments) can prevent automatic recovery.
- New App jobs queue numbered reports in the attempt's work directory. The host checks
  the attempt, spec and applicable PR head before recording a pending delivery.
  It posts PR evidence first, then the issue comment, then updates the label and board.
  A restart checks each destination for the exact text and controller receipt.
  A missing receipt after an uncertain POST is checked again after three minutes.
  A changed target or conflicting receipt blocks publication for operator review.
  [Upgrade the image before the runner](server-setup.md#rolling-out-host-publication).
- Login mode and attempts started by older runners keep direct publication. The image writes
  `report-intent.json` before changing labels and `report-sending` right
  before the comment. Until then the agent can repeat the report, for example
  after a failed label change, and the runner treats nothing as published. The
  image appends a hidden attempt identifier to the issue and any acceptance comment. The runner recognises
  an already published result by the factory account, marker, attempt,
  transition and applicable PR and verification evidence. Normal build and
  CI checks still apply. Inspect the issue, PR and actual branch before
  using `/factory retry` when publication is uncertain.
- Other runner status changes use the existing `delivery` record in issue state.
  After a POST with an unknown result the runner waits three minutes and
  reads the complete comment list. A matching factory receipt clears the
  record; if it is missing, the comment is sent again. The wait doubles with
  each try, up to an hour. The log shows `session:recovery` with
  `uncertain_write`. In rare cases a comment can appear twice.

## Report progress privately

Write a complete snapshot outside Git. For example, from the job container:

```sh
cd /work
cat > handover.md <<'EOF'
## Completed
Added parser tests.
## Decisions
Kept the public signature for existing callers. A new API would require migration.
## Outstanding work
Handle missing input.
## Limitations
Integration tests still pending.
## Next steps
Run factory-verify after the fix.
EOF
factory-report checkpoint --file handover.md
```

This local command requires a regular UTF-8 Markdown file in the current
directory, at most 64 KiB. Checkpoint after planning, major changes, before
long verification or clarification and before the final report. Each valid
update replaces the previous snapshot atomically. No GitHub writes or status
changes occur. The runner imports the latest valid note on polling and at exit.

The job helper records HEAD, dirty state and the workspace fingerprint
described above separately from the agent text. Missing exit observations
after a crash imply uncertain freshness. The host never invokes Git inside
an agent-controlled checkout.
Treat these snapshots and Markdown as private, untrusted information. Only
the host's build check can record a verified pass. Nothing here authorises a
resume or export. Run the Docker boundary test on Linux with
`FACTORY_DOCKER_TEST=1 node --test runner/session-work.test.ts`.
