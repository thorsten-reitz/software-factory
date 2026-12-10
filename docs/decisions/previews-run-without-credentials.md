# Previews run without credentials

**Status:** in force
**Date:** 2026-12-10
**Source:** interview on 2026-12-10; `image/preview.sh` (header comment), `runner/previews.ts` (`syncPreviews`, `caddyConfig`), `README.md` ("Sicherheit und Grenzen")

## Context

A preview runs the install scripts and the app of an unmerged PR, for as long as the PR is in review, on the factory server. That code has not been reviewed by a human yet.

## Decision

A preview container gets no credentials: no GitHub token, no Claude token, no secrets. The source is cloned beforehand by a separate short-lived container that has the GitHub token and exits. The app's port is bound to 127.0.0.1 and reachable only through the factory's Caddy, with basic auth (user `factory`, password from `config.json`) and HTTPS when `preview.domain` is set. Projects can switch previews off with `"preview": false`.

## Alternatives considered

- **Run the preview in the job container after the build:** it would hold the tokens of the build agent.

## Consequences

- A preview that needs secrets (a database password, an API key) cannot get them from the factory; such apps need test values in their own setup or no preview.
- New preview features must keep the clone step and the run step in separate containers.

## Check

- `grep -n -A6 '"sf.preview=1"' runner/previews.ts | grep -iE "token|GH_|ANTHROPIC|CLAUDE"` finds nothing.
- `git grep -nF '127.0.0.1:${INTERNAL_PORT(slot)}:3000' -- runner/previews.ts` finds the port binding.
