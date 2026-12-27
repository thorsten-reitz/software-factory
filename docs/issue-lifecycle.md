# Issue lifecycle

**As of:** commit `4d1f9e4` on `main`, 2026-12-10

Every status change of a factory issue, with what triggers it and who makes it. Overview, diagram and marker legend: [architecture.md, section 3.1](architecture.md#31-the-life-of-an-issue). Code: `runner/main.ts` (`tickRepo`, `lostJob`), `runner/jobs.ts` (`launch`, `finish`), `runner/build-check.ts` (`checkBuild`), `runner/ci.ts` (CI gate), `runner/report-publication.ts` and `image/bin/factory-report`.

## How a status changes

- **The runner** sets the running status when it starts a run (`launch`: `checking`, `working` or `accepting`), and every status that follows from something outside a run: a merge, a human comment, a lost or stopped run, the usage limit, a failed build check, and the CI gate (`review` only through the gate, see below).
- **The agent** reports progress and one outcome using `factory-report`. In the table below, “agent” identifies the source of a report. In App mode the runner validates [numbered events](interfaces.md) for the active attempt and publishes the resulting labels, markers and comments. A local `status.json` cannot trigger a transition. Legacy login jobs continue to publish directly and report their result in `status.json`.
- A run starts only when a slot is free (`maxParallel`, shared by all phases, repos, the improvement run and triage runs), no usage-limit lock (`limit.json`) and no hold signal (`hold.json`) is active. Otherwise the issue keeps its status and is picked up on a later tick, oldest issue first. Issues always go first: a triage run takes only a slot no issue used in the same tick (see "Runs outside the life cycle").

## Transitions

| From | To | Trigger | Who | Marker | Next run (phase, mode) |
|---|---|---|---|---|---|
| no status | `new` | issue open with label `factory`, no `factory:*` label (set by a human on GitHub, by `/to-factory`, or by the runner for "hand to factory" and "hand over" on the admin board, #48) | runner | – | – |
| `new` | `checking` | slot free | runner | `claimed` (first check only) | check, `new` |
| `checking` | `approved` | `factory-report approved`, after writing the test scenarios | agent | `approved:check` | – |
| `checking` | `waiting` | `factory-report waiting --needs "<n …>"`, after writing the test scenarios | agent | `waiting:check` + `software-factory-needs` | – |
| `checking` | `question` | `factory-report question` | agent | `question:check` | – |
| `checking` | `rejected` | `factory-report rejected` (e.g. feature without spec) | agent | `rejected:check` | – |
| `approved` | `working` | slot free | runner | – | build, `new` |
| `waiting` | `checking` | every issue in the needs marker has `factory:done`, or is closed and its factory PR is merged | runner | `released:check` | check, `dependencies-merged` |
| `waiting` | `question` | an issue in the needs marker is closed and has no merged factory PR, does not exist or is a PR | runner | `question:check` | – |
| `waiting` | `checking` | trusted human comment | runner | – | check, `answer` |
| `working` | `working` | `factory-report architecture`, `implementing`, `verifying`: only the board field `Step` changes | agent | – | – |
| `working` | `accepting` | `factory-report built --pr <url>`, then the build check passes; the CI gate starts for the verified commit | agent | `accepting:build` | accept, `new` (round 1 to `maxReworks` + 1), at once; for a platform spec only once the gate has a result |
| `working` | `working` | `factory-report updated --pr <url>` in an update run, then the build check passes; the CI gate starts | agent | `updated:build` | – (waits for the gate, board step "waiting for CI") |
| `working` with marker `updated` | `review` | CI gate green or no checks | runner | `review:build` | – |
| `working` | `question` | `factory-report question` | agent | `question:build` | – |
| `accepting` | `accepting` | `factory-report accepted`, default branch not ahead of the PR | agent | `passed:accept`, PR comment `acceptance` | – (waits for the gate, board step "waiting for CI") |
| `accepting` | `accepting` | `factory-report unresolved` (last round only) | agent | `unresolved:accept`, PR comment `acceptance` | – (waits for the gate) |
| `accepting` with marker `passed` or `unresolved` | `review` | CI gate green or no checks | runner | `review:accept` | – |
| `accepting`, or `working` with marker `updated` | `working` | CI gate red, fewer than 2 `cifailed` markers since the last `approved`; a running acceptance is stopped first (metric `stopped`) | runner | `cifailed:build` (failing checks with links) | build, `ci-failed` (gets `/work/ci-failed.log`) |
| `accepting`, or `working` with marker `updated` | `failed` | CI gate red a third time since the last `approved` | runner | `failed:build` | – |
| `accepting`, or `working` with marker `updated` | `failed` | CI gate without a result `ciWaitMinutes` (default 60) after the push | runner | `failed:build` | – |
| `accepting` | `working` | `factory-report rework` | agent | `rework:accept` | build, `rework` |
| `accepting` | `working` | `factory-report accepted` while the default branch has commits the PR lacks | agent | `update:accept` | build, `update` |
| `accepting` | `accepting` | App mode: the PR got other commits after the reported or accepted one. The acceptance starts again for the new head, at most 3 times since the last `approved`, `rework`, `review` or `failed` | runner | `moved:accept` | accept, `new` |
| `accepting` | `failed` | App mode: a fourth such change, a broken branch rule, or another PR than the reported one | runner | `failed:accept` or `failed:build` | – |
| `accepting` | `question` | `factory-report question` | agent | `question:accept` | – |
| `accepting` or `review` after a build run | `working` | build check: the pushed head or merge commits on the branch come only from others (not "(Software Factory)") | runner | `reverify:build` | build, `reverify` |
| `review`, or any status except `rejected` once the issue is closed | `done` | PR from `factory/<n>` merged; job folder, scenarios and state file are deleted, `features/INDEX.md` is synced. A merge before the acceptance ends stops that run, and no acceptance report follows. A closed issue is checked for 90 days | runner | – | – |
| `review` | `working` | trusted human comment and an open PR | runner | – | build, `change-request` |
| `review` | `review` | open PR is `BEHIND` (no conflict) and the default branch has required checks, once per SHA of the default branch: the runner asks GitHub to rebase (`updatePullRequestBranch`, `REBASE`); no comment, log line `review:rebased` | runner | – | – (CI gate on the rebased commit, board step "waiting for CI") |
| `review` after the runner's rebase | `review` | the new head has only factory commits, passes the branch rules and the required checks are green: counts as verified | runner | – | – |
| `review` after the runner's rebase | `working` | CI gate red (counts as a CI return) | runner | `cifailed:build` | build, `ci-failed` |
| `review` after the runner's rebase | `failed` | the rebased commit breaks a branch rule (spec, merge commits, secret-scan exception), or the gate has no result after `ciWaitMinutes`, or it is red a third time | runner | `failed:build` | – |
| `review` | `working` | open PR conflicts, or is `BEHIND` and the repo has no required checks, GitHub refused the rebase or did not do it within 10 minutes; once per SHA of the default branch | runner | `update:review` | build, `update` |
| `question` | running status of the phase | trusted human comment | runner | – | phase of the last marker (default check), `answer` |
| `rejected` | `checking` | trusted human comment | runner | – | check, `answer` |
| `failed` | running status of the phase | trusted human comment | runner | – | phase of the last marker (default build), `retry` |
| `checking`, `working`, `accepting` | `paused` | the CLI output shows the usage limit, at most 5 times per run; writes `limit.json` and `resume` in the state file | runner | `paused:<phase>` | – |
| `paused` | running status of the phase | resume time passed, or trusted human comment | runner | – | phase from the state file, `resume` |
| `checking`, `working`, `accepting` | `failed` | `factory-report failed` | agent | `failed:<phase>` | – |
| `checking`, `working`, `accepting` | `failed` | no valid end status, CLI exit code or error, timeout (`jobTimeoutMinutes`), stopped on the admin page, usage limit a sixth time, build check failed | runner | `failed:<phase>` | – |
| `checking`, `working` without a container | same status | run lost (e.g. server restart), first time | runner | – | same phase, `retry` |
| `checking`, `working` without a container | `failed` | run lost a second time | runner | `failed:<phase>` | – |
| `accepting` without a container, marker not `passed`/`unresolved` | same status | run lost | runner | – | accept, `new` (no limit on restarts) |
| running status | the human's status | App mode: somebody changed the status label while the report was on its way. The label stays, and a comment without a marker names the report's outcome | human | – | as for that status |
| running status | `failed` | App mode: issue text or comments changed the task before the report was published, or the report is invalid (the comment names the field) | runner | `failed:<phase>` | – |
| any | unchanged | label `factory` removed or issue closed: a running container is killed | runner | – | – |
| `queued`, `triage`, `investigating`, `implementing`, `verifying`, `pr` | `new`, `checking`, `working`, `working`, `working`, `review` | labels of the first version | runner | – | – |

"PR" in this table is always the one whose branch `factory/<n>` is in the repository itself. Pull requests from forks are ignored, whatever their branch is called.

An error while the runner works on one issue (e.g. GitHub answers with an error, or two open PRs of the same branch make the target unclear) is logged as `issue:error` with the issue's number. The issue keeps its status and is tried again on the next tick; the other issues of the repository go on. Only when no issue could be processed is it an error of the repository (`repo:error`).

## Actions from the admin board (#48)

The board adds no transition of its own. Each action leads to a trigger in the table above, executed by the runner at the start of its next tick (`runner/actions.ts`, `boardActions`) and only if the issue is still in the status and at the factory comment the board showed; otherwise nothing is written and the board shows why.

| Action on the board | What the runner writes | Trigger in the table above |
|---|---|---|
| Answer a question (option, note, or free text) | comment with the board marker; an option as `**B** – <text>` | `question` → trusted human comment (mode `answer`; the letter reaches the prompt with the option's text) |
| Request a change (review) | comment with the board marker | `review` → trusted human comment and an open PR (mode `change-request`) |
| Retry (failed), hint optional | comment with the board marker | `failed` → trusted human comment (mode `retry`) |
| Confirm a prerequisite (to-do of a platform spec whose issue is `question`) | comment "prerequisite done: …" on that issue | `question` → trusted human comment (check, mode `answer`) |
| Hand an incident to the factory | label `factory` | no status → `new` |
| Hand over a spec | new issue `<ID>: <name>` with `Spec: …` and label `factory` | no status → `new` |

A board comment counts as the human comment of the login its marker names, if the factory's own login wrote it and that login is trusted (`runner/issues.ts`, `speakerOf`).

## Paused repos (#49)

A repo listed in `config.json` → `paused` keeps its issues in their status: the runner skips it in the loop (no `tickRepo`), so it starts no run, writes no CI-gate result, asks GitHub for no rebase, starts no update of a PR in review, keeps no preview current and starts no triage. A run that is active when the pause starts ends normally: its container is evaluated like every other one, and its end status is set. Actions from the board are still executed (they only write comments and labels); what they ask for starts after the repo is resumed. Removing the entry resumes the repo on the next tick. The `paused` status above is the usage limit and has nothing to do with this.

## End statuses the runner accepts

| Phase | Validated outcome (legacy `status.json` status) |
|---|---|
| check | `approved`, `waiting`, `question`, `rejected`, `failed` |
| build | `accepting`, `question`, `failed`; in mode `update` also `review` (`updated`: the label stays `working` until the gate is green) |
| accept | `review` (`accepted` or `unresolved`: the label stays `accepting` until the gate is green), `working` (rework or update), `question`, `failed` |

## Build check after a build run

When a build run ends with `accepting` or `review`, the runner (`checkBuild`) requires all of these, otherwise the issue becomes `failed`:
1. `verify.json` exists, `ok` is true, it has results and a `secret-scan` result with exit code 0.
2. The branch `factory/<n>` is pushed and its head is the SHA in `verify.json`. If the commits after it are all by others: reverify instead of failure.
3. No merge commits on the branch compared with the default branch. Merge commits only by others: reverify.
4. The PR diff changes no path matching a `spec` or `scanner` rule and adds no line matching an `allow` rule of `image/hooks/protected-paths`.

A build that passes starts the CI gate for the commit in `verify.json` (state file `ci`, from the time of `verify.json`).

The result is kept with the run (#86): `buildCheck {result, sha, at}` in its `metrics.jsonl` line and run summary, with the full SHA from `verify.json` and the time of the check (`passed`, `failed`, or `reverify` when others pushed after the verification). "Built" in the timeline needs `passed` for that commit.

## CI gate

No agent waits for CI. The runner (`runner/ci.ts`, `ciGate`) reads the checks of the PR's head commit on every tick while the issue is `accepting`, or `working` with the marker `updated`:
- **Which checks:** the required checks of the default branch (rulesets, `GET repos/{repo}/rules/branches/{base}`, and classic branch protection, `GET repos/{repo}/branches/{base}`); a required check that does not exist yet counts as running. Without required checks: all check runs and commit statuses of the head commit. No checks at all: passes, but only 5 minutes after the push (CI may not have registered it yet).
- **Results:** green (all relevant checks success, neutral or skipped), red (one relevant check failed, even while others still run), pending, none (no checks), timeout (pending longer than `ciWaitMinutes`). A result is kept per commit in `state/<repo>__<n>.json` → `ci` and written once to `metrics.jsonl` (`"kind":"ci"`, seconds from the push to the result; the push time is the earlier of `verify.json` and the first check's start; since #86 with `head`, the full SHA, so the result survives the deletion of the state file at merge and never counts for another head).
- **Review** only with a passed run (marker `passed`, `unresolved` or `updated`) and a green or empty gate. Until then the board field `Step` shows "waiting for CI" (where a board is configured; the admin page shows it in any case); no slot is held.
- **Platform specs** (`**Type:** Platform` in the spec named by the issue's `Spec:` line): the acceptance starts only when the gate has a result, because it reads the CI run as evidence.
- **The runner's own rebase (#60):** after GitHub rebased a PR in review, the new head counts as the runner's own if the commits on the branch (compare with the default branch) are all by the factory; the state file keeps it as `rebased`. Green required checks replace `factory-verify` for exactly that commit. Commits pushed by others in between are not taken as the rebase.
- **Acceptance reuse (#60):** after a build passes, the runner keeps a copy of `verify.json` and `verify.md` (`build-verify.*` in the job folder). If it is for the PR's head when the acceptance starts, the acceptance gets it and does not run `factory-verify` again.
- **Issues from before the gate:** `review` stays `review`; `accepting` without a passed marker gets its acceptance as before and then the gate; update, rework and reverify markers start their runs as before, which no longer wait for CI. Old `review:build` markers from `updated` keep resetting the round count.

## Run modes

| Mode | When | What the prompt asks |
|---|---|---|
| `new` | first run of a phase | the phase as described in the playbook |
| `answer` | after a trusted comment on `question`, `rejected`, `waiting` | continue; the answer is binding. If the question had options (#46) and the newest trusted comment starts with a letter (`B`, `B: …`, `**B**`, `Option b`), the prompt names the chosen option's text, taken from the run summary of the question run |
| `change-request` | trusted comment while in review | change the open PR on the same branch |
| `retry` | lost run, or comment on `failed` | new attempt, read the hints |
| `rework` | marker `rework` | fix the acceptance findings |
| `update` | marker `update` (from acceptance or review) | rebase, verify; report `updated` (no waiting for CI) |
| `reverify` | marker `reverify` | rebase away others' merge commits, test, verify; report `built` |
| `ci-failed` | marker `cifailed` (CI gate red) | read `/work/ci-failed.log`, fix (or re-run a check that failed outside the branch), verify; report `built` (acceptance runs again) |
| `dependencies-merged` | all needs merged | check again against the merged code |
| `resume` | after the usage limit | continue with the same working state and Claude session |

Recorded per run (#86): every run has an attempt key (container label `sf.attempt`, env `ATTEMPT`) that ties its `metrics.jsonl` line, its run summary and its status changes together; a `resume` names the paused attempt (`continues`) and its mode (`originMode`). An acceptance records its decision for the PR head it started on: `acceptance {decision: passed | unresolved | rework, sha, at}` (an accepted run that still needs an update counts as `passed` for the old head). The timeline shows "Accepted" only with `passed` and a green or empty CI gate for the same full SHA; `unresolved` never. These facts change no transition.

Acceptance rounds: `maxReworks` (default 2) returns are counted since the last `approved` or `review` marker; the round after the last return may only report `accepted` or `unresolved`. CI returns: at most 2 `cifailed` markers since the last `approved` marker; the third red gate goes to the human as `failed`.

## Runs outside the life cycle

Two kinds of agent run belong to no issue and never change a status, label, board field, marker on an issue or state file under `state/`:

- **Improvement run** (`runner/improve.ts`): requested with `factory-improve` or on the admin page, or every `improve.everyDays`; ends in a pull request or an issue in the factory repo.
- **Triage run** (#79, `runner/triage.ts`, [architecture.md, section 3.5](architecture.md#35-triage-of-a-dependency-update)): judges pull requests of Dependabot and Renovate on request from the admin page. It sits after the issues in the runner's tick: `tick` first gives every repo's issues their turn (`tickRepo`), then the improvement run, and only then starts a triage run with a slot that is still free, at most one per repo. If a repo failed in that tick, no triage run starts. While it runs it holds its slot like any run, so an issue that becomes ready during a triage waits for the next free slot. Its result is a comment with the marker `triage:<sha>` on the dependency pull request, written by the runner, and `triage/state/<repo>__<pr>.json`; its metrics line has `"kind":"triage"` and is left out of every figure about issues (`factory-stats`, admin statistics, timelines).
