# Milestone A release record

On a separate rehearsal controller, use the [shared release check](rehearsal-record.md) to review the four turns and the independent Legacy run. Keep the original receipts. Use this template for evidence the controller does not yet collect.

Copy into private operator storage for each [rehearsal](workbench-release.md). Record UTC times, results and immutable, access-controlled references. Keep unredacted evidence private. Do not paste keys, payloads, model replies, project identities or raw job output into the release PR.

| Evidence | Initial status | Result and private reference |
| --- | --- | --- |
| Offline CI | Pending | Candidate commit, Node and Git versions, workflow run, skipped cases and reasons |
| Staging upgrade | Pending | Operator, time, previous and installed versions and commits, runner, admin and image digests, reporting protocol |
| Before and after | Pending | Backup and inventory, no-map routes, console login, queued IDs, active attempt and drain, prior results, credential versions and session lineage |
| Live assistant | Pending | Staging target reference, approved spend, FOSS:1 and FOSS-ASSISTANT:1, adapter registration, model, three reviewed answers and citations, two edit decisions, zero Git changes |
| Independent Legacy issue | Pending | Intake time between assistant calls, separate check, build and acceptance evidence, PR number, full tested head and required CI receipt |
| Disable and recovery | Pending | Redacted status references, unresolved sends, destination observations, access changes, holds, editable draft, preserved decisions and next eligible issue |
| Compatible downgrade | Pending | Restored version and commit, images, console, credential bindings, retained documents and context, approvals, restrictions, sessions, evidence and unchanged queue |
| Post-downgrade Legacy | Pending | Next eligible issue and single pickup, observed outcome and independent reference |
| Release decision | Pending | Operator, time, remaining holds, owner and resolution of each gap |

Attach the redacted `--status` result separately. Its upgrade and rollback reminder always refers to this manual record. Its evidence describes the observed head at verification time. Recheck if the PR changes. A missing or skipped observation stays pending. A recording cannot count as a provider call, and a Legacy PR cannot establish [protected engineering](https://github.com/thorsten-reitz/software-factory/issues/225).
