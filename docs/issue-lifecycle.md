# Issue lifecycle

**As of:** commit `4d1f9e4` on `main`, 2026-12-10

Every status change of a factory issue, with what triggers it and who makes it. Overview, diagram and marker legend: [architecture.md, section 3.1](architecture.md#31-the-life-of-an-issue). Code: `runner/main.ts` (`tickRepo`, `lostJob`), `runner/jobs.ts` (`launch`, `finish`), `runner/build-check.ts` (`checkBuild`) and `image/bin/factory-report`.

## How a status changes

- **The runner** sets the running status when it starts a run (`launch`: `checking`, `working` or `accepting`), and every status that follows from something outside a run: a merge, a human comment, a lost or stopped run, the usage limit, a failed build check.
- **The agent** sets the end status of its run with `factory-report`, which swaps the label, writes a comment with a marker and writes `/work/status.json`. The runner reads `status.json` when the container has ended and accepts only the end statuses of the phase (below); anything else fails the run.
- A run starts only when a slot is free (`maxParallel`, shared by all phases, repos and the improvement run), no usage-limit lock (`limit.json`) and no hold signal (`hold.json`) is active. Otherwise the issue keeps its status and is picked up on a later tick, oldest issue first.

## Transitions

| From | To | Trigger | Who | Marker | Next run (phase, mode) |
|---|---|---|---|---|---|
| no status | `new` | issue open with label `factory`, no `factory:*` label | runner | – | – |
| `new` | `checking` | slot free | runner | `claimed` (first check only) | check, `new` |
| `checking` | `approved` | `factory-report approved`, after writing the test scenarios | agent | `approved:check` | – |
| `checking` | `waiting` | `factory-report waiting --needs "<n …>"`, after writing the test scenarios | agent | `waiting:check` + `software-factory-needs` | – |
| `checking` | `question` | `factory-report question` | agent | `question:check` | – |
| `checking` | `rejected` | `factory-report rejected` (e.g. feature without spec) | agent | `rejected:check` | – |
| `approved` | `working` | slot free | runner | – | build, `new` |
| `waiting` | `checking` | every issue in the needs marker has `factory:done` | runner | `released:check` | check, `dependencies-merged` |
| `waiting` | `question` | an issue in the needs marker is closed without merge, does not exist or is a PR | runner | `question:check` | – |
| `waiting` | `checking` | trusted human comment | runner | – | check, `answer` |
| `working` | `working` | `factory-report architecture`, `implementing`, `verifying`: only the board field `Step` changes | agent | – | – |
| `working` | `accepting` | `factory-report built --pr <url>`, then the build check passes | agent | `accepting:build` | accept, `new` (round 1 to `maxReworks` + 1) |
| `working` | `review` | `factory-report updated --pr <url>` in an update run, then the build check passes | agent | `review:build` | – |
| `working` | `question` | `factory-report question` | agent | `question:build` | – |
| `accepting` | `review` | `factory-report accepted`, default branch not ahead of the PR | agent | `review:accept`, PR comment `acceptance` | – |
| `accepting` | `review` | `factory-report unresolved` (last round only) | agent | `review:accept`, PR comment `acceptance` | – |
| `accepting` | `working` | `factory-report rework` | agent | `rework:accept` | build, `rework` |
| `accepting` | `working` | `factory-report accepted` while the default branch has commits the PR lacks | agent | `update:accept` | build, `update` |
| `accepting` | `question` | `factory-report question` | agent | `question:accept` | – |
| `accepting` or `review` after a build run | `working` | build check: the pushed head or merge commits on the branch come only from others (not "(Software Factory)") | runner | `reverify:build` | build, `reverify` |
| `review` | `done` | PR from `factory/<n>` merged (also when the issue is already closed); job folder, scenarios and state file are deleted, `features/INDEX.md` is synced | runner | – | – |
| `review` | `working` | trusted human comment and an open PR | runner | – | build, `change-request` |
| `review` | `working` | open PR conflicts or is `BEHIND`, once per SHA of the default branch | runner | `update:review` | build, `update` |
| `question` | running status of the phase | trusted human comment | runner | – | phase of the last marker (default check), `answer` |
| `rejected` | `checking` | trusted human comment | runner | – | check, `answer` |
| `failed` | running status of the phase | trusted human comment | runner | – | phase of the last marker (default build), `retry` |
| `checking`, `working`, `accepting` | `paused` | the CLI output shows the usage limit, at most 5 times per run; writes `limit.json` and `resume` in the state file | runner | `paused:<phase>` | – |
| `paused` | running status of the phase | resume time passed, or trusted human comment | runner | – | phase from the state file, `resume` |
| `checking`, `working`, `accepting` | `failed` | `factory-report failed` | agent | `failed:<phase>` | – |
| `checking`, `working`, `accepting` | `failed` | no valid end status, CLI exit code or error, timeout (`jobTimeoutMinutes`), stopped on the admin page, usage limit a sixth time, build check failed | runner | `failed:<phase>` | – |
| `checking`, `working` without a container | same status | run lost (e.g. server restart), first time | runner | – | same phase, `retry` |
| `checking`, `working` without a container | `failed` | run lost a second time | runner | `failed:<phase>` | – |
| `accepting` without a container | same status | run lost | runner | – | accept, `new` (no limit on restarts) |
| any | unchanged | label `factory` removed or issue closed: a running container is killed | runner | – | – |
| `queued`, `triage`, `investigating`, `implementing`, `verifying`, `pr` | `new`, `checking`, `working`, `working`, `working`, `review` | labels of the first version | runner | – | – |

## End statuses the runner accepts

| Phase | `status.json` must say |
|---|---|
| check | `approved`, `waiting`, `question`, `rejected`, `failed` |
| build | `accepting`, `question`, `failed`; in mode `update` also `review` |
| accept | `review`, `working` (rework or update), `question`, `failed` |

## Build check after a build run

When a build run ends with `accepting` or `review`, the runner (`checkBuild`) requires all of these, otherwise the issue becomes `failed`:
1. `verify.json` exists, `ok` is true, it has results and a `secret-scan` result with exit code 0.
2. The branch `factory/<n>` is pushed and its head is the SHA in `verify.json`. If the commits after it are all by others: reverify instead of failure.
3. No merge commits on the branch compared with the default branch. Merge commits only by others: reverify.
4. The PR diff changes no path matching a `spec` or `scanner` rule and adds no line matching an `allow` rule of `image/hooks/protected-paths`.

## Run modes

| Mode | When | What the prompt asks |
|---|---|---|
| `new` | first run of a phase | the phase as described in the playbook |
| `answer` | after a trusted comment on `question`, `rejected`, `waiting` | continue; the answer is binding |
| `change-request` | trusted comment while in review | change the open PR on the same branch |
| `retry` | lost run, or comment on `failed` | new attempt, read the hints |
| `rework` | marker `rework` | fix the acceptance findings |
| `update` | marker `update` (from acceptance or review) | rebase, verify, wait for required checks; report `updated` |
| `reverify` | marker `reverify` | rebase away others' merge commits, test, verify; report `built` |
| `dependencies-merged` | all needs merged | check again against the merged code |
| `resume` | after the usage limit | continue with the same working state and Claude session |

Acceptance rounds: `maxReworks` (default 2) returns are counted since the last `approved` or `review` marker; the round after the last return may only report `accepted` or `unresolved`.
