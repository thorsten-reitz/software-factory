# Factory session files (v1)

A session records one phase of an issue using one role and execution configuration.
Each container execution is an attempt. The host can read the history without a
model, CLI, database or checkout. This release adds the store and inspection
commands only. The scheduler will start creating sessions in #108 and agents
will supply checkpoints in #109. Existing jobs and timelines are unchanged.

## Inspect a session on the host

Run setup to install the host-only wrapper. It uses the runner's config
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

## Read the folder

Open `<dataDir>/sessions/<sessionId>/SESSION.md`. UUIDs identify sessions
globally. Repository names, issue numbers and native IDs never select a path.
The stable level-two headings are **Objective**, **Execution**, **Outcome**,
**Progress**, **Decisions**, **Outstanding work**, **Limitations**,
**Verification**, **Commits and PRs** and **Attempts**. Use relative links
to evidence and handovers. The store seeds this outline. #109 fills it in,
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
  Cleanup and scheduling are separate responsibilities.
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
After a host crash, stop writers, check live containers and compare the manifest
with any orphan attempts or finalised attempt facts before clearing a stale
`.writing` directory. Do not delete unreferenced work or infer permission to
resume from a Markdown checkpoint. Hidden staging folders are excluded from list.
