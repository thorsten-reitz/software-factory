# GitHub App identity determines comment trust

## Context

A host can serve several GitHub owners while each account has a separate private App and installation. The human who handed an issue over still needs to answer questions and approve the resulting pull request.

## Decision

In App mode, the runner recognizes factory status and delegated admin-board comments by the configured bot for that repository's owner. Human comments count only from `allowedUsers`. The runner validates the human named in an admin-board comment against the same list. The prompt hides the bodies of unauthorized comments.

An owner migration may name the server's previous login and the cutover time. The previous login is added to the effective `allowedUsers` list. Historical markers from that login are recognized strictly before the cutoff, so issues waiting for an answer or dependency continue through the switch. The app writes all new markers. Owners with no App entry keep the legacy trust rule.

## Consequences

The host must retain the migration fields until issues with legacy markers have finished. A missing signing key or revoked installation blocks work for the affected repository. The admin OAuth login is independent of the automation identity.
