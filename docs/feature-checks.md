# Check a feature before handover

Start with the target repository. The default branch supplies the project language, feature index, existing specifications and dependencies. Use one testable, deployable feature per draft. If a decision about scope, security, cost or a public contract is still open, settle it before requesting review. Keep private examples in the notebook. Write only material approved for the repository in the specification fields.

## Draft in the project language

Use the suggested free `PROJ-N` ID. An existing row, even at **Roadmap**, reserves its ID. The suggestion also skips IDs found in existing spec paths and issue titles. Another author may take the ID before your review, so check the refreshed index. A correction of your own merged specification retains its original ID and directory.

Cover the user story, scope, explicit exclusions, security requirements, named inputs, named outputs and product decisions. Record the reason for each significant decision, its date and rejected options where applicable. Describe load, limits, pinned technical constraints and accepted cost drivers as in [the specification guide](../local-skills/write-spec/SKILL.md). Leave unpinned technology choices to design. A mandatory limit needs a measurable criterion specifying the volume, threshold and measurement.

Put one criterion or edge case on each line. The editor adds IDs, or you can supply explicit IDs to preserve existing references. The examples below describe a count. A separate decision is needed before treating more than one component as a failure.

| Field | English | Deutsch |
| --- | --- | --- |
| Criterion | Given two disconnected road loops, when evaluated, then report two components. | Angenommen zwei getrennte Straßenringe, wenn das Netz geprüft wird, dann melde zwei Komponenten. |
| Edge case | Given no road links, when evaluated, then report zero components. | Angenommen keine Straßenverbindungen, wenn das Netz geprüft wird, dann melde null Komponenten. |
| Dependency | PROJ-3 (read road links) | PROJ-3 (Straßenverbindungen lesen) |
| Human prerequisite | [ ] Grant access to the staging dataset | [ ] Zugriff auf den Testdatenbestand gewähren |

English uses `AC-1` and German `AK-1`. Both use `EC-1`. Each draft proposes the specification at `features/PROJ-N-name/spec.md` and the corresponding entry in `features/INDEX.md`. The repository status remains **Planned** after writing the specification. The notebook's dependency state and the board's progress are separate.

## Read the dependencies

List each prerequisite on its own line. Use the local feature ID and name the capability you consume. Use `owner/library: PROJ-4 (capability)` for a shared library. The shared checker must verify availability in the version actually consumed. The factory waits only for issues in the target repository.

The suggested order follows the dependencies in the specifications and the explicit chains and parallel prerequisites in the [project index](../local-skills/init/SKILL.md). A cycle or unknown target identifies the feature that declared it. Resolve the cause before submitting that feature or its descendants. Independent work remains available.

| Finding | Next action |
| --- | --- |
| Blocked | Correct duplicate IDs, the index, a cycle, missing target, disclosure problem or rejected requirement. If the checker is unavailable, restore the authorised service and validate again. |
| Question | Clarify the requirement or resolve a missing decision. For an unmerged prerequisite without an active factory issue, hand it over first or show where it has already shipped. |
| Human prerequisite | Complete the named step. Use `[x]` only when confirmed. The reviewed default-branch specification must contain the update. |
| Waiting | The referenced factory issue is already in progress. The handover may proceed with its issue number. Building waits for the prerequisite to merge. |
| Ready | In a draft preview, the structural check found no open items. After merge, the shared checker must independently validate the exact default-branch version. The engineering route and publication approvals remain separate. |

## Host verification

The host supplies a fresh [repository snapshot](../runner/feature-specification-graph.ts). A trusted `SpecEvaluator` must resolve the [shared check rules](../local-skills/to-factory/check-rules.md) against the same head, including relevant code, architecture and decisions, designs, product requirements, stack and library versions. The [existing checker](../runner/spec-assessment.ts) validates the result and requires a test scenario for each accepted criterion. Withhold the evaluator if any required evidence is unavailable. The service cannot infer semantic approval from a structurally complete form.

Keep the reviewed assessment stable for the same inputs. The validation digest includes the snapshot identity, index, exact specification, dependency state and assessment. Recheck before confirmation and on pickup. A changed result requires a new preview. The public issue uses the exact `Spec:` line, first story, numbered acceptance criteria, waiting issue references and contract reminder. No notebook attribution or delivery reference is added.

Run `node --test runner/feature-specification.test.ts runner/spec-assessment.test.ts` in Node 24 for the isolated English and German examples, review revision checks, changed criteria, dependency ordering, disclosure and failure cases.
