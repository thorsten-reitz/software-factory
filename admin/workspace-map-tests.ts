import assert from "node:assert/strict";
import { test } from "node:test";
import "./workspace-preferences-tests.ts";
import { inspectMap, membershipsFor, previewChanges, repositoryProjects, validateMap, type WorkspaceMap } from "./workspace-map.ts";

const repos = ["org/ra", "org/rb", "org/shared", "org/unlinked"];
function fixture(): WorkspaceMap {
  return {
    organisation: { id: "org", name: "Example", defaults: { language: "en", theme: "light" } },
    offerings: [
      { id: "north", name: "North", defaults: { language: "de" } },
      { id: "south", name: "South", defaults: { theme: "navy" } },
    ],
    projects: [
      { id: "a", name: "Demo", offerings: ["north", "south"], primary: "north", repositories: ["ORG/Shared", "org/ra"] },
      { id: "b", name: "Demo", offerings: ["south"], repositories: ["org/rb", "org/shared"] },
      { id: "solo", name: "Standalone", offerings: [], repositories: [] },
    ],
    memberships: [
      { login: "Alice", project: "a", role: "contributor" },
      { login: "bob", project: "b", role: "owner" },
      { login: "both", project: "a", role: "owner" },
      { login: "both", project: "b", role: "auditor" },
      { login: "reader", project: "solo", role: "auditor" },
    ],
  };
}

test("map validation is idempotent, canonicalises repository identities and inspects all links and gaps", () => {
  const draft = fixture();
  const active = validateMap(draft, repos);
  assert.equal(JSON.stringify(validateMap(active, repos)), JSON.stringify(active));
  assert.equal(draft.projects[0].repositories[0], "ORG/Shared");
  assert.deepEqual(repositoryProjects(active, "ORG/SHARED"), ["a", "b"]);
  assert.deepEqual(repositoryProjects(active, "org/unlinked"), []);
  assert.deepEqual(repositoryProjects(active, "org/unknown"), []);
  const inspection = inspectMap(active, repos);
  assert.deepEqual(inspection.unlinked, ["org/unlinked"]);
  assert.deepEqual(inspection.repositories[2], { repo: "org/shared", projects: ["a", "b"], offerings: ["north", "south"] });
  assert.equal(active.projects[1].primary, "south");
  assert.equal(active.projects[2].primary, undefined);
});

test("old maps retain their reviewed shape and new defaults and permitted choices are strictly checked", () => {
  const draft = fixture();
  const { organisation, offerings, projects } = draft;
  assert.equal(JSON.stringify(validateMap(draft, repos).organisation), JSON.stringify(organisation));
  const withChoices = (choices: unknown) => validateMap({ ...draft, organisation: { ...organisation, choices } }, repos);
  for (const invalid of [
    null, [], { language: "en" }, { language: ["en", "fr"] }, { language: ["de"] },
    { view: ["projects"] }, { theme: [] }, { theme: ["light", "light"] }, { order: [null] }, { role: ["auditor"] },
  ]) assert.throws(() => withChoices(invalid), /organisation.choices/);
  assert.throws(() => validateMap({ ...draft, offerings: [{ ...offerings[0], choices: {} }] }, repos), /unknown field/);
  assert.throws(() => validateMap({ ...draft, projects: [{ ...projects[0], choices: {} }] }, repos), /unknown field/);
  for (const invalid of [{ order: "other" }, { view: "admin" }, { theme: "red" }, { language: [] }, { trust: true }]) {
    assert.throws(() => validateMap({ ...draft, projects: [{ ...projects[0], defaults: invalid }] }, repos), /defaults/);
  }
  const limited = withChoices({ language: ["en"] });
  assert.deepEqual(validateMap(limited, repos), limited);
  const [project] = membershipsFor(limited, "alice");
  assert.equal(project.defaults.language, "en");
  assert.equal(project.sources.language, "org");
  assert.deepEqual(previewChanges(validateMap(draft, repos), limited, repos).repositories, []);
});

