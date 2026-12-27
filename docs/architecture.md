# Architecture: Software Factory

**As of:** commit `4d1f9e4` on `main`, 2026-12-10

This document describes the system as it is on the default branch, not plans. It stays at about 300 lines; a topic that needs more room gets its own file under `docs/` and a link. Decisions that bind later features are in [decisions/](decisions/); decisions of a single feature are in its `design.md`. Maintained with `/document-architecture`: running it again checks this document against the code.

## 1. Context

The Software Factory turns GitHub issues into reviewed pull requests, around the clock, on a server of its owner. A long-running runner polls the issues labelled `factory` in the bound repos and hands each one to Claude Code agents in throw-away containers: one run checks the spec, one builds, an independent one accepts. The human writes specs locally, answers questions on the issue and merges; the factory never merges.

```mermaid
flowchart LR
  owner["Owner and allowed users"] -->|"specs, answers, merge"| github["GitHub: project repos, issues, PRs, board"]
  owner -->|"/init, /write-spec, /to-factory"| local["Local skills on the owner's machine"]
  local --> github
  owner -->|"admin page, SSH"| server["Factory server: runner, job containers, admin page"]
  server -->|"labels, comments, PRs via gh"| github
  server -->|"agent runs"| claude["Claude API"]
  server -->|"reads alerts"| monitors["healthchecks.io, Grafana"]
  github -->|"CI and deploys of projects"| pipelines["factory-pipelines"]
```

