---
name: to-factory
description: Hand an approved feature spec to the Software Factory. Runs the factory's check locally first (same rules as the server), so problems get fixed in the spec before handover, then creates a GitHub issue with the factory label that points to the spec. Use after /write-spec, once the spec is committed and pushed.
argument-hint: "PROJ-X"
user-invocable: true
disable-model-invocation: true
---

# Hand Over to the Software Factory

Hands a finished spec, approved by the human, to the Software Factory. Before the handover it runs the factory's check locally. Every problem found here saves a round trip later: question on the issue, spec fix, push, comment, new check.

**Language:** the issue is written in the project language (`.factory/setup.json` → `language`, `de` if missing). Talk to the user in the language they write in.

## Steps

1. **Find the spec:** `ls -d features/<PROJ-X>-*/` → it must contain `spec.md`. If there is none, stop: tell the user there is no spec for <PROJ-X> yet and to run `/write-spec` first.

2. **Check that the spec is on GitHub.** The factory reads it from the default branch, not from your machine.
   - Default branch: `gh repo view --json defaultBranchRef --jq .defaultBranchRef.name`
   - `git fetch origin` and check that `spec.md` is identical on `origin/<default-branch>`: `git diff --quiet origin/<default-branch> -- features/<folder>/spec.md`
   - If it is changed locally, not committed or not pushed: tell the user what is missing and ask whether you should commit and push. Never push without asking.

3. **Avoid a duplicate handover:** `gh issue list --label factory --state open --search "<PROJ-X> in:title" --json number,title`. If there is already an open issue, show its link and stop.

4. **Pre-check.** Apply the factory's check rules to the spec, exactly as the server will.
   - Read [check-rules.md](check-rules.md) completely. It is the same file the factory uses.
   - Read everything the rules name **as it is on `origin/<default-branch>`** (`git show origin/<default-branch>:<path>`), not as it is in your working copy: the factory sees only the default branch.
   - Go through the rules one by one. For rule 6 (dependencies) and rule 8 (prerequisites of platform specs), list **every** dependency and every prerequisite with its state, even the fine ones, e.g.:
     ```
     Dependencies:
     - PROJ-8 Login: merged (#12 done)
     - PROJ-9 Profile: not merged, handed over (#15, In progress) → the factory will wait for it
     - PROJ-11 Export: not merged, not handed over → blocks
     ```
     A dependency counts as merged if its factory issue has the label `factory:done`, or if its code is on the default branch without a factory issue (then say how you know).
   - Use the outcomes from the rules. Group the findings:
     - **Would block the check** (outcome question or rejected): each with the criterion or section concerned, why the factory would stop, and a concrete change to the spec (the exact new wording where possible).
     - **The factory will wait** (outcome waiting): the dependencies that are handed over but not merged. Not a problem: the factory checks now, waits, and builds by itself once they are merged.
     - **Notes** (no effect on the outcome): things worth knowing, e.g. keys that will be generated at test time.
   - No findings in the first two groups → say so in one line and go to step 5.
   - **Blocking findings:** show them and ask the user what to do:
     - **Fix the spec now** (recommended): change `spec.md` only after the user agrees to the change. Then ask whether to commit and push it, and start again at step 2.
     - **Hand over anyway:** only when the user says so explicitly. The factory will then ask or reject on the issue.
   - Never create the issue while blocking findings are open, unless the user explicitly chose to hand over anyway.

5. **Create the issue:**
   - Title: `<PROJ-X>: <feature name from the spec>`
   - Label: `factory`
   - Body in the project language. The first line `Spec: …` stays exactly like this in every language, the factory looks for it:
     ```
     Spec: features/<folder>/spec.md

     <one sentence on what it is about, from the user stories>

     **<"Acceptance criteria (short)" in the project language>:**
     - <ID>: …
     - <ID>: …

     **<"Depends on" in the project language>:** #<issue> (<PROJ-ID>), …     ← only if step 4 found dependencies that are not merged yet

     _<"The spec is the contract. The factory builds against it and asks here if anything is unclear." in the project language>_
     ```
     Use the criterion IDs exactly as in the spec (`AK-1` in German specs, `AC-1` otherwise). German example:
     ```
     Spec: features/PROJ-3-genre-sortierung/spec.md

     Nutzer können ihre Bibliothek nach Genre sortieren.

     **Akzeptanzkriterien (Kurzfassung):**
     - AK-1: …

     **Abhängig von:** #15 (PROJ-9)

     _Die Spec ist der Vertrag. Die Factory baut danach und meldet sich hier bei Fragen._
     ```
   - Command: `gh issue create --label factory --title "…" --body-file <file>`
   - Do **not** change `features/INDEX.md` here. The board shows the progress; after the merge the factory sets the status to `Done` on the default branch.

6. **Report back to the user:** the issue link, the result of the pre-check in one line, and that the factory picks the issue up within a minute. If it depends on unmerged features: the factory checks it now, then waits (status **Waiting** / **Wartet**) and starts building by itself once they are merged. Progress is visible via the labels on the issue and the board.
