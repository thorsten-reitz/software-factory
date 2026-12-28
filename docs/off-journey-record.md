# Private OFF rehearsal record for 0.7-C

The [shared release check](rehearsal-record.md) reads the private engineering attachment and keeps the human domain decision separate. Keep this template for checks without a registered reader.

Copy this template into access-controlled operator storage outside the checkout and factory data directory. Use one record per candidate and target. For each row add UTC time, responsible person, exact candidate, observation and immutable private references. Leave missing, skipped or unverifiable observations **pending**. Mark superseded results **stale**. Preserve earlier assessments. Never copy customer data, credentials, prompts or raw logs into this record.

| Check | Status | Observation and private references |
| --- | --- | --- |
| Candidate | Pending | Staging installation, prior and current releases, full factory commits, reviewed and running runner, admin and job digests and protocols, policy and provider revisions |
| Isolated CI | Pending | Candidate SHA, workflow and job, browser variants, Git, scanner and Docker results, skips and reasons, reviewed decision and expected example |
| Restricted excerpt | Pending | Synthetic marker ID, blocked attempts, permitted receiver inventory and checks of model, issue, PR, push and report bytes |
| Provider permission | Pending | Approver, model, data classes, audience, limit, scope and expiry |
| Repository permission | Pending | Approver, exact repository IDs, permitted operations and refs, scope and expiry |
| Publication permission | Pending | Approver, target, audiences, permitted content and effects, scope and expiry |
| 0.7-A | Pending | Separate [Workbench record](workbench-release-record.md), verified live calls and independent Legacy PR, upgrade and rollback |
| 0.7-B | Pending | Separate browser setup, disposable delivery, reviewed default-branch spec, refusal, uncertain reply, one handover, linked issue and recovery |
| Pilot setup | Pending | Watched context ID, branch, root, commit, project and generation, original repo IDs and state comparison, grants, roles, reviewed FOSS revision and effective routes |
| Consultant decision | Pending | Evidence of normal project access, requirement and implementation citations with exact revisions, confirmed gap, decision, input and expected output, model and read receipts |
| Specification | Pending | Feature, path, reviewed PR, human approval and merge, source pin, default-branch SHA, validation, delivery ID and revision |
| Handover | Pending | Approved target, reservation, receipt, route, outgoing digest, one issue ID, next actor |
| Engineering | Pending | Check, build, rework, acceptance and publication sessions, attempts, actors, policy decisions, original tests, scans, receipts and private snapshot |
| PR and CI | Pending | Open PR ID, head and base, tested SHA and tree, required producers, runs, attempts, subjects, conclusions, observation times and original results |
| Consultant review | Pending | My Work, Machine Floor and evidence links, outstanding decisions, Product, Delivery, Domain correctness assessment, expected and actual result, reviewer, assessed and rechecked head |
| PROJ-64 recovery | Pending | Drain, uncertain effects, reconciliation counts, backup and independent witness, fenced restore, upgrade and rollback, preserved queues and grants |
| Day-to-day use | Pending | Lost context, repeated input, manual interventions and time. Record an observed absence explicitly |
| Holds and decision | Pending | Each hold, reason, owner and next action, operator and consultant assessment, permissions withdrawn, implementation still open, separate deployment decision |

## Engineering attachment

An authorised host can call [recordOffJourney](../runner/off-journey.ts) in a fresh private directory (mode 0700) with the trusted PR source from #250, the reviewed and installed image inventory from #251, the current reader and the previously reviewed target. Pin the factory commit and `supervisedImages` digest, installation, project generation, repository, issue and PR identities, handover, policy, specification pin and assessed head. Never take these inputs from a browser request.

The helper reads current permitted originals and history and creates `engineering.json` once (mode 0600). It returns only an engineering status, a pending milestone and, when available, an opaque reference. Compare that reference with the canonical fingerprint of the private attachment. If access, observations or the inventory are unavailable, leave the attachment pending. A changed head or binding invalidates the review. Reopen the originals before deciding. A saved attachment cannot establish current eligibility.

## Redacted summary

Share only scoped, approved references. No internal links, identities, repository names, private revisions, free text from providers or raw results.

| Item | Public result | Approved reference |
| --- | --- | --- |
| Candidate and isolated CI | Pending | |
| 0.7-A and 0.7-B | Pending separately | |
| Authorised pilot and handover | Pending | |
| Engineering and head recheck | Pending | |
| Domain assessment and usability | Pending | |
| Recovery and remaining holds | Pending | |
| 0.7-C | Pending human assessment | |

A recording or Legacy route, a handover alone or any unobserved real step keeps 0.7-C pending. The [checklist](off-journey.md) ends before implementation merge.
