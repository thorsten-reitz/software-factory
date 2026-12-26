import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { permittedRepositories, validateMap } from "./workspace-map.ts";
import { activateWorkspace, activeWorkspace, previewWorkspace, type WorkspaceSource } from "./workspace-store.ts";
import { readPreferences, resolvePreferences, writePreference, type PreferenceKey } from "./workspace-preferences.ts";

const repos = ["org/shared"];
function fixture() {
  return validateMap({
    organisation: {
      id: "org", name: "Example", defaults: { language: "en", theme: "light", order: "oldest", view: "context" },
      choices: { order: ["oldest", "project"], view: ["context", "projects"] },
    },
    offerings: [
      { id: "first", name: "One", defaults: { theme: "navy", language: "de", order: "project" } },
      { id: "second", name: "Two", defaults: { theme: "light", view: "projects" } },
    ],
    projects: [
      { id: "a", name: "A", offerings: ["first", "second"], primary: "first", repositories: repos, defaults: { language: "en" } },
      { id: "b", name: "B", offerings: ["second"], repositories: repos, defaults: { theme: "navy" } },
    ],
    memberships: [
      { login: "alice", project: "a", role: "owner" },
      { login: "alice", project: "b", role: "auditor" },
      { login: "bob", project: "b", role: "owner" },
    ],
  }, repos);
}

function storage(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "sf-preferences-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("preferences follow the selected project and primary while every shared-repository restriction stays in force", () => {
  const map = fixture();
  const personal = { language: { value: "de", version: "one" } };
  const a = resolvePreferences(map, "a", personal);
  assert.deepEqual(a.language.sources.map(s => [s.level, s.value]), [
    ["organisation", "en"], ["offering", "de"], ["project", "en"], ["personal", "de"],
  ]);
  assert.deepEqual(a.order.choices, ["oldest", "project"]);
  assert.equal(a.order.value, "project");
  assert.equal(a.view.value, "context");
  assert.equal(a.theme.value, "navy");
  assert.doesNotMatch(JSON.stringify(a), /"second"|"Two"/);
  const b = resolvePreferences(map, "b", personal);
  assert.equal(b.order.value, "oldest");
  assert.equal(b.view.value, "projects");
  assert.equal(b.theme.sources.at(-1)?.id, "b");
  assert.doesNotMatch(JSON.stringify(b), /"first"|"One"/);
  const allowed = [{ repo: "org/shared", projects: ["a", "b"], offerings: ["first", "second"], answer: false }];
  for (const primary of ["first", "second"]) {
    map.projects[0].primary = primary;
    assert.deepEqual(permittedRepositories(map, "alice", repos), allowed);
    assert.deepEqual(permittedRepositories(map, "bob", repos), []);
  }
  const switched = resolvePreferences(map, "a", personal);
  assert.equal(switched.theme.value, "light");
  assert.equal(switched.language.value, "de");
  assert.equal(switched.order.value, "oldest");
  assert.equal(resolvePreferences(map, undefined, {}).view.value, "context");
});

test("previously allowed and obsolete values are skipped, reported and never reflected", () => {
  const map = fixture();
  map.organisation.choices = { theme: ["light"], order: ["oldest"] };
  const settings = resolvePreferences(validateMap(map, repos), "a", {
    language: { value: "unknown-legacy-value", version: "one" }, theme: { value: "navy", version: "two" },
  });
  assert.equal(settings.theme.ignored, true);
  assert.equal(settings.theme.saved, true);
  assert.equal(settings.theme.value, "light");
  assert.deepEqual(settings.theme.sources.map(s => s.level), ["organisation"]);
  assert.equal(settings.order.ignored, true);
  assert.equal(settings.order.saved, false);
  assert.equal(settings.order.value, "oldest");
  assert.equal(settings.language.ignored, true);
  assert.equal(settings.language.sources.at(-1)?.id, "a");
  assert.equal(settings.view.ignored, false);
  assert.doesNotMatch(JSON.stringify(settings), /unknown-legacy-value|navy/);
});

