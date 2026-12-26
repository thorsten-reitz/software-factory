import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { workspacePrincipal } from "../admin/workspace-access.ts";
import type { WorkspaceMap } from "../admin/workspace-map.ts";
import { workspaceSecurity } from "../admin/workspace-security.ts";
import { activateWorkspace, previewWorkspace } from "../admin/workspace-store.ts";
import { loadConfig } from "./config.ts";
import type { PolicyScope } from "./security-policy.ts";

const repo = "example/shared", a = "sample-a", b = "sample-b";
const reader = "example-owner", partial = "example-contributor";
const request = { repo, project: a, workItem: "issue:42", action: "send" };

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-workspace-security-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({
    dataDir: join(root, "data"), repos: ["example/ra", "private/rb", repo],
    admin: { domain: "factory.example.org", users: [partial], workspace: { enabled: true } },
    allowedUsers: [partial],
  }));
  const cfg = loadConfig(file);
  cfg.securityProfiles = { mode: "foss" };
  const draft: WorkspaceMap = JSON.parse(readFileSync(new URL("../workspace-map.example.json", import.meta.url), "utf8"));
  draft.projects[1].repositories = [repo, "private/rb"];
  draft.memberships.push({ login: "Other-Reviewer", project: b, role: "owner" });
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "EXAMPLE-1", "reviewer").revision;
  const revision = publish();
  return { cfg, draft, publish, revision, target: { ...request, revision } };
}

test("#164 both views use the full host scope even for a read-only member", t => {
  const { cfg, draft, publish, revision, target } = fixture(t);
  assert.equal(workspacePrincipal(cfg, reader)?.repositories.find(r => r.repo === repo)?.answer, false);
  const scopes: PolicyScope[] = [];
  const calls: [string, boolean][] = [];
  const service = workspaceSecurity(() => cfg, reader, (scope, action, preview) => {
    calls.push([action, preview]);
    scopes.push(scope);
    return { now: 1000 };
  });
  const other = { ...target, project: b };
  const preview = service.preview(target);
  assert.deepEqual(service.preview(other), preview);
  const active = service.resolve(other);
  assert.deepEqual(service.resolve(target), active);
  assert.deepEqual(calls, [["send", true], ["send", true], ["send", false], ["send", false]]);
  assert.equal(preview.preview, true);
  assert.equal(active.preview, false);
  assert.equal(active.mode, "foss");
  assert.equal(active.bindingRevision, revision);
  assert.deepEqual(active.projects.map(p => p.id), [a, b]);
  assert.ok(active.checks.length);
  assert.deepEqual(active.checks, preview.checks);
  assert.deepEqual(active.constraints, preview.constraints);
  assert.equal(active.policyRevision, preview.policyRevision);
  for (const scope of scopes) assert.deepEqual(scope, {
    revision, organisation: "example", repo, workItem: "issue:42",
    projects: [
      { id: a, offerings: ["north", "south"], repositories: ["example/ra", repo], owners: [reader] },
      { id: b, offerings: ["south"], repositories: [repo, "private/rb"], owners: ["other-reviewer"] },
    ],
  });
  assert.doesNotMatch(JSON.stringify([preview, active]), /private\/rb|other-reviewer|example-owner/i);
  draft.projects[0].primary = "south";
  draft.projects.reverse();
  draft.offerings.reverse();
  const changed = service.resolve({ ...target, revision: publish() });
  assert.deepEqual(changed.constraints, active.constraints);
  assert.deepEqual(changed.checks, active.checks);
});

test("#164 no policy load for a partial grant, scope override or bad locator, even with profiles off", t => {
  const { cfg, target } = fixture(t);
  let loads = 0;
  const service = (login: string | null) => workspaceSecurity(() => cfg, login, () => {
    loads++;
    return { now: 1000 };
  });
  for (const mode of ["foss", "off"] as const) {
    cfg.securityProfiles = { mode };
    for (const view of ["preview", "resolve"] as const) {
      assert.throws(() => service(null)[view](target), /denied/);
      assert.throws(() => service(partial)[view](target), /not-found/);
      assert.throws(() => service(partial)[view]({ ...target, project: b }), /not-found/);
      for (const override of [
        { projects: [a] }, { offerings: [] }, { scope: {} }, { login: reader }, { mode: "off" },
        { preview: true }, { now: 1234 }, { evidence: [] }, { approved: true },
        { project: "sample-c" }, { repo: "private/rb" }, { workItem: "" }, { workItem: null },
        { workItem: "../another" }, { action: "answer" }, { revision: undefined },
      ]) assert.throws(() => service(reader)[view]({ ...target, ...override }), /not-found/);
    }
  }
  assert.equal(loads, 0);
  assert.equal(service(reader).resolve(target).mode, "off");
});

test("#164 reject stale bindings before and after loading and hide private failure details", t => {
  const { cfg, draft, publish, target } = fixture(t);
  let loads = 0;
  const service = workspaceSecurity(() => cfg, reader, () => {
    loads++;
    draft.memberships = draft.memberships.filter(m => m.login !== reader || m.project !== b);
    publish();
    return { now: 1000 };
  });
  assert.throws(() => service.resolve(target), /scope-changed/);
  assert.throws(() => service.preview(target), /scope-changed/);
  assert.equal(loads, 1);
  const revision = publish();
  assert.throws(() => service.resolve({ ...target, revision }), /not-found/);
  assert.equal(loads, 1);
  const broken = workspaceSecurity(() => cfg, reader, () => { throw new Error("private source path"); });
  assert.throws(() => broken.resolve({ ...target, repo: "example/ra", revision }), { message: "unavailable" });
});

test("#164 a host setting change during evaluation invalidates the result", t => {
  const { cfg, target } = fixture(t);
  const service = workspaceSecurity(() => cfg, reader, () => {
    cfg.securityProfiles = { mode: "off" };
    return { now: 1000 };
  });
  assert.throws(() => service.resolve(target), /scope-changed/);
});
