# Software Factory

A software factory built on Claude Code that runs around the clock on your own server. It works in German and English projects.

**You decide what gets built. The factory builds it.**

![The admin page: what needs you, and a timeline per issue with its phases](docs/images/admin-dashboard.webp)

1. You start a factory project, fresh or from an existing repository.
2. You write the spec locally with Claude Code (`/write-spec`), review it and push it.
3. You hand it over with `/to-factory`. This creates a GitHub issue labelled `factory` that points to the spec.
4. Three agents work on your server, one after the other:
   - one **checks** the spec and writes test scenarios;
   - one **builds**: architecture, implementation, tests, and a pull request with evidence;
   - one **accepts** the result against the test scenarios, which the builder never saw.
5. You review the pull request and merge it. **Merging is always done by you.**

If anything is unclear, the factory asks on the issue and continues when you answer. Bugs work without a spec: open an issue labelled `factory` and describe what is wrong and what you expect.

## Status of an issue

The status is the label `factory:<status>`. The admin page shows it, and a GitHub board does too if one is configured.

```mermaid
flowchart LR
  new[New] --> checking[Checking]
  checking --> approved[Approved]
  checking --> question[Question]
  checking --> rejected[Rejected]
  checking --> waiting[Waiting]
  question -- your answer --> checking
  rejected -- revised spec --> checking
  waiting -- dependencies merged --> checking
  approved --> working["In progress<br/>architecture · implementation · tests"]
  working --> accepting[Acceptance]
  accepting -- findings --> working
  accepting -- passed, CI green --> review[Review]
  review -- change request --> working
  review -- you merge --> done[Done]
```

- **Waiting:** the spec needs features that are handed over but not merged yet. Once they are merged, the factory builds on its own, so features that build on each other can be handed over at once.
- **Review:** the pull request is ready, up to date and green. The factory keeps the branch current by rebase; please do not merge the default branch into factory branches.
- **Failed** (any phase): a technical error. A comment starts a new attempt.
- **Paused:** the Claude Code usage limit is reached. The factory resumes on its own.