test("explicit membership only, stable IDs across renames, all offering sources and per-field display defaults", () => {
  const before = validateMap(fixture(), repos);
  assert.deepEqual(membershipsFor(before, "operator"), []);
  assert.deepEqual(membershipsFor(before, "both").map(m => m.id), ["a", "b"]);
  assert.deepEqual(membershipsFor(before, "ALICE"), [{
    id: "a", name: "Demo", role: "contributor", offerings: [{ id: "north", name: "North" }, { id: "south", name: "South" }],
    primary: "north", defaults: { language: "de", theme: "light" }, sources: { language: "north", theme: "org" },
  }]);
  assert.deepEqual(membershipsFor(before, "reader")[0].sources, { language: "org", theme: "org" });

  const draft = fixture();
  draft.projects[0].primary = "south";
  const switched = validateMap(draft, repos);
  const view = membershipsFor(switched, "Alice")[0];
  assert.deepEqual(view.defaults, { language: "en", theme: "navy" });
  assert.deepEqual(view.offerings, membershipsFor(before, "Alice")[0].offerings);
  assert.deepEqual(previewChanges(before, switched, repos), { affectedProjects: ["a"], roleChanges: [], repositories: [] });
  draft.projects[0].name = "Renamed";
  draft.offerings[1].name = "New label";
  const renamed = validateMap(draft, repos);
  assert.deepEqual(renamed.memberships, switched.memberships);
  assert.deepEqual(previewChanges(switched, renamed, repos), { affectedProjects: ["a", "b"], roleChanges: [], repositories: [] });
  draft.projects[0].defaults = { language: "de" };
  const changed = validateMap(draft, repos);
  assert.deepEqual(membershipsFor(changed, "alice")[0].sources, { language: "a", theme: "south" });
  assert.deepEqual(previewChanges(renamed, changed, repos).affectedProjects, ["a"]);
});

test("invalid references, ambiguous primaries, conflicting grants and unknown privilege fields are rejected", () => {
  const { organisation, offerings, projects, memberships } = fixture();
  const a = projects[0];
  for (const [patch, diagnostic] of [
    [{ projects: [a, a] }, /duplicate identifier/],
    [{ offerings: [...offerings, offerings[0]] }, /duplicate identifier/],
    [{ organisation: { ...organisation, defaults: { theme: "navy" } } }, /language and theme/],
    [{ projects: [{ ...a, primary: undefined }] }, /primary/],
    [{ projects: [{ ...a, primary: ["north", "south"] }] }, /primary/],
    [{ projects: [{ ...a, offerings: ["south"] }] }, /primary/],
    [{ projects: [{ ...a, offerings: ["unknown"] }] }, /offerings.*unknown/],
    [{ projects: [{ ...a, offerings: ["north", "north"] }] }, /duplicate link/],
    [{ projects: [{ ...a, repositories: ["org/no-such-repo"] }] }, /repositories.*unknown/],
    [{ projects: [{ ...a, repositories: ["org/ra", "ORG/RA"] }] }, /duplicate link/],
    [{ memberships: [{ ...memberships[0], project: "unknown" }] }, /project is unknown/],
    [{ memberships: [{ ...memberships[0], role: "operator" }] }, /role is unknown/],
    [{ memberships: [{ ...memberships[0], login: "alice,bob" }] }, /login/],
    [{ memberships: [...memberships, { login: "ALICE", project: "a", role: "auditor" }] }, /duplicate membership/],
    [{ memberships: [...memberships, memberships[0]] }, /duplicate membership/],
    [{ allowedUsers: ["alice"] }, /unknown field/],
    [{ projects: [{ ...a, defaults: { role: "owner" } }] }, /unknown field/],
  ] as const) assert.throws(() => validateMap({ ...fixture(), ...patch }, repos), diagnostic);
  assert.throws(() => validateMap(fixture(), [...repos, "ORG/RA"]), /Duplicate configured repository/);
});

test("preview shows both expansion and loss on a shared repository, including an auditor restriction", () => {
  const before = validateMap(fixture(), repos);
  const initial = previewChanges(null, before, repos);
  assert.deepEqual(initial.repositories.find(r => r.repo === "org/shared")?.gained, [{ login: "both", capabilities: ["read"] }]);
  const draft = fixture();
  draft.projects[1].repositories = ["org/rb"];
  const after = validateMap(draft, repos);
  const expansion = [{ login: "alice", capabilities: ["read", "answer"] }, { login: "both", capabilities: ["answer"] }];
  assert.deepEqual(previewChanges(before, after, repos), {
    affectedProjects: ["a", "b"], roleChanges: [],
    repositories: [{ repo: "org/shared", before: ["a", "b"], after: ["a"], gained: expansion, lost: [] }],
  });
  assert.deepEqual(previewChanges(after, before, repos).repositories[0].lost, expansion);
  draft.projects[0].repositories = ["org/ra"];
  const gap = previewChanges(after, validateMap(draft, repos), repos).repositories[0];
  assert.deepEqual(gap.after, []);
  assert.deepEqual(gap.gained, []);
  assert.deepEqual(gap.lost.map(g => g.login), ["alice", "both"]);
});

test("role changes affect other linked projects without granting any unlinked repository", () => {
  const before = validateMap(fixture(), repos);
  const draft = fixture();
  draft.memberships[3].role = "contributor";
  const change = previewChanges(before, validateMap(draft, repos), repos);
  assert.deepEqual(change.affectedProjects, ["a", "b"]);
  assert.deepEqual(change.roleChanges, [{ login: "both", project: "b", before: "auditor", after: "contributor" }]);
  assert.deepEqual(change.repositories.map(r => r.repo), ["org/rb", "org/shared"]);
  for (const r of change.repositories) assert.deepEqual(r.gained, [{ login: "both", capabilities: ["answer"] }]);
});
