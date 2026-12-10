# Check rules

The factory's check (phase "Check" on the server) and the pre-check in `/to-factory` (locally, before handover) apply these rules to a **feature spec**. Both use this one file: the job image appends it to the factory playbook, and `/to-factory` reads it from its skill folder. Change the rules here, nowhere else.

Every finding leads to one outcome:
- **question**: small and clearly resolvable (one criterion unclear, one decision missing, one contract to define)
- **rejected**: fundamentally not buildable; the spec has to be revised
- **waiting**: buildable, but features it needs are handed over to the factory and not merged yet
- **approved**: buildable now

## Read

Read everything **as it is on the default branch**. That is what the factory builds against.

- the spec, completely
- `docs/stack.md`, `docs/PRD.md`, `features/INDEX.md`
- if the repo has `docs/architecture.md`: the document and the decision records under `docs/decisions/` whose **Status** is "in force" ("in Kraft"). Without the document, rule 3 checks against the rest as before.
- the specs and `design.md` files of every feature this spec names, depends on or changes
- the existing code wherever the spec touches it

## Check

1. **Testable.** Every acceptance criterion and edge case can be tested as written: a clear starting point, action and expected result. One unclear criterion → question. Many, or the core of the feature → rejected.
   A criterion that states a **limit** (response time, memory, storage, throughput, cost) names the figure, the volume it must hold at and how it is measured. The Given/When part can supply the volume and what is measured ("Given a component does not respond, when `/health` is requested, then it answers within 5 s"). Figure, volume or measurement missing → question that proposes the missing parts, e.g. the volume from the spec's "Load and limits" ("Last und Grenzen").
2. **Consistent within the spec.** Criteria don't contradict each other or the edge cases. Examples, tables and numbers agree with the criteria: a count the spec states ("43 cases") matches what it lists; values in an example satisfy the spec's own rules. Contradiction → question if one decision resolves it, otherwise rejected.
3. **Consistent with the rest.** No contradiction with the existing code, other specs, `design.md` files, the PRD, `docs/architecture.md` (building blocks and their rules, owners of data, interfaces) or a decision record in force. Same outcomes as 2, with one exception: a record in force binds. If the spec cannot be built without going against one (its criteria or Technical Constraints demand what the record excludes) → question that names the record and why the spec conflicts with it, and offers two options with your recommendation: keep the record and change the approach (say what the spec would have to say instead), or replace the record (the build then writes a new record and sets the old one to "replaced by <file>" / "ersetzt durch <Datei>"). A conflict that another way of building avoids is no finding: the design follows the record.
4. **Contracts with other features.** Wherever the spec relies on another feature (data it reads, an API or function it calls, events, a UI entry point), what it uses must be defined: in this spec, or in the other feature's spec or `design.md`, or in its merged code. Undefined → question that names the missing contract and offers 2–3 concrete options.
5. **Stack.** It fits `docs/stack.md`: the criteria and the section "Technical Constraints" ("Technische Vorgaben"; in older specs "Technical Requirements" / "Technische Anforderungen"). A new service that isn't planned there (database, login, payment, queue …) → rejected.
6. **Dependencies.** Every feature the spec needs is on the default branch. Sources: the spec's "Dependencies" section, the build order in `features/INDEX.md`, and what the criteria imply. For each one that is not merged yet:
   - handed over to the factory, meaning an issue with label `factory` whose title starts with its PROJ-ID (`gh issue list --label factory --state all --search "PROJ-8 in:title" --json number,title,state,labels`), and not closed without a merge → **waiting**, naming those issues;
   - not handed over (no such issue, or closed without a merge) → question: hand it over first and reply with its issue number, or say where it already exists.
   - in another repo, e.g. a part of a shared library listed in `docs/stack.md` ("Shared libraries" / "Geteilte Bibliotheken"): it counts as merged when the version this project consumes contains it; otherwise → question (the factory waits only for issues in this repo): release it there and raise the version here, or say where it already exists.
7. **Keys and signed artifacts.** If the spec implies committing private keys, PEM blocks, signed artifacts (JWS, certificates) or tokens, e.g. as test fixtures: fine if they can be generated at test time (say so in the result). If the spec demands them as committed files → question: the secret scan will block them.
8. **Platform specs only** (the header has `**Typ:** Plattform` or `**Type:** Platform`): every item under **Voraussetzungen (Mensch)** / **Prerequisites (human)** is ticked (`- [x]`) on the default branch or confirmed by the human in an issue comment. Nobody can verify these items from the repo. Any open item → question that lists the open items.

Older specs and platform specs may lack the sections "Load and limits", "Technical Constraints" and "Accepted cost drivers" ("Last und Grenzen", "Technische Vorgaben", "Akzeptierte Kostentreiber"). A missing section is not a finding. Accepted cost drivers are the human's decision: not a finding either.

## Decide

If there are several findings, the strongest outcome wins: rejected, then question, then waiting, then approved. A question comes before waiting: settle it first, so the waiting time isn't wasted.