test("a reviewed policy change rechecks saved choices without editing the account or the old map", t => {
  const cfg = { dataDir: storage(t), repos };
  function publish(source: WorkspaceSource) {
    const { approval } = previewWorkspace(cfg, source);
    return activateWorkspace(cfg, source, approval, "CHANGE-1", "maintainer");
  }
  const draft = fixture();
  draft.organisation.defaults = { language: "en", theme: "light" };
  delete draft.organisation.choices;
  const first = publish({ draft });
  const { account } = writePreference(cfg.dataDir, "alice", "view", "projects", "0");
  const current = () => resolvePreferences(activeWorkspace(cfg).map, "a", readPreferences(cfg.dataDir, "alice"));
  assert.equal(current().view.value, "projects");
  publish({ draft: { ...draft, organisation: { ...draft.organisation, choices: { view: ["work"] } } } });
  assert.equal(current().view.ignored, true);
  assert.equal(current().view.value, "work");
  assert.deepEqual(readPreferences(cfg.dataDir, "alice"), account);
  publish({ rollback: first.revision });
  assert.deepEqual(activeWorkspace(cfg).map, draft);
  assert.equal(current().view.value, "projects");
});

test("two device snapshots merge different fields, report same-field conflicts and keep reset versions", t => {
  const dir = storage(t);
  const map = fixture();
  const open = (login = "alice") => resolvePreferences(map, "a", readPreferences(dir, login));
  const first = open(), second = open("ALICE");
  assert.deepEqual(readdirSync(dir), []);
  const saved = writePreference(dir, "Alice", "theme", "light", first.theme.version);
  assert.equal(saved.conflict, false);
  const merged = writePreference(dir, "alice", "view", "projects", second.view.version);
  assert.equal(merged.conflict, false);
  assert.equal(open().theme.value, "light");
  assert.equal(open().view.value, "projects");
  assert.equal(open("bob").theme.value, "navy");
  assert.equal(open("bob").view.value, "context");
  const conflict = writePreference(dir, "alice", "theme", "navy", second.theme.version);
  assert.equal(conflict.conflict, true);
  assert.deepEqual(conflict.account, merged.account);
  assert.deepEqual(readPreferences(dir, "alice"), merged.account);
  assert.equal(writePreference(dir, "alice", "theme", "navy", conflict.account.theme!.version).conflict, false);
  assert.equal(open().theme.value, "navy");
  const reset = writePreference(dir, "alice", "theme", null, open().theme.version);
  assert.equal(reset.conflict, false);
  assert.equal(open().theme.saved, false);
  assert.equal(open().theme.sources.at(-1)?.id, "first");
  map.projects[0].primary = "second";
  assert.equal(open().theme.value, "light");
  assert.equal(open().view.value, "projects");
  assert.equal(writePreference(dir, "alice", "theme", "navy", first.theme.version).conflict, true);
  assert.deepEqual(readdirSync(dir), ["workspace-preferences"]);
  const store = join(dir, "workspace-preferences");
  assert.deepEqual(readdirSync(store), ["user-alice.json"]);
  if (process.platform !== "win32") assert.equal(statSync(join(store, "user-alice.json")).mode & 0o777, 0o600);
});

test("unknown fields, invalid accounts and read failures never overwrite saved data", t => {
  const dir = storage(t);
  const { account } = writePreference(dir, "alice", "order", "oldest", "0");
  for (const key of ["role", "approval", "provider", "constructor", "__proto__"]) {
    assert.throws(() => writePreference(dir, "alice", key as PreferenceKey, null, "0"));
  }
  assert.throws(() => writePreference(dir, "alice", "view", "admin", "0"));
  assert.throws(() => writePreference(dir, "../alice", "view", "work", "0"));
  assert.deepEqual(readPreferences(dir, "alice"), account);
  const path = join(dir, "workspace-preferences", "user-alice.json");
  for (const malformed of ["{", "[]", "null", '{"theme":{}}', '{"role":"owner"}']) {
    writeFileSync(path, malformed);
    assert.throws(() => readPreferences(dir, "alice"));
    assert.throws(() => writePreference(dir, "alice", "theme", "light", "0"));
    assert.equal(readFileSync(path, "utf8"), malformed);
  }
});