Who sets which status when: [life of an issue](docs/architecture.md#31-the-life-of-an-issue).

## How it works

A runner on your server polls the issues labelled `factory` every minute. For each issue and phase it starts a separate Docker container with Claude Code, the playbook and the workflow skills. New issues are checked at once; a build starts as soon as a slot is free.

**The runner waits for CI, not the agent.**
- The build reports as soon as its own checks are green on the pushed commit. Acceptance starts immediately and runs in parallel with the pull request's CI.
- The runner watches the checks of the head commit: the repo's required checks, or all checks if none are required. It sets **Review** only once acceptance has passed and the checks are green. Waiting occupies no slot.
- **CI red:** the factory comments the red checks and starts a build run with the log. At most twice per approval; the third time, you decide.
- **CI without a result** after `ciWaitMinutes` (default 60): failed; a comment starts a new attempt.

**Pull requests in review stay current.** If one is merely out of date, the runner asks GitHub to rebase it, without an agent run. An agent only runs on a conflict, on red CI afterwards, or in repos without required checks.

The **[architecture document](docs/architecture.md)** describes how the parts fit together: the building blocks, the life of an issue with all statuses, the data folder and the trust boundaries. The rules every change to the factory follows are recorded in [docs/decisions/](docs/decisions/).

Entry points to the individual parts:
- **Workflow:** [workflows/starter-kit/workflow.md](workflows/starter-kit/workflow.md) (`architecture → build → qa`), exchangeable; stack packs in `workflows/starter-kit/stacks/` (Next.js, Supabase, Postgres, Java/Maven).
- **Project operations:** [conventions/README.md](conventions/README.md); pipelines live in the [factory-pipelines](https://github.com/thorsten-reitz/factory-pipelines) repo, in the version given in [`conventions/pipelines-version`](conventions/pipelines-version), the only place that names it: a new version is a PR changing that one line.
- **Local skills** (`local-skills/`): `init`, `write-spec`, `to-factory`, `document-architecture`; install once per machine with `./scripts/install-local-skills.sh`.
- **Project template:** [factory-template](https://github.com/thorsten-reitz/factory-template); create a new project with `./scripts/new-project.sh my-project` (another template via `FACTORY_TEMPLATE`).

## Requirements

- A Linux server with Ubuntu 24.04, at least 2 vCPU and 8 GB RAM, with any hosting provider or on your own hardware
- A Claude subscription (Pro, Max, Team or Enterprise) **or** an Anthropic API key
- A GitHub account

## Quick start

```bash
git clone https://github.com/thorsten-reitz/software-factory.git /opt/software-factory
cd /opt/software-factory
./setup.sh
```

Then:
1. **Claude login:** run `claude setup-token` on your own machine and put the token as `CLAUDE_CODE_OAUTH_TOKEN=...` into `/etc/software-factory/secrets.env`
2. **GitHub access:** [Set up a private GitHub App per owner](docs/server-setup.md#github-apps-and-infisical). For owners without an app, the legacy setup is `gh auth login -s workflow`.
3. **Start the factory:** `systemctl restart software-factory`
4. **On your machine:** `./scripts/install-local-skills.sh`, then `FACTORY_SERVER=root@YOUR-IP ./scripts/new-project.sh my-project`. This creates the repo from the template and binds it, labels included, to the factory (with a GitHub board, if one is configured). An existing repo is bound on the admin page instead (same steps, with a setup checklist, pause and detach) or on the server with `./scripts/add-repo.sh your-name/your-repo`; `/document-architecture` then records in the project how it is built.
5. In the project: briefing in `docs/briefing.md` → `/init` (also sets up operations and platform specs) → hand over the platform specs with `/to-factory` → per product feature `/write-spec` → `/to-factory`

See the [English server setup guide](docs/server-setup.md) for a step-by-step walkthrough.

**GitHub board (optional):** The factory does not need a GitHub Projects board. Status lives in the `factory:<status>` labels, and the admin page shows more than a board's columns: what is waiting for you, deploy state, timeline, health. If `project` is set in the config, the runner keeps the board up to date; if the factory's login cannot reach it, the runner reports this once in the log and on the admin page and continues without a board. In App mode, create an organization board in GitHub and enter it in `project`. With legacy authentication, `add-repo.sh --new-board` can create it.

**Project operations (optional):** `add-repo.sh` creates the labels `incident` and `deploy-failed`. In App mode, create the `staging` and `production` environments with a human repository administrator. With legacy authentication, the script can also create them. With `observability.domain` in the config, `setup.sh` sets up Grafana, Loki and Prometheus on the server ([ops/observability](ops/observability/README.md)). With `incidents.enabled`, the runner opens one issue labelled `incident` per alert from healthchecks.io and Grafana and closes it after recovery; these issues never get the `factory` label automatically, you hand them to the factory yourself by setting it. Guide: step 6c of the server guide.

## Measure and improve

Every run is recorded with duration, steps and result in `/var/lib/software-factory/metrics.jsonl`; a build run also with the time per step (architecture, implementation, tests), plus, per commit, the CI wait from push to result. Analysis on the server:

```bash
factory-stats            # everything
factory-stats --tage 7   # last week
```

Because every task goes through the same process, this shows whether a change to the playbook, the skills or the model makes a difference: run time per task, share of questions, how often acceptance passes the first time, time per build step and how long CI took. Model and effort can be set per phase (`models` in the config) and compared with `factory-stats --modell <phase>=<model>`: [server guide, settings](docs/server-setup.md#12-configuration-reference).

`factory-improve` (or the button on the admin page) starts an improvement run: an agent evaluates metrics, questions, acceptance findings and change requests, and proposes changes to playbooks and skills as a pull request to this repo (`factoryRepo` in the config).

## Versions and rollout

The factory has versions (`vX.Y.Z`). A release is made with the `release` workflow, started by hand with the version: tests, job image to `ghcr.io/<owner>/<repo>/job:<version>`, tag and notes. If the tests are red or the build fails, none of these is created.

On the server:

```bash
factory-rollout              # newest release
factory-rollout vX.Y.Z       # exactly this version
factory-rollout --previous   # back to the version that ran before
factory-rollout --main       # fetch main and build the job image on the server
```

A rollout pulls the job image from the registry instead of building it. The admin page shows the running and the newest version with the notes in between and offers the rollout and the way back to the previous version, both only while no agent run is active. What the way back does not undo (e.g. a new file format in the data folder) is listed in the notes under "Not reversible". Details and migrating an existing server: [docs/server-setup.md](docs/server-setup.md), section 11b.

## The target repo

The factory reads `.factory/setup.json` in the target repo:

```json
{
  "language": "en",
  "install": "npm ci",
  "dev": "npm run dev -- -p $PORT",
  "checks": {
    "lint": "npm run lint",
    "typecheck": "npx tsc --noEmit",
    "test": "npm test",
    "build": "npm run build"
  }
}
```

`/init` creates it to match the stack, including the platform checks (schema of `.factory/delivery.json`, `actionlint`, later `docker compose config` etc.; list in [conventions/README.md](conventions/README.md#plattform-checks-in-factorysetupjson)). The operations switches are kept separately in `.factory/delivery.json`. If your stack needs a runtime other than Node or Python, `/init` adds a `.factory/Dockerfile` that builds on the factory image.

## Language

Every project has a **project language** in which the factory writes everything people read: documents, specs, comments on issues, pull requests and the text of commit messages. `/init` detects the language of the briefing and first asks whether the factory should use it or another one. The answer is stored as a BCP 47 code in `.factory/setup.json`:

```json
{ "language": "en", "install": "npm ci", "checks": { "test": "npm test" } }
```

- **German and English** are fully supported: the factory's fixed texts (status comments, check table) and the templates (`template.de.md`, `template.en.md`) exist in both languages.
- **Other languages** (e.g. `fr`, `pt-BR`): the agents write in that language and translate the English templates; the factory's fixed status comments appear in English.
- **Always English:** identifiers in code, code comments and the prefixes of commit messages (`feat(PROJ-3):`).
- **IDs:** acceptance criteria are called `AK-1` in German specs, `AC-1` otherwise; edge cases are `EC-1` everywhere.
- **Without a setting**, German applies.
- The **language of the app's UI** is independent of this. `/init` asks for it separately and records it in `docs/PRD.md`.

The instructions to the agents (playbook, skills, prompt) are in English so that nothing pulls the output towards one language. The **factory language** (`language` in `/etc/software-factory/config.json`, `de` or `en`) applies to the admin page, the columns of the GitHub board (if configured) and messages on the server. The project template [factory-template](https://github.com/thorsten-reitz/factory-template) is in German; for other project languages, `/init` translates its headings while filling them in. If you create many English projects, you can maintain your own English template and pass it to `new-project.sh` with `FACTORY_TEMPLATE`.

The server setup guide, architecture document and decision records are in English. The operations conventions are in German, and the admin page supports both languages.

## Claude subscription: what is allowed?

The factory runs the **unmodified, official Claude Code CLI** on your own server. It signs in with your own subscription via `claude setup-token`, the route Anthropic documents for scripts and CI ([Authentication](https://code.claude.com/docs/en/authentication)). The repo does not store or share anyone else's logins.

- Subscription limits apply to the factory and your normal Claude use combined. Start with `maxParallel: 1–2`.
- For teams, or if you run the factory as a service for others: use `ANTHROPIC_API_KEY` ([Legal and Compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- As of November 2026. Anthropic may change the rules; check the linked documentation.

## Security and limits

[Validate a security catalogue offline](docs/security-catalogue.md) with the illustrative Open Source profile for the Open Fitness Framework. This check requires only Node.js 24 and does not activate policy.

- Every run has its own container with memory and process limits. Default: two agent runs at the same time (`maxParallel: 2`), suited to 8 GB RAM.
- In App mode, only `allowedUsers` can answer or request changes. The legacy login also counts for unmigrated repos. The agent sees the bodies of authorized comments.
- A build counts only if `factory-verify` is green on exactly the pushed commit and the spec stays unchanged. If acceptance does not pass after two rounds, the PR reaches you marked "Acceptance failed" (or "Abnahme nicht bestanden"), never as passed.
- Previews run without credentials, behind a password, and over HTTPS with a domain.
- App-mode agents receive a short-lived token scoped to the repository they are working on. Unmigrated repositories use the legacy `gh` login.
- Tested: Ubuntu 24.04 on a VPS with 2 vCPU and 8 GB, Next.js projects. The other stack packs exist but have seen less use.
- All trust boundaries, credentials and known risks: [architecture document, sections 6 and 9](docs/architecture.md#security-and-trust-boundaries).

Tests for the runner, the admin page and the factory-pipelines version: `node --test runner/*.test.ts admin/main.test.ts scripts/pipelines-version.test.ts` (Node 22.6+, no GitHub, Docker or systemd needed).

## Credits

This project started as a fork of [AlexPEClub/software-factory](https://github.com/AlexPEClub/software-factory) by Alex Sprogis, whose default workflow comes from his [AI Coding Starter Kit](https://github.com/AlexPEClub/ai-coding-starter-kit). It has since been developed independently; nothing is synced with the original. The project template [factory-template](https://github.com/thorsten-reitz/factory-template) is likewise a fork of [AlexPEClub/factory-template](https://github.com/AlexPEClub/factory-template).

## License

MIT
