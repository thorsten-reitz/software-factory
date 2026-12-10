# Runs that only give an opinion get no GitHub credential and no shell

**Status:** in force
**Date:** 2026-12-10
**Source:** #79, design decision of the owner on 2026-12-10 (the factory has no narrow credentials yet; a GitHub App with read-only tokens per run is planned in #75 and #76); `runner/triage.ts` (`startTriage`, `finishTriage`, `parseVerdicts`), `image/triage.sh`, `playbooks/triage.md`

## Context

The triage of dependency updates (#79) is the first kind of run whose result is only an opinion: it changes no code and needs no branch, it reads a pull request and writes a verdict. Its inputs are untrusted by nature: diffs and lockfiles of a dependency update, release notes, changelogs and web pages written by third parties, and install scripts of the new version are a known way in. The factory's only GitHub credential is the owner's token with full scope (architecture, section 9); a job container that holds it can merge, push and comment anywhere the owner can.

## Decision

A run that only gives an opinion (today: the triage run) gets:
- **No GitHub token and no other secret** except the Claude credential. The runner fetches everything the agent needs with its own `gh` (diff, title, body, labels, checks with the end of failed logs) and has a short clone container, which holds the token and runs a fixed script, put the files at the pull request's head into a folder without `.git`. The run mounts these inputs read-only.
- **No shell and no way to run project code:** Claude Code runs with an allow-list of tools (read, search, web, write) and with `Bash` explicitly denied, in the standard job image, never in a project image. Its playbook forbids package managers, installs, builds and tests; what CI already ran is the evidence.
- **One output file in a fixed form.** The runner validates it and alone writes to GitHub: a comment with a marker of its own, in the project language, with mentions and markers removed from the agent's text. A file that does not have the form is not posted; the board shows the failure instead.
- **No action on the result.** The factory never merges, closes or labels the pull request and posts no bot commands; the opinion is advice for the human.

## Alternatives considered

- **The agent comments itself with the owner's token:** simplest, but untrusted text in a dependency update could steer an agent that can merge or push in every repo of the owner.
- **Let the agent install and run the tests of the update:** stronger evidence, but runs untrusted install scripts inside a container that holds the Claude credential and has network access; CI already runs them in its own sandbox.
- **Wait for read-only GitHub App tokens (#75, #76):** would allow the agent to read GitHub itself, but the triage would wait for an unrelated piece of infrastructure; the runner fetching the inputs keeps the run free of any GitHub credential, which stays the stronger guarantee even once read-only tokens exist.

## Consequences

- Any later run that only judges (a review assistant, a security check of a PR, a triage on a schedule) follows the same rule: inputs fetched by the runner, no GitHub credential, no shell, a validated output posted by the runner. Giving such a run a credential or a shell needs a new decision.
- The runner does more GitHub reading per run (pull request, diff, checks, logs), and the agent cannot look up anything on GitHub the runner did not hand over; public release notes it reads from the web.
- The fixed form is a contract between the playbook and the runner: a change to it changes `playbooks/triage.md`, `parseVerdicts` and the comment texts together.
- The first time Claude Code changes the names or semantics of `--allowedTools` / `--disallowedTools`, `image/triage.sh` must follow; a run that cannot start fails without a comment.

## Check

- `git grep -nE "GH_TOKEN|GITHUB_TOKEN|gh auth" -- image/triage.sh` finds only the `unset` line.
- `git grep -n -A12 '"sf.triage=1"' -- runner/triage.ts | grep -E "GH_TOKEN|imageFor"` finds nothing: the triage container is started without a token and from `cfg.image`.
- `git grep -n 'TOOLS_DENIED="Bash' -- image/triage.sh` finds the denied tools; `git grep -n "dangerously-skip-permissions" -- image/triage.sh` finds nothing.
- `node --test runner/main.test.ts` passes, including "Triage-Lauf: Container ohne GitHub-Token …" and "Triage ohne gültige Form: kein Kommentar …".
