# The secret scan always runs, only the human grants exceptions

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; fixed limit in `playbooks/improve.md`; `playbooks/factory.md` (rules 9 and 10), `image/bin/factory-verify`, `image/hooks/`, `runner/build-check.ts` (`checkBuild`)

## Context

Agents write test data and may produce key- or token-like material. The organisation's required check scans for secrets with gitleaks; an agent that can add an exception could silence it. An exception to a security control is a risk decision that belongs to the human.

## Decision

- `factory-verify` always adds a `secret-scan` check (gitleaks, same version and flags as the organisation's required check); `.factory/setup.json` cannot switch it off. The runner accepts a build only if `verify.json` contains `secret-scan` with exit code 0.
- Agents never create or change `.gitleaksignore`, `.gitleaks.toml` or add `gitleaks:allow`. The git hooks refuse such commits and pushes and any staged key material; the runner rejects a PR that contains an exception.
- For a false positive the agent cannot avoid, it asks and proposes the fingerprint; the human adds the exception.

## Alternatives considered

- **Rely on the required check in CI only:** the finding would show up after the push, and the agent could still add an exception to make it pass.

## Consequences

- Tests generate keys and signed artifacts at test time (playbook, "Test keys and signed artifacts").
- Scanner patterns live in `image/hooks/protected-paths` (kinds `scanner` and `allow`), read by the hooks and the runner.
- Raising the gitleaks version follows the organisation's check (`image/Dockerfile`).

## Check

- `grep -n 'secret-scan' image/bin/factory-verify` finds the check appended unconditionally.
- `git grep -n "SECRET_SCAN_CHECK" -- runner/build-check.ts` finds the requirement in `checkBuild`.
- `grep -nE '^(scanner|allow) ' image/hooks/protected-paths` finds both rule kinds.
