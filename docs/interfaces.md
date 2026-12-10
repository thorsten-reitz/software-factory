# Interfaces

**As of:** commit `4d1f9e4` on `main`, 2026-12-10

What the factory provides to people, agents and project repos, and what it consumes. Part of [architecture.md, section 5](architecture.md#5-interfaces).

## Provided

| Interface | Kind | For whom | Defined in |
|---|---|---|---|
| Label `factory` and the line `Spec: features/<folder>/spec.md` | GitHub contract | humans, `/to-factory` | `local-skills/to-factory/SKILL.md`, `playbooks/factory.md` |
| Status labels, comment markers, branch `factory/<n>` | GitHub contract | humans, admin board, improvement run | [architecture.md, section 3.1](architecture.md#31-the-life-of-an-issue), `image/bin/factory-report` |
| Triage comment on a dependency pull request: marker `<!-- software-factory:triage:<sha> -->`, verdict, risk, reason, checked and not checked, in the project language; advice only | GitHub contract | humans | `runner/triage.ts` (`triageComment`), `runner/strings.ts` (`triage`) |
| `.factory/setup.json` (`language`, `install`, `dev`, `checks`, `preview`, `docs`), `.factory/Dockerfile` | file format in project repos | `/init`, project owners | `README.md`, `image/bin/factory-verify`, `image/preview.sh` |
| `docs/architecture.md`, `docs/decisions/*.md` (status "in force" / "replaced by"), the line "Architecture impact" in `design.md` | file format in project repos | `/init`, `/document-architecture`, check, architecture and build agents | `local-skills/document-architecture/`, `workflows/starter-kit/skills/architecture/SKILL.md`, `build/SKILL.md` |
| Section "Shared libraries" in `docs/stack.md` (repo, consumed as, placement rule, overview) | file format in project repos | `/init`, `/write-spec`, check, architecture and build agents | `local-skills/init/SKILL.md` |
| `factory-report`, `factory-verify`, `factory-screenshot` | CLI in the job | agents | `image/bin/` |
| Structured report data (#46): `factory-report question … --option "<text>"` (2 to 4, lettered A–D in the comment) `--recommend <n>`; `built`, `accepted`, `unresolved` with `--assessment safe\|careful --assessment-reason "<text>" --criteria <passed>/<total> --assumption "<text>"` (repeatable); `built` with `--secret <NAME>` (repeatable, names only). Written to `status.json` as `options`, `recommend`, `assessment`, `assessmentReason`, `criteria {passed, total}`, `assumptions`, `secrets`, only when given; reports without them are valid as before | CLI in the job, file format | agents, runner, admin board | `image/bin/factory-report`, `runner/report.ts` (`reportData`), `admin/board.ts` (`reportFields`) |
| Job container contract: env `REPO`, `ISSUE`, `BRANCH`, `PHASE`, `MODEL`, `EFFORT` (optional, `claude --effort`), `WORKFLOW`, `FACTORY_LANGUAGE`, `RESUME`; mounts `/work` (in mode `ci-failed` with `ci-failed.log`), `/scenarios` | container | runner | `runner/jobs.ts` (`launch`), `image/entrypoint.sh` |
| Triage container contract: entrypoint `/factory/triage.sh`; env `REPO`, `MODEL`, `EFFORT` (optional), `FACTORY_LANGUAGE` and the Claude credential, no GitHub token; mounts `/input` read-only (`prompt.md`, `prs/<n>/pr.json`, `diff.patch`, `checks.json`, `failing-checks.log`, `repo/`) and `/work`; output `/work/verdict.json` in the fixed form of `playbooks/triage.md` | container | runner | `runner/triage.ts` (`startTriage`, `parseVerdicts`), `image/triage.sh` |
| `scripts/add-repo.sh owner/repo [--new-board]`, `scripts/repo-control.sh pause\|resume\|detach owner/repo [login]`; both write `config.json` only through `scripts/lib/config.sh` (`config_edit`: lock, unknown keys kept, atomic replace) | CLI on the server, started by the admin page as `systemd-run` units | operator, admin page | `scripts/`, `admin/repos.ts` (`repoCommand`) |
| `config.json` → `paused` (`{"owner/repo": {by, at}}`) and `admin.repoOwners` (#49) | file format | `repo-control.sh`, operator; runner and admin page read | `runner/config.ts` (`isPaused`, `REPO_NAME`) |
| `factory-stats` (`--tage`, `--repo`, `--seit`, `--bis`, `--modell <phase>=<model>`, `--aufwand <phase>=<effort>`, `--json`), `factory-improve`, `factory-rollout`, `factory-admin`, `factory-obs` | CLI on the server | operator | `setup.sh`, `scripts/factory-stats.ts` |
| Admin page: `GET /`, `/api/status`, `/api/log`, `/api/action/log`; `POST /api/action/{rollout,restart,improve}`, `/api/stop`, `/api/triage` (`{repo, pr}` or `{repo, all: true}`; only logins the runner trusts), `/api/board` (#48: `{action, repo, …}` with `action` one of `answer` `{issue, status, comment, option?, text?}`, `change` `{issue, status, comment, text}`, `retry` `{issue, status, comment, text?}`, `incident` `{issue}`, `confirm` `{issue, status, comment, spec, item}`, `handover` `{spec}`; only logins the runner trusts, only items the board shows in the state named; text at most 2000 characters), `/api/repos` (#49: `{action, repo}` with `action` one of `attach`, `repair`, `pause`, `resume`, `detach`; `repo` matching `REPO_NAME` and offered by the page: `attach` only from `GET /api/repos/attachable`, the rest only from `repos`; any login in `admin.users`); `GET /api/repos/attachable` (`{owners, repos: [{repo, private, description?}], errors}`) | HTTP, behind oauth2-proxy | owner, `admin.users` | `admin/main.ts` (`requestBoardAction`, `requestRepoAction`), `admin/repos.ts` |
| Request files in the data folder: `hold.json`, `stop/<container>.json`, `improve-requested`, `triage/requests/<repo>__<pr>.json`, `actions/requests/<id>.json` (results in `actions/state/`) | files | admin page → runner | [architecture.md, section 4](architecture.md#4-data-and-state), `runner/actions.ts` |
| Board comment (#48): `<!-- software-factory-board: <login> <id> -->` as the first line, the text, and a last line naming the login, in the project language; posted by the runner's login; counts as a human comment of `<login>` if that login is trusted. Issue from "hand over": title `<ID>: <name>`, body `Spec: …` first, label `factory` | GitHub contract | humans, runner | `runner/actions.ts`, `runner/issues.ts` (`boardComment`, `speakerOf`), `runner/strings.ts` |
| Preview per PR in review: `https://<preview.domain>:<4000+slot>` | HTTP, basic auth | reviewers | `runner/previews.ts` (`syncPreviews`) |
| Runner log: one JSON object per line, `event` field | journald | operator, admin page | `runner/shell.ts` (`log`) |

## Consumed

| Interface | Kind | Used by | What for |
|---|---|---|---|
| GitHub REST, GraphQL and Projects via `gh` (root's login) | API | runner, admin page, job containers (not triage containers) | issues, labels, comments, PRs, the optional Projects board (scope `project`, only where `config.json` → `project` is set), contents; for the pipelines bump (#68, runner only): latest release and release list of `pipelinesRepo` (read), default branch and files through GraphQL, one tree, one commit and one branch `factory/pipelines-<version>` per repo and release (Git database API; scope `workflow`, because it changes `.github/workflows/`), opening or editing that pull request; for the CI gate: branch rules and protection, check runs, commit statuses, job logs (read-only); for the triage: pull request, diff, check runs and job logs of its head (read), one comment per verdict (write) |
| Docker Engine (`docker` CLI) | service | runner, admin page (read) | job, preview, improvement and Caddy containers |
| Claude Code CLI (`claude -p`, stream-json, `--model`, `--effort`; in the triage container `--allowedTools`, `--disallowedTools`) | program | job, improvement and triage containers; runner reads `claude --help` of the job image at start-up when `models` sets an effort | the agents |
| healthchecks.io API v3 (read-only key), heartbeat URL | API | runner | incident intake, watchdog of the runner |
| Grafana Alertmanager API | API | runner | incident intake |
| systemd, journald (`systemctl`, `systemd-run`, `journalctl`) | service | admin page | runner health, actions, log stream |
| Caddy (`caddy:2-alpine`), oauth2-proxy | containers | runner, `ops/admin/admin.sh` | HTTPS and basic auth for previews and admin page |
| Bun | runtime | runner, admin page, `factory-stats` | TypeScript without a build step |
| Shared-library repos, read at the tag of the version a project consumes (`gh api`), or the installed package | GitHub repos | `/write-spec`, architecture and build agents | what a library already provides |
| factory-pipelines templates at a pinned tag | GitHub repo | build agents, `/init` | CI/CD files in projects |