| Neighbour | Relation | Repo / link |
|---|---|---|
| Project repos | The factory builds in them: issues, branches `factory/<n>`, PRs, `.factory/setup.json` | bound with `scripts/add-repo.sh` (on the server or from the admin page), listed in `config.json` → `repos`, held with `paused` |
| GitHub Projects board (optional, #77) | One board for all repos; where one is configured and reachable, the runner keeps the column (`Status`) and the field `Step`. Without one, status is in the labels and on the admin page | `config.json` → `project` |
| Claude Code / Claude API | Runs every agent, with the owner's subscription token or an API key | [code.claude.com](https://code.claude.com/docs/en/authentication) |
| factory-pipelines | Reusable CI/CD workflows, host scripts and templates; the build agent copies its templates into projects | [thorsten-reitz/factory-pipelines](https://github.com/thorsten-reitz/factory-pipelines) |
| factory-template | Template for new project repos (`scripts/new-project.sh`, overridable with `FACTORY_TEMPLATE`) | [thorsten-reitz/factory-template](https://github.com/thorsten-reitz/factory-template) |
| healthchecks.io, Grafana | Heartbeat of the runner; alerts become `incident` issues (read-only) | `config.json` → `heartbeatUrl`, `incidents` |

## 2. Building blocks

```mermaid
flowchart TD
  ops["Server setup"] --> runner["Runner"]
  ops --> admin["Admin page"]
  ops --> image["Job image"]
  admin --> runner
  runner --> image
  image --> playbooks["Playbooks"]
  image --> workflows["Workflow skills"]
  image --> conventions["Conventions"]
  image --> localskills["Local skills"]
  localskills --> conventions
```

An arrow means "may depend on". A dependency that is not drawn is not allowed.

| Building block | Path | Responsible for | Public part | May depend on |
|---|---|---|---|---|
| Runner | `runner/` | Polls the issues, starts and evaluates the agent containers, sets labels, board and comments, keeps previews, the incident intake and the status in `features/INDEX.md`; runs the triage of dependency updates on request. Writes no code. | the exports of `runner/main.ts` (re-exported from the modules), `runner/strings.ts` | Job image (container contract, `image/hooks/protected-paths`) |
| Job image | `image/` | The container of every agent run: Claude Code, `gh`, git, Node, Python (uv), Chromium, the platform-check tools and gitleaks; entrypoints for job, preview, improvement and triage run; the git hooks | `factory-report`, `factory-verify`, `factory-screenshot`, `/factory/entrypoint.sh`, `preview.sh`, `improve.sh`, `triage.sh`, `/factory/hooks/` | Playbooks, Workflow skills, Conventions, Local skills (`check-rules.md` only) |
| Admin page | `admin/` | Web page for the owner: board per repo, active runs, runner log, hold and stop requests, rollout of a version and the way back to the previous one, restart, improvement run, triage requests for dependency updates, actions from the board (answer, request a change, retry, hand over an incident or a spec, confirm a prerequisite, release an issue held after a move), attaching, repairing, pausing, resuming and detaching repos with a read-only setup checklist per card (`admin/repos.ts`, #49). Changes no label, comment or container itself; config changes only through the server scripts it starts as units. | HTTP routes in `admin/main.ts` | Runner (it starts the server commands `factory-rollout`, `add-repo.sh` and `repo-control.sh` as units, without depending on their code) |
| Playbooks | `playbooks/` | Fixed rules of every agent run (`factory.md`, appended to the system prompt), of the improvement run (`improve.md`) and of the triage run (`triage.md`, its own short text, not a mode of `factory.md`); in a project with `docs/architecture.md`, every phase reads it and the records in force | the three files | – |
| Workflow skills | `workflows/starter-kit/` | How a feature is built: `architecture → build → qa`, templates, stack packs; keeps a project's `docs/architecture.md` and decision records current in the feature PR; reuses shared libraries named in `docs/stack.md`. Exchangeable via `config.json` → `workflow` | `workflow.md`, `skills/`, `stacks/` | – |
| Local skills | `local-skills/` | The human's side on their own machine: `/init`, `/write-spec`, `/to-factory`, `/document-architecture` | each `SKILL.md`; `to-factory/check-rules.md` is shared with the server check | Conventions |
| Conventions | `conventions/` | How factory projects are operated; templates for `docs/operations.md` and `.factory/delivery.json`; platform specs PROJ-1 to PROJ-7 | `README.md`, `templates/`, `specs/` | – |
| Server setup | `setup.sh`, `scripts/`, `deploy/`, `ops/` | Installs and operates the server: systemd units, commands `factory-*`, binding, pausing and detaching repos (`add-repo.sh`, `repo-control.sh`), the one writer of `config.json` (`scripts/lib/config.sh`), observability stack, admin infrastructure (oauth2-proxy, Caddy site), `factory-stats`, `factory-sessions` | the commands and scripts | Runner, Admin page, Job image |

**Runner modules.** `runner/main.ts` is the entry point (`bun run runner/main.ts`); the rest is split by responsibility. No module imports `main.ts`, and there are no import cycles.

| Module | Responsible for |
|---|---|
| `main.ts` | Start-up (config, job image, login, optional board, `runner.json`, exit code 78) and the main loop: `tick` (skips paused repos, #49), `tickRepo` (what comes next for each issue), `lostJob` |
| `config.ts` | `Config`, `loadConfig`, shared types (`Issue`, `Comment`, `Container`, `Phase`, `Mode`), `CONFIG_PATH`, `FACTORY_DIR`, `isPaused`, `REPO_NAME` (the one pattern for repo names, also in `scripts/lib/config.sh`) |
| `shell.ts` | Log lines (`log`) and external commands (`run`, `gh`, `docker`) |
| `jobfiles.ts` | Reading and writing files in job folders without following links, the container user, `redact` |
| `limit.ts` | Usage limit of Claude Code: reading the reset time, the lock `limit.json` |
| `control.ts` | Requests of the admin page (`hold.json`, `stop/`) and the runner state `runner.json` |
| `events.ts` | Status changes per issue (`events.jsonl`) |
| `language.ts` | Texts in the factory and project language, project language cache |
| `issues.ts` | Status labels, comments, markers, trusted comments, issue state `state/`, factory login |
| `dependencies.ts` | Waiting for other issues (status `waiting`) |
| `feature-index.ts` | Status in `features/INDEX.md` after the merge (direct commit or docs PR); reading its tables (`parseIndex`, also for the admin board and the hand-over from the board) |
| `board.ts` | GitHub Projects board (optional): set up when `project` changes (`ensureBoard`), columns, field `Step`, cards; state `off`, `ready` or `unreachable` in `runner.json`, an unreachable board reported once |
| `prompt.ts` | The assignment to the agent (`prompt.md`) and the language rule |
| `report.ts` | Structured report data (#46): validating report fields for the run summary (`reportData`), an answer of just a letter to a question with options (`chosenLetter`, `chosenOption`) |
| `report-events.ts`, `report-text.ts`, `report-publication.ts` | App reports (#99). Negotiate the image protocol, validate the attempt and outcome, format the report in the project language and reconcile issue and PR comments after interruption. |
| `jobs.ts` | Job containers: project image, `launch`, `finish` (evaluation, `runs/`, `metrics.jsonl`, end status) |
| `run-tokens.ts` | GitHub token per run in App mode (#76): permissions per phase and mode (`runPermissions`), the token file a container mounts (`runGitHub`), renewal before expiry and revocation at the end (`maintainRunTokens`, `endRunToken`), refused calls (`logRefusals`) |
| `screenshots.ts` | Uploads the screenshots of a run that cannot push (acceptance) to `factory-assets` after the run |
| `build-check.ts` | Check after a build: `verify.json`, protected paths, merge commits, commits of others; review update reason |
| `ci.ts` | CI gate: required checks and checks of a PR's head commit, the gate result per commit, review / return to the build / failure at the gate, CI-wait metrics, platform-spec detection; the request to GitHub to rebase a PR in review (`REBASE` only) |
| `previews.ts` | Previews per PR and the Caddy configuration; stops previews of repos no longer in `repos` (`pruneDetachedPreviews`) |
| `improve.ts` | Improvement run |
| `triage.ts` | Triage of dependency updates (#79): request files, the inputs the runner fetches, the triage container, validation of the verdict (`parseVerdicts`), the comment, the result per pull request, metrics |
| `actions.ts` | Actions from the admin board (#48): request files (`requestId`, `parseRequest`), the checks against the current state of the issue, the comments with the board marker, the label `factory` for an incident, the issue for a handed-over spec (`handoverIssue`), the release of an issue held after a move, the result per board item |
| `incidents.ts` | Incident intake (healthchecks.io, Grafana) and heartbeat |
| `pipelines.ts` | Bump pull requests for new releases of `pipelinesRepo` (#68): which version a repo calls (`pipelineCalls`, `compareVersions`, also for the admin board), the pure replacement (`planBump`, `bumpText`), the upgrade steps from the release notes, the hourly pass (`pipelinesPass`) and its state `pipelines.json` |
| `strings.ts` | All fixed texts in `de` and `en` |

**Rules:**
- The runner never writes code and never runs project code on the host; everything a project brings (install, checks, app) runs in a container. Its only writes to a project branch are asking GitHub to rebase a factory PR in review that is merely behind, the mechanical bump of the factory-pipelines version on a branch `factory/pipelines-<version>` ([record](decisions/runner-writes-no-code.md)), and the `features/INDEX.md` status after a merge.
- The admin page imports from the runner's modules directly (`config`, `shell`, `jobfiles`, `control`, `limit`, `jobs`, `previews`, `incidents`, `strings`, `triage`, `report`, `actions`, `feature-index`), never from `runner/main.ts`, and talks to the runner only through request files in the data folder (section 4).
- Two files are deliberately shared across blocks, so one rule has one source: `image/hooks/protected-paths` (read by the git hooks in the job and by the runner after a build) and `local-skills/to-factory/check-rules.md` (copied into the job's playbook and read by `/to-factory`).
- Instructions to agents (playbooks, skills, prompt) are in English; everything people read is written in the project language (`.factory/setup.json` → `language`).
- In project repos, the factory reads `docs/architecture.md` and records in force as binding and updates them in the same PR as the code; it never creates them where they do not exist ([record](decisions/architecture-records-bind-project-builds.md)).
- `factory-pipelines` is a separate repo: the factory and its agents only copy its templates at a pinned version; no block here depends on its code.

## 3. Key flows

### 3.1 The life of an issue

An issue moves through twelve statuses, kept as the label `factory:<status>`. The runner sets the running status. The agent reports progress and one outcome with `factory-report`. In App mode the runner validates the reports, writes the status label and posts the localized comments. In legacy login mode the CLI continues to publish directly. The runner reads labels, markers and the data folder on every tick (`pollSeconds`, default 60 s). [Issue lifecycle](issue-lifecycle.md) lists the triggers, markers and run modes.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> new : runner, label factory without status
  new --> checking : runner starts check run
  checking --> approved : agent approved
  checking --> waiting : agent waiting with needs
  checking --> question : agent question
  checking --> rejected : agent rejected
  approved --> working : runner starts build run
  waiting --> checking : runner, all needs merged or human comment
  waiting --> question : runner, a need closed or missing
  working --> accepting : agent built, runner checks it
  working --> question : agent question
  working --> review : runner, CI gate green after agent updated
  accepting --> working : agent rework or accepted while behind, runner reverify or CI red
  accepting --> review : runner, CI gate green after agent accepted or unresolved
  accepting --> accepting : runner, new commits on the PR
  accepting --> question : agent question
  review --> working : runner, change request, conflict or CI red
  review --> review : runner, GitHub rebases a PR that is behind
  review --> done : runner, PR merged
  checking --> paused : runner, usage limit
  working --> paused : runner, usage limit
  accepting --> paused : runner, usage limit
  checking --> failed : agent or runner
  working --> failed : agent or runner
  accepting --> failed : agent or runner
  state again <<choice>>
  question --> again : runner, human answer
  rejected --> again : runner, human comment
  failed --> again : runner, human comment
  paused --> again : runner, reset time or comment
  again --> checking : phase check
  again --> working : phase build
  again --> accepting : phase accept
  done --> [*]
```

**Legend.** “Agent” identifies the source of a report. In App mode only the runner publishes it. A human comment counts when the author is in `allowedUsers` or is the legacy host login for that repository (section 6). The runner also sets `failed` when a run ends without a valid end status, the CLI fails, the job times out (`jobTimeoutMinutes`), the admin page stops it, a run is lost twice, the usage limit hit five times, the build check fails (`verify.json` not green on the pushed commit, spec or scanner exception changed), the CI gate is red a third time since the approval, or it has no result after `ciWaitMinutes`. **CI gate:** no agent waits for CI; `review` is set only by the runner, when the acceptance has passed (or an update run is done) and the checks of the PR's head commit are green; until then the issue keeps its status and the board field `Step` shows "waiting for CI" ([issue-lifecycle.md, CI gate](issue-lifecycle.md#ci-gate)). Rejected and waiting always return to the check phase; question, failed and paused to the phase in the last marker.

| Status label | Board column | Meaning |
|---|---|---|
| `factory:new` | New | labelled, not checked yet |
| `factory:checking` | Checking | check run active |
| `factory:question` | Question | waits for an answer from a human |
| `factory:rejected` | Rejected | not buildable like this, spec needs revising |
| `factory:waiting` | Waiting | checked, waits for handed-over issues to be merged |
| `factory:approved` | Approved | check passed, waits for a free slot |
| `factory:working` | In progress | build run active or queued; field `Step`: Architecture, Implementation, Tests, or Waiting for CI after an update run |
| `factory:accepting` | Acceptance | acceptance run active or queued, or passed and waiting for CI (field `Step`: Waiting for CI) |
| `factory:review` | Review | PR ready for the human |
| `factory:done` | Done | PR merged |
| `factory:failed` | Failed | technically stuck |
| `factory:paused` | Paused | usage limit; resumes after the reset |

Other labels: `factory` (hand-over, set by the human or `/to-factory`), `incident` (alerts, set by the runner's intake, never handed over automatically), `deploy-failed` (set by factory-pipelines). Labels of the first version are migrated by the runner: `queued` → new, `triage` → checking, `investigating`/`implementing`/`verifying` → working, `pr` → review.

**Comment markers** (`<!-- software-factory:<status>:<phase> -->`, phase `check`, `build` or `accept`); the runner reads them only from comments of its own login, and matches `approved`, `review`, `rework` and `waiting` with any phase. A comment the runner posts for an action from the admin board (#48) starts with `<!-- software-factory-board: <login> <request id> -->` instead: it is not a status marker, and the comment counts as a human comment of the named login if that login is trusted (only when the factory's own login wrote it).

| Marker | Source | Effect |
|---|---|---|
| `claimed` | runner, first check run | none (once per issue) |
| `approved:check`, `rejected:check`, `question:<phase>`, `failed:<phase>` | agent | an answer restarts the phase in the marker |
| `waiting:check` plus `<!-- software-factory-needs: 12 15 -->` | agent | runner watches the issues listed |
| `accepting:build` | agent (`built`) | acceptance follows (platform spec: once the CI gate has a result) |
| `passed:accept`, `unresolved:accept` | agent (`accepted`, `unresolved`) | waits for the CI gate, then review |
| `updated:build` | agent (`updated`) | waits for the CI gate, then review |
| `cifailed:build` | runner (CI gate red) | build run in mode `ci-failed`; at most 2 since the last `approved`, then `failed:build` |
| `rework:accept` | agent | build run in mode `rework`; counts acceptance rounds (`maxReworks`, default 2) |
| `review:accept`, `review:build` | runner (CI gate green after a passed acceptance or an update; before #59 the agent) | resets the round count |
| `update:accept` | agent (`accepted` while the default branch moved) | build run in mode `update` |
| `update:review` | runner (PR in review conflicts, or is behind where GitHub cannot rebase it) | build run in mode `update`, once per default-branch SHA |
| `reverify:build` | runner (others pushed to the branch after verification) | build run in mode `reverify` |
| `moved:accept` | runner (App mode, the PR has other commits than the reported ones) | acceptance runs again for the new head, at most 3 times in a row |
| `paused:<phase>`, `failed:<phase>` | runner | resume or retry in that phase |
| `question:check` | runner (a needed issue is closed or missing) | waits for a human |
| `released:check` | runner (all needs merged) | check run in mode `dependencies-merged` follows |
| `acceptance` (PR), `preview` (PR) | agent, runner | none |
| `triage:<sha>` (PR of a dependency bot) | runner, after validating a triage verdict (#79) | none; the board reads the result from the data folder, a newer commit makes it outdated |
| `incident:<key>` (issue body), `incident:duplicate`, `incident:resolved` | runner (intake) | maps an alert to its issue; never a factory status |

### 3.2 One agent run

The runner starts a container for one issue and one phase, the agent works and reports, the runner evaluates and cleans up. Files: `runner/main.ts` (`tick`, `tickRepo`), `runner/jobs.ts` (`launch`, `finish`), `runner/build-check.ts` (`checkBuild`), `image/entrypoint.sh`, `image/bin/factory-report`, `image/bin/factory-verify`.

```mermaid
sequenceDiagram
  participant r as Runner
  participant d as Data folder
  participant c as Job container
  participant g as GitHub
  r->>g: list open issues with label factory
  r->>d: reserve session + attempt, write fresh /work/prompt.md
  r->>g: set factory:checking, working or accepting
  r->>c: docker run with token file (App) or GH_TOKEN (login), Claude token, /work, /scenarios
  c->>g: clone and check out factory/n, push and open PR for builds only
  c->>d: progress and one terminal report, verification and logs
  r->>d: read reports, check attempt and allowed transition
  r->>g: check PR and head, verify protected paths after a build
  r->>g: publish labels, markers and evidence
  r->>d: write run summary and metrics
  r->>g: every tick while accepting: checks of the PR head (CI gate), review when passed and green
```

### 3.3 From spec to merge

The human's side: a spec is written and checked locally, handed over, and merged by the human. Files: `local-skills/write-spec/`, `local-skills/to-factory/`, `runner/main.ts` (`tickRepo`), `runner/feature-index.ts` (`syncIndex`).

```mermaid
sequenceDiagram
  participant h as Human
  participant l as Local skills
  participant g as GitHub
  participant r as Runner
  h->>l: /write-spec, then push spec.md
  h->>l: /to-factory PROJ-n
  l->>g: pre-check with check-rules.md, issue with label factory and Spec line
  r->>g: check, build, acceptance runs as in 3.2
  r->>g: factory:review, preview link on the PR
  h->>g: review and merge the PR
  r->>g: factory:done, features/INDEX.md status Done
```

Where the project has them, `/write-spec` reads the shared libraries from `docs/stack.md` first, the check compares the spec with `docs/architecture.md` and the records in force, and the build PR carries the document updates and new records together with the code.

`features/INDEX.md` is set to `Done` by a direct commit with `[skip ci]`, or, where branch rules forbid that, through one docs PR on `factory/index-status` that the runner keeps current.

**Pipelines bump (#68).** After the issues in each tick, at most once an hour, `pipelinesPass` asks GitHub for the latest release of `pipelinesRepo` (`releases/latest`: no drafts, no pre-releases). For each repo in `repos` and for `factoryRepo`, unless paused, it reads the default branch through GraphQL (the head commit, then `.github/workflows`, `.factory/*.json` and, in the factory repo, `conventions/pipelines-version` at exactly that commit). A repo that does not call the pipelines gets nothing; one that calls an older version gets one commit (Git database API: tree on the head's tree, commit with the head as parent) on `factory/pipelines-<version>` and a pull request against the default branch, unless GitHub already shows an open bump PR at this version (nothing to do), a closed one at this version (never again), or an open one at an older version (that branch is reset to the new commit and the PR's title and body are rewritten; the branch keeps its name). The body carries a hidden marker with the target version, which is how a closed or updated PR is recognised. The bump PR is not an issue's PR: every lookup of an issue's PR asks for the exact branch `factory/<n>`, and the board matches `^factory/(\d+)$`, so the CI gate, previews, the rebase in review and agent runs never touch it; the board lists it as an ordinary open PR and links it in the pipelines line. A repo the runner cannot read or write is skipped with one log line per repo and release (`pipelines:skipped`).

### 3.4 Admin requests

The admin page never acts on GitHub or containers itself; it leaves a request, the runner acts on its next tick. Files: `admin/main.ts` (`startAction`, `requestStop`, `requestImprove`, `requestTriage`, `requestBoardAction`, `requestRepoAction`), `admin/repos.ts`, `scripts/add-repo.sh`, `scripts/repo-control.sh`, `runner/main.ts` (`tick`), `runner/control.ts` (`heldUntil`, `stopRequests`), `runner/improve.ts` (`maybeImprove`), `runner/triage.ts` (`maybeTriage`), `runner/actions.ts` (`boardActions`).

```mermaid
sequenceDiagram
  participant o as Owner
  participant a as Admin page
  participant d as Data folder
  participant r as Runner
  o->>a: stop run, rollout, restart, improvement run, triage or an action on the board
  a->>d: stop/container.json, hold.json, improve-requested, triage/requests/repo__pr.json or actions/requests/id.json
  a->>a: rollout or restart as a systemd-run unit, only without active runs
  r->>d: read requests on the next tick
  r->>r: kill and fail the run, start no new runs, start sf-improve or a triage run, post the board action
```

**Repo actions (#49).** Any login in `admin.users` (with origin and CSRF token) attaches, repairs, pauses, resumes or detaches a repo. Like a rollout, each is a fixed script started as its own `systemd-run` unit, one action at a time, with its output streamed under "Actions": attach and repair run `scripts/add-repo.sh`, the others `scripts/repo-control.sh`; only these scripts change `config.json`, through `scripts/lib/config.sh`. The repo name must match `REPO_NAME` and be one the page offered: for attaching, a repo of a known owner (the factory's login, owners of watched repos, `admin.repoOwners`) that `gh repo list` shows and that is not attached; for the rest, an entry of `repos`. It reaches the script as its own argument after `"$@"`, never inside the shell text. Already attached, already paused or not paused reports success and starts nothing. Detach is refused while a job or triage container of the repo runs (page and script check). The runner reads the config every tick: it skips a paused repo entirely (no `tickRepo`, so no runs, CI-gate follow-ups, rebase or update in review, previews; no triage start), still evaluates its finished containers, and stops the previews of repos no longer in `repos`. The setup checklist on each card only reads: labels and files from the board query, environments, their branch policies, repo variables and the board link through `admin/repos.ts` (`setupExtras`, 10 minutes in cache).

**Actions from the board (#48).** A trusted login (`allowedUsers` or the factory's own) answers a question (option and note, or free text), requests a change on a PR in review, retries a failed run with a hint, hands an incident to the factory, confirms a prerequisite of a platform spec on the issue that waits for it, or hands over a spec. The page checks the login, origin and CSRF token, that the board shows the item in the state the request names (status and the URL of the factory comment it answers), and writes `actions/requests/<id>.json` (id: a hash of the content, so the same request twice is one file). At the start of its next tick, before the issues, the runner (`boardActions`) checks it again: watched repo, trusted login, content matching the id, and the issue still in that state; otherwise it does nothing and records why. It posts with its own `gh`: a comment with the board marker first and a last line naming the sender (text only through standard input, never with HTML comments), the label `factory` for an incident, or an issue for a spec in the form of `/to-factory` (title `<ID>: <name>`, first line `Spec: …`, criteria in short, label `factory`; without the local pre-check). A comment that already carries the request's id is not posted again. The result per board item is in `actions/state/`; the page shows "sent", done, or the reason. Merging, approving deploys, closing issues and editing specs have no route.

**Held issues (#126).** A factory restore sets `restoreHold` in the issue state where GitHub and the records do not prove what happened last; the runner skips such an issue. After a guided move, an issue in a running stage without an open reservation is not held: the source settles its reports before the last checkpoint (`settled` in `runner/main.ts`), so nothing was lost. The admin page reads the holds live (`withHolds`) and shows them as items of the kind `hold` in place of the issue's other item. The board action `release` names the hold and status shown; the runner removes only `restoreHold` and posts nothing.

### 3.5 Triage of a dependency update

A trusted login asks for an assessment of pull requests from Dependabot or Renovate on the board; an agent judges them without any GitHub credential, and the runner posts the verdict. A triage run belongs to no issue: it is not part of the life cycle in 3.1 and never changes a status, label or board field. Files: `admin/main.ts` (`requestTriage`, `triageAllowed`, `withTriage`), `runner/triage.ts`, `runner/main.ts` (`tick`), `image/triage.sh`, `playbooks/triage.md`; rule: [record](decisions/opinion-runs-get-no-credentials.md).

```mermaid
sequenceDiagram
  participant o as Trusted login
  participant a as Admin page
  participant d as Data folder
  participant r as Runner
  participant k as Clone container
  participant c as Triage container
  participant g as GitHub
  o->>a: Triage on an update, or Triage all on the repo's group
  a->>d: triage/requests/repo__pr.json, only for updates the board shows
  r->>r: after all issues of this tick: a slot left, repo watched, login trusted
  r->>g: PR view, diff, checks of the head, failing logs (runner's gh)
  r->>k: GH_TOKEN, fixed script: files at each PR head, without .git
  r->>c: no GitHub token, standard image, /input read-only, Claude Code without Bash
  c->>d: /work/verdict.json
  r->>d: validate the fixed form, triage/state/repo__pr.json
  r->>g: one comment per valid verdict, marker triage:sha, project language
```

- **Slots:** a triage run uses a slot of the shared pool (`maxParallel`), but the runner starts one only after every repo's issues had their turn in the same tick and a slot is still free; if a repo failed in that tick, none starts. At most one triage run per repo, up to 10 pull requests each; hold and usage limit stop it like every run.
- **Checks:** the page accepts a request only from `allowedUsers` or the factory's own login (`runner.json` → `login`), with origin and CSRF token, and only for updates its board currently shows; a second request for an update whose triage is queued or running does nothing. The runner checks again: watched repo, trusted login, PR open and by a dependency bot; otherwise the request is refused with a reason.
- **Verdict:** per pull request `merge`, `reject` (with `ignore`: `version` or `major`) or `delay` (with `until`), each with `risk` (`low`, `medium`, `high`), `reason`, `checked` and `notChecked`; exactly the fields of its kind. Text around the JSON, extra fields, or a verdict for a pull request that was not requested invalidate the whole file; a single malformed verdict fails only its own pull request. Invalid means no comment and "triage failed" with the reason on the board.
- **Advice only:** the factory never merges, closes or labels a dependency pull request and posts no bot commands; mentions in the agent's text are neutralised.
- **Outdated:** the result keeps the head commit it assessed; when the pull request has another head, the board marks the verdict outdated.

## 4. Data and state

The data folder is `config.json` → `dataDir`, default `/var/lib/software-factory` (created by `setup.sh`). `<repo>` is `owner__name`, `<n>` the issue number.

| What | Where (in the data folder) | Owner (writes) | Read by | If missing |
|---|---|---|---|---|
| Usage-limit lock `{until}` | `limit.json` | runner, after a run hit the limit; never shortened | runner (no new runs until then), admin page | no lock |
| Hold signal `{until, login, action}` | `hold.json` | admin page, before rollout or restart; removed when the action ends, expires after 45 min | runner (no new runs), admin page | no hold |
| Stop request `{login, at}` | `stop/<container>.json` | admin page | runner: kills the run, comments "stopped by", deletes the file | no stop |
| Runner state `{pid, version, startedAt, tickAt, heartbeat, login, board}` | `runner.json` | runner, at start, every tick, every heartbeat; `board` (`{state: off, ready or unreachable, project, error, at}`) once per configured board | admin page (`login`: who may request a triage besides `allowedUsers`; `board`: the board line under "State") | page shows no version, tick or heartbeat; triage only for `allowedUsers` |
| Installed version `{mode, version, previous, commit, at}` | `release.json` | `factory-rollout` (`ops/rollout.sh`), `setup.sh` | admin page (Version section, target of the way back) | page shows the running commit only and offers no way back |
| Issue state `{active, delivery, reportGate, lostRetries, resume (with model, effort, attempt key and mode of the paused run), updatedFor, noRebaseFor, ci, platform, rebased, ready, restoreHold}` (`active` holds the attempt and publication protocol, `delivery` the pending writes and receipt key, `reportGate` the accepted target for CI, `restoreHold`: why a factory restore holds the issue; `ready {phase, mode, at}`: since when the next run could start and only waits for a slot, #86; removed when it starts) | `state/<repo>__<n>.json` | runner; deleted at done | runner; admin page (`ci`: "waiting for CI") | a lost run gets another automatic restart; a paused issue resumes at once; a PR in review may get one more update run; the CI wait starts again from now; the spec type is read again |
| Attempt outputs | `sessions/<id>/attempts/<attempt>/work/` mounted as `/work` | runner supplies prompt and approved inputs. Container writes numbered reports for App jobs, status, step events, checkpoints, verification and logs | runner reads bounded regular files. Later attempts receive fresh output directories | no terminal report means failure |
| Session history | [session files](sessions.md) under `sessions/<id>/` | host owns metadata, records observations and renders summaries. Only `workspace/` and `native/` persist as writable job mounts across attempts of one session. At merge `workspace/`, `native/` and `attempts/*/work/` of finished sessions are removed, the history stays (`sessionLocalDays` can expire it) | host commands and runner | missing or incompatible history blocks native resume |
| Test scenarios | `sessions/<check-id>/scenarios/` | check writes | acceptance reads only for the same issue and specification digest. No build mount | missing legacy scenarios are never imported. Mismatches require a new check |
| Run summaries: run data, `reported` (validated report in App mode, `status.json` in login mode), at the top the structured fields of #46 (`options`, `recommend`, `assessment`, `assessmentReason`, `criteria`, `assumptions`, `secrets`), validated, and since #86 the attempt facts (the same fields as the run line in `metrics.jsonl`); all text through `redact()` | `runs/<time>__<repo>__<n>__<phase>.json`; triage runs `runs/<time>__<repo>__triage-<prs>.json` | runner, after every run; never deleted | improvement run (read-only), admin board (questions, review summary, secrets), runner (the options of the question an issue waits for) | board falls back to titles; an answer of just a letter reaches the agent only as the comment |
| Metrics, one line per run (with model and effort; build runs with seconds per step), plus one line `"kind":"ci"` per CI gate result and one line `"kind":"triage"`, `"phase":"triage"` with `prs` instead of `issue` per triage run. Since #86 a run line also carries the attempt facts: `attempt` (key, also in `runs/` and `events.jsonl`), `origin` (phase; for a resume the paused run's), `continues` and `originMode` (resume: the paused attempt and its mode), `startedAt`/`endedAt` (Docker), `reportedAt` (`status.json` → `at`), `answerAt` (the trusted answer comment), `readyAt` (since when the run only waited for a slot), `stepLog` (`[{step, at}]` in order, repeats kept), `buildCheck {result: passed, failed or reverify, sha, at}`, `acceptance {decision: passed, unresolved or rework, sha, at}`; `t` stays the time the runner evaluated the run. A CI line also carries `head` (full SHA; `sha` stays 7 characters). Lines without these fields are older: their interval is `t − seconds` and shown as approximate. Readers count one line per `attempt` and per repo, issue, `head` and result (a restart may write one twice) | `metrics.jsonl` | runner (append) | `factory-stats`, admin page, improvement run (read-only); triage lines only in their own section, never in the figures of issues | statistics empty |
| Status changes `{t, repo, issue, from, to, needs?, attempt?}` (`attempt` since #86: the attempt the change belongs to, set when a run starts or is evaluated or observed while it runs) | `events.jsonl` | runner (append; no change, no line) | admin page (timeline, statistics), `factory-stats` | the timeline falls back to the label changes on GitHub |
| Triage request `{repo, pr, login, at}` | `triage/requests/<repo>__<pr>.json` | admin page | runner: starts or refuses the triage, deletes the file | nothing requested |
| Board action request `{id, repo, action, login, at}` plus, by action, `issue`, `spec`, `item`, `status`, `comment`, `option`, `text`, `hold` (#48, #126); `id` = first 16 hex digits of SHA-256 over the content without login and time | `actions/requests/<id>.json` | admin page | runner: checks and executes it or refuses it, deletes the file; admin page (item shows "sent") | nothing requested |
| Board action result `{id, repo, action, key, login, requestedAt, endedAt, status (done, refused, failed), token, url, reason}` | `actions/state/<repo>__<item>.json` (`issue-<n>`, `todo-<spec>-<hash>`, `spec-<id>`); replaced by the next action on the same item | runner | admin page (feedback on the item; done only while the item shows the same state, refusals for an hour) | the item shows no feedback; GitHub has the comment |
| Triage result per pull request `{repo, pr, status (running, done, failed), login, requestedAt, startedAt, endedAt, sha, verdict, comment, reason}` | `triage/state/<repo>__<pr>.json` | runner; replaced by the next triage of the same pull request | admin page (verdict, outdated, failure); admin page and runner (no second request while running) | board shows no verdict; the comment on the pull request stays |
| Triage inputs, mounted read-only as `/input` | `triage/input/<repo>/` (`prompt.md`, `prs/<n>/pr.json`, `diff.patch`, `checks.json`, `failing-checks.log`, `repo/`) | runner, clone container; deleted when the run is evaluated | triage container | the run is not started |
| Triage work folder, mounted as `/work` | `triage/work/<repo>/` (`verdict.json`, `claude.jsonl`, `claude.err`) | triage container | runner (read without following links) | the run counts as failed: no result |
| Incident issues per alert | `incidents.json` | runner (intake) | runner | an alert whose issue a human closed opens a new one; a "resolved" comment may repeat |
| Pipelines bump `{checkedAt, latest, repos: {<repo>: {version, status (opened, updated, closed, current), pr, url, at}}, logged}` | `pipelines.json` | runner, after each hourly pass | runner (a version closed by the human is not asked again; one log line per repo and release) | GitHub is asked: open and closed bump PRs are found by branch and marker, nothing is opened twice |
| Improvement run requested | `improve-requested` | `factory-improve`, admin page | runner: starts the run, deletes the file | nothing requested |
| Last improvement run | `improve-last` | runner | runner (`improve.everyDays`) | due at once if scheduled |
| Improvement run work folder | `improve-work/` | runner, `sf-improve` container | `sf-improve` | recreated |
| Project image Dockerfile | `images/<repo>/Dockerfile` | runner, copy of the repo's `.factory/Dockerfile` | `docker build` | rewritten when the image tag is missing |
| Preview sources | `previews/<container>/app/` | runner, via a short clone container; deleted with the preview | preview container (`/app`) | cloned again at the next start |
| CSRF key | `admin/secret` | admin page | admin page | new key; open pages need a reload |
| Last admin action `{id, kind, unit, login, startedAt, repo?, from?, to?, installed?, endedAt, result, exitCode}` (`repo` for attach, repair, pause, resume, detach, #49) | `admin/action.json` | admin page | admin page | no action shown |
| Exit code of an action | `admin/exit-<id>` | the `systemd-run` unit the admin page starts | admin page; deleted after reading | result from the unit state, else "unknown" |

State outside the data folder:
- **GitHub** holds the issue state: status labels, comment markers, branches `factory/<n>`, `factory/index-status`, `factory/pipelines-<version>` (bump PRs, #68; GitHub is the truth, `pipelines.json` only remembers), `factory-assets` (screenshots), `improve/<date>` in the factory repo, and, where a board is configured, its `Status` and `Step` (a copy of the labels, never read back).
- **`/etc/software-factory/`** (root only): `config.json` (re-read every tick; changed only by the server scripts through `scripts/lib/config.sh`: under a lock, unknown keys kept, replaced atomically; `repos`, `paused` and `admin.repoOwners` since #49), `secrets.env`, `Caddyfile` and the temporary `Caddyfile.check` (written by the runner), `sites.d/*.caddy` (other services' Caddy sites), `admin/oauth2-proxy.env`, `observability/`.
- **Docker:** labels `software-factory=1`, `sf.repo`, `sf.issue`, `sf.phase`, `sf.mode`, `sf.model` and `sf.effort` (the model and effort the run started with) and, since #86, `sf.attempt`, `sf.origin`, `sf.continues`, `sf.origin-mode`, `sf.answer-at`, `sf.ready-at`, `sf.head` (the attempt facts known at the start, so they survive a runner restart) on job containers, `sf.triage=1`, `sf.repo`, `sf.prs`, `sf.model`, `sf.effort` on triage containers and `sf.preview=1`, `sf.sha`, `sf.slot` on previews are how the runner finds them after a restart; volume `sf-caddy-data` keeps certificates.
- **In memory of the runner only:** board item IDs and the board last set up, language cache (5 min), preview attempts, last INDEX sync. Lost at a restart and rebuilt.

Backup and restore: the data folder is not backed up. GitHub holds everything needed to continue an issue; run history and metrics would be lost (section 9).

## 5. Interfaces

Provided: the hand-over contract on GitHub (label `factory`, line `Spec: features/<folder>/spec.md`), the status labels and comment markers of section 3.1, the file formats in project repos (`.factory/setup.json`, `docs/architecture.md` with `docs/decisions/`, the "Shared libraries" section of `docs/stack.md`), the tools `factory-report`, `factory-verify` and `factory-screenshot` for agents, the commands `factory-*` on the server, the admin page's HTTP API and a preview per PR. Consumed: GitHub through `gh`, Docker, the Claude Code CLI, healthchecks.io and Grafana (read-only), systemd and journald, Caddy and oauth2-proxy, Bun, the templates of factory-pipelines, and shared-library repos at the version a project uses. Both lists with kinds and definitions: [interfaces.md](interfaces.md).

## 6. Cross-cutting

- **Errors:** a run's failure becomes `factory:failed` with a `failed:<phase>` comment that quotes the redacted end of the output; a human comment starts a retry. Errors of one repo or one container are logged and do not stop the others. Start-up errors a human must fix (missing job image, no Claude token) end the runner with exit code 78, which systemd does not restart. A configured GitHub board that the factory's login cannot reach is reported once (log `board:error` with `unreachable`, admin page) and the factory carries on without it; without `project` it runs without a board and logs nothing about it on later passes (#77).
- **Logging:** `console.log` of one JSON object per line (`t`, `event`, data) to journald; events ending in `:error` are errors. Everything that goes to GitHub or the admin page passes `redact()` (tokens, `NAME=value` of known secrets).
- **Configuration:** `/etc/software-factory/config.json` (defaults in `loadConfig`, example `factory.config.example.json`), re-read every tick; `pipelinesRepo` names the repo whose releases the runner bumps (default `thorsten-reitz/factory-pipelines`, empty: off, #68); secrets only in `secrets.env` as environment of the runner unit. `models` (model and effort per phase: `check`, `build`, `accept`, `update`, `triage`) is validated at start-up against the `--effort` values of Claude Code in the job image (exit code 78 on an error); a later invalid change is not applied.
- **Language:** factory language (`config.json` → `language`) for board columns and server hints; project language for everything in a project (`runner/strings.ts`, `runner/report-text.ts`, `factory-report`, `factory-verify`).
- **Testing:** `node --test runner/*.test.ts admin/main.test.ts scripts/pipelines-version.test.ts` (Node 22.6+). The [session isolation workflow](../.github/workflows/session-isolation.yml) also exercises Docker boundaries and the Bun CLI for relevant pull requests. The [release workflow](../.github/workflows/release.yml) runs the tests before publishing a version.

### Security and trust boundaries

The runner and admin host processes choose GitHub authentication from `githubApps`, keyed by repository owner. `runner/github-app.ts` verifies the configured app, installation, owner and repository before requesting a repository-scoped token. An owner entry takes precedence over the legacy `gh` login, including when the configured key or installation fails. GitHub Projects and installation discovery can use a separate owner-scoped token inside the host. Agent and clone containers receive their own token per run (#76): limited to the run's repository and to the permissions of its phase, as a file mounted read-only at `/run/factory/github/token` (not in the environment), renewed by the runner before it expires and revoked when the run ends. The agent uses the bot's verified identity for Git commits.

The host resolves signing-key references through `runner/credentials.ts`. The GitHub issuer and a future backup worker have distinct named reference sets and distinct Infisical machine identities. Infisical grants enforce each identity's access to its folders. Bootstrap credentials and explicit local PEM files live outside the factory data directory and all job mounts. The runner reads a fresh key when minting or renewing a token. Admin status exposes reference names and repository poll health. Project credentials for deployment continue to be configured in the target project's own CI and secret backend.

In App mode, status and board markers come from the matching app bot. Migration can temporarily recognize markers from a named previous login with a fixed timestamp cutoff. Human actions are authorized through `allowedUsers`. See the [trust decision](decisions/github-app-comment-trust.md) and [server setup](server-setup.md#github-apps-and-infisical).

**Reports from App jobs (#99).** Files in the writable attempt directory are untrusted. The runner selects the owner and permissions before launch and uses the same read of the default-branch spec for its revision and platform decision. A `Spec:` line inside a published status report cannot change that decision. The CLI writes numbered [events](interfaces.md) without contacting GitHub. The board can show progress during execution. For the outcome the runner checks the active attempt, phase, mode, issue, transition, relevant PR and commit. It controls the localized markers and comments, labels, acceptance evidence and CI gate. A terminal report alone cannot grant Review. After a restart the runner reconciles delivery against GitHub before proceeding.

The builder still needs the App's Contents and Pull requests write permissions. These permissions overlap with other GitHub operations, including merging and commenting. Use [branch restrictions and human review](server-setup.md#tokens-per-run) and never allow the App to bypass them.

| Boundary | Rule | Where |
|---|---|---|
| Whose comments count | App repositories trust `allowedUsers` for human comments and the app bot for markers. An optional cutover preserves historical markers. Legacy repositories also trust the host's `gh` login. The prompt hides unauthorized comment bodies. A board marker represents its named human only when written by the trusted factory identity and that human is authorized. | `isTrusted`, `isFactoryComment`, `boardComment`, `speakerOf`, `buildPrompt` |
| Who hands over | Whoever can set the label `factory` (triage rights) hands the issue to the agents. Title and body reach every prompt unfiltered, as they are at that moment, whoever wrote them (section 9). | `tickRepo`, `buildPrompt` |
| Whose pull request counts | Only one whose head branch is in the repository itself (`isCrossRepository` is false). In a public repository anybody can open one from a fork, and its branch may be called `factory/<n>`, `factory/index-status` or `factory/pipelines-<version>` too: GitHub and `gh pr list --head` find those by name as well. The runner never accepts, updates, previews, comments on or finishes an issue by one, and the admin page lists it like any other pull request. | `ownPrs`, `readRemote`, `bumpPrs`, `factoryIssue` |
| Job container | Non-root user of the image, `--memory`/`--pids-limit`, no Docker socket, no daemon. Mounts its attempt output folder, session checkout and native history, permitted scenarios and in App mode its token folder (read-only). Network: Docker's default bridge without egress limit; it reaches the internet and what the host exposes publicly, not services bound to 127.0.0.1 (section 9). | `launch`, `agentLimits` |
| GitHub access of a run (#76, #99) | [Token matrix and rollout](server-setup.md#tokens-per-run). Check reads contents and issues. Acceptance also reads pull requests and, for platform specs, Actions, checks and statuses. The runner uploads their screenshots. Builds write contents and pull requests, workflows only for a platform spec, Actions only for `ci-failed` or `retry`. Improvement runs target the Factory repository only. Clones read contents. Login mode is unchanged. | `runPermissions`, `runGitHub`, `maintainRunTokens`, `image/bin/gh`, `image/bin/git`, `image/bin/git-credential-factory` |
| Runner as root | Reads files from job folders without following symlinks (`O_NOFOLLOW`, regular files only), writes them as the container user. | `readJobFile`, `writeJobFile` |
| Preview container | Gets no credentials at all; the source is cloned by a separate short container; port bound to 127.0.0.1, reachable only through Caddy with basic auth. | `syncPreviews`, `image/preview.sh` |
| Triage container | No GitHub token, only the Claude credential; standard job image, not the project image; inputs fetched by the runner and mounted read-only; Claude Code with an allow-list of tools and `Bash` denied, so nothing is installed or run; its only output is a file in a fixed form that the runner validates before it writes anything to GitHub ([record](decisions/opinion-runs-get-no-credentials.md)). | `startTriage`, `finishTriage`, `image/triage.sh` |
| Workspace | The optional workspace checks the active revision before and after issue reads. Projects and direct references share the preview’s rule across all linked projects. The runner’s trust rule further limits reply eligibility. No per-request grant is retained. A repository that cannot be read is marked as unavailable in Projects without affecting the others. A primary offering provides display defaults while all linked offerings remain in scope. Privileged inspection, change preview, activation, rollback and the release of a stuck answer run only on the host. See the [workspace map procedure](workspace-map.md). | `admin/workspace-scope.ts`, `admin/workspace-facts.ts`, `admin/workspace-access.ts`, `admin/workspace-map.ts`, `admin/workspace-store.ts`, `admin/workspace-cli.ts` |
| My Work | The read-only `/workspace/work` overview reuses the active workspace scope. It reads paginated GitHub facts for eligible repositories, runner events and current job inventories. After revalidation it emits one row per scoped item, with assignment categories and safe references. Search, sorting, filters and selection live in the tab. See [My Work](workspace-map.md#use-my-work). | `admin/workspace-scope.ts`, `admin/workspace-work-facts.ts`, `admin/workspace-queue.ts`, `admin/workspace-work.ts` |
| Admin page | Listens on 127.0.0.1 behind Caddy and oauth2-proxy. GitHub sign-in admits operators and enabled workspace members. The service requires `admin.users` for every console route. Every POST needs the right `Origin` and a CSRF token. A triage request or an action on the board additionally needs a login the runner trusts (`allowedUsers`, plus the host login for legacy repositories); the runner checks it again. Board actions never merge, approve deploys, close issues or edit files: a stolen admin session can send the factory in a wrong direction, which the PR review catches, but cannot change a default branch or production. Its unit gets no `secrets.env`. Repo actions (#49) run fixed scripts as root units with the repo name as a checked argument (`REPO_NAME`, offered by the page); a stolen session can attach a readable repo of a known owner, pause or detach one, but not run other commands. | `admin/main.ts`, `admin/repos.ts`, `runner/actions.ts`, `ops/admin/admin.sh`, `deploy/software-factory-admin.service` |
| Spec and secret scan | Git hooks refuse commits and pushes that change the spec or scanner exceptions or contain key material; the runner rejects the PR after the build on the same rules. | `image/hooks/`, `checkBuild` |

**Secrets and who sees them:**

| Secret | Stored in | Seen by |
|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` | `secrets.env` | runner; every job, improvement and triage container (environment) |
| GitHub installation token | Runner and admin host: process memory. Runs (#76): a file per container under `<dataDir>/run-tokens/`, mounted read-only, replaced before expiry and revoked at the end of the run | Runner, admin host, and each job or clone container for its own repository and phase permissions. Opinion and preview runtime containers receive no GitHub token. |
| GitHub App private key and factory Infisical bootstrap | Infisical secret or explicit root-only file, and host credential directory for bootstrap | Host GitHub token issuer. A backup worker has its own bootstrap and separate Infisical access. |
| GitHub token of root's legacy `gh` login | `gh` config of root | Unmigrated repository operations on the host and legacy job or clone containers. |
| `HEALTHCHECKS_API_KEY` (read-only), `GRAFANA_TOKEN` (viewer) | `secrets.env` | runner only |
| `ADMIN_OAUTH_CLIENT_SECRET`, `ADMIN_COOKIE_SECRET` | `secrets.env`, `admin/oauth2-proxy.env` | oauth2-proxy |
| `GRAFANA_ADMIN_PASSWORD`, ingest users | `secrets.env`, `observability/ingest-users` (bcrypt) | Grafana, Caddy |
| Preview password | `config.json` → `preview.password` | Caddy (as hash), reviewers |
| Infisical client secret, deploy SSH key | `/etc/factory-host/credentials` (systemd-creds), printed once | host scripts of factory-pipelines (`scripts/enable-operations.sh`) |

Production secrets and data of projects never reach the factory: their names are in each project's `docs/operations.md`, their values in Infisical (`conventions/README.md`).

## 7. Deployment

One Ubuntu server (tested: 24.04, 2 vCPU, 8 GB). `setup.sh` installs Docker, `gh` and Bun, checks out the newest release and pulls its job image (without a release yet: `main`, image built on the server), and installs the systemd unit `software-factory` (runner) and, with `admin.domain`, `software-factory-admin`. Repos are attached with `scripts/add-repo.sh` (on the server or as a unit from the admin page) and paused, resumed or detached with `scripts/repo-control.sh`; both write `config.json` only through `scripts/lib/config.sh`. A release is made by the `release` workflow, started by hand with a version `vX.Y.Z`: tests, job image published as `ghcr.io/<owner>/<repo>/job:<version>`, tag, GitHub release with notes. `factory-rollout` (`ops/rollout.sh`) installs the newest release or a named one: it pulls the image, checks out the tag, provides the image under the name from the config and restarts both units; `--previous` goes back to the version that ran before, `--main` pulls `main` and builds the image on the server as before. It records the installed state in `release.json` (section 4). Step-by-step guide: [server-setup.md](server-setup.md); observability stack: [ops/observability/README.md](../ops/observability/README.md).

## 8. Decisions

| Record | Decision | Status |
|---|---|---|
| [architecture-records-bind-project-builds](decisions/architecture-records-bind-project-builds.md) | In projects with `docs/architecture.md`, records in force bind; only the human replaces one; the build updates the document in its PR | in force |
| [shared-libraries-are-reused-not-rebuilt](decisions/shared-libraries-are-reused-not-rebuilt.md) | Agents never rebuild what a shared library provides; placement across repos is the human's decision | in force |
| [spec-is-the-contract](decisions/spec-is-the-contract.md) | The spec is the contract; only the human changes `spec.md` | in force |
| [factory-never-merges](decisions/factory-never-merges.md) | The factory never merges, enables auto-merge or pushes to a default branch | in force |
| [acceptance-stays-independent](decisions/acceptance-stays-independent.md) | Acceptance is a separate run; test scenarios live outside the repo and never reach the build | in force |
| [unclear-means-ask](decisions/unclear-means-ask.md) | An open decision ends the run with a question on the issue, never a guess | in force |
| [secret-scan-always-runs](decisions/secret-scan-always-runs.md) | The secret scan always runs; only the human grants exceptions | in force |
| [factory-branches-are-rebased](decisions/factory-branches-are-rebased.md) | Factory branches are updated by rebase, never by merge | in force |
| [runner-writes-no-code](decisions/runner-writes-no-code.md) | The runner orchestrates only; code changes happen in containers; only exception: asking GitHub to rebase a factory PR in review that is merely behind | in force |
| [admin-page-only-writes-requests](decisions/admin-page-only-writes-requests.md) | The admin page writes requests to the data folder; the runner acts (also for actions from the board, #48); rollout, restart and repo actions (#49) are fixed scripts in their own units | in force |
| [only-trusted-comments-count](decisions/only-trusted-comments-count.md) | Only comments of the factory login and `allowedUsers` count; markers only from the factory login; a board comment counts for the trusted login it names | in force |
| [incidents-are-handed-over-by-the-human](decisions/incidents-are-handed-over-by-the-human.md) | The incident intake never sets the label `factory`; the human does, on GitHub or from the board | in force |
| [improve-run-changes-only-playbooks-and-workflows](decisions/improve-run-changes-only-playbooks-and-workflows.md) | The improvement run changes only playbooks, workflows and check rules | in force |
| [previews-run-without-credentials](decisions/previews-run-without-credentials.md) | Preview containers get no credentials | in force |
| [one-file-per-shared-rule-set](decisions/one-file-per-shared-rule-set.md) | Protected paths and check rules each live in one file read by both enforcers | in force |
| [factory-prs-leave-index-alone](decisions/factory-prs-leave-index-alone.md) | Factory PRs never edit `features/INDEX.md`; the runner sets Done after the merge | in force |
| [output-in-the-project-language](decisions/output-in-the-project-language.md) | Output in the project language, instructions to agents in English | in force |
| [opinion-runs-get-no-credentials](decisions/opinion-runs-get-no-credentials.md) | Runs that only give an opinion (triage) get no GitHub credential and no shell; the runner fetches their inputs and alone writes their validated result | in force |

The six records from `spec-is-the-contract` to `factory-branches-are-rebased`, and the rules of the triage playbook from `opinion-runs-get-no-credentials`, are the fixed limits of the improvement run ([playbooks/improve.md](../playbooks/improve.md)). Operations choices of factory projects: [conventions/README.md](../conventions/README.md) and [proposals/betriebskonventionen.md](proposals/betriebskonventionen.md).

## 9. Known debt

| Debt or risk | Where | Why accepted | Since |
|---|---|---|---|
| Label colours and descriptions exist twice; a new status needs both places, and the script writes German descriptions in any factory language | `scripts/add-repo.sh`, `runner/issues.ts` (`LABEL_COLORS`), `runner/strings.ts` | the shell script cannot read the TypeScript tables; the runner creates any label the script misses | 2026-12-10 |
| A lost acceptance run is restarted without limit; check and build hand over to the human after one lost retry | `runner/main.ts` (`tickRepo`, `lostJob`) | not addressed yet | 2026-12-10 |
| Issue title and body reach the agent unfiltered, also after the author edits them once the label is set | `runner/prompt.ts` (`buildPrompt`) | only people with triage rights can set the label, and the factory repos are private | 2026-12-10 |
| Job containers have unrestricted outbound network | `runner/jobs.ts` (`launch`) | builds need package registries, an allow-list would break stacks; non-root user, memory and process limits, no Docker socket | 2026-12-10 |
| In login mode, every container with GitHub access gets the full scope of the server's `gh` login, not only the issue's repo (the triage container gets none; only its short clone container does). App mode limits each run to its repository and phase (#76) | `runner/run-tokens.ts` (`runGitHub`) | one login keeps the setup simple; repositories move to App mode per owner | 2026-12-10 |
| Manual [local archives](local-archives.md) include run facts and metrics. Host loss still risks local-only history | data folder | remote storage and drills in #113 and #114 | 2026-12-14 |
