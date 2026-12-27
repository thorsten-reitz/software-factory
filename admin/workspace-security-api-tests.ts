import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { fossPolicy } from "../runner/security-foss.ts";
import type { PolicyInspection } from "../runner/security-inspection.ts";
import { resolvePolicy, type PolicyScope } from "../runner/security-policy.ts";
import { createHandler } from "./main.ts";
import { AGENT_SECURITY_JS } from "./workspace-action-security-view.ts";
import { CALLS_JS } from "./workspace-calls-view.ts";
import { EXECUTION_JS } from "./workspace-execution-view.ts";
import { historyScope } from "./workspace-links.ts";
import { host } from "./workspace-queue-tests.ts";
import type { PolicyLoad } from "./workspace-security.ts";
import type { WorkFact } from "./workspace-work-facts.ts";

const a = "sample-a", b = "sample-b", repo = "example/shared";
const origin = "https://factory.example.org";
const canary = "private-" + randomUUID();
const head = "d".repeat(40);
const prKey = "pr:3ceab3b0221e3c77ecef9618bc9db95110bb5f17d988e253d952a260e2a9f33a";
const issueKey = "issue:d80c522bace62bdbc4c39605a0662e9e64f6d503d9a43cb2da54ea5b4a5f41d9";
const now = Date.UTC(2027, 0, 1);
const url = (params: Record<string, string>) => "/workspace/security?" + new URLSearchParams(params);

function fixture(t: TestContext) {
  const h = host(t);
  const { cfg, sources, draft, publish } = h;
  for (const project of [a, b]) draft.memberships.push({ login: "audit", role: "auditor", project });
  const revision = publish();
  const scopes: PolicyScope[] = [];
  const loads: PolicyLoad = scope => {
    scopes.push(scope);
    return { now, author: canary, inputs: { destination: canary, provider: canary } };
  };
  const fact: WorkFact = {
    type: "pr", number: 42, requested: true, title: "Change", sourceId: canary, since: null,
    assignment: [], sourceRevision: head,
  };
  const reads: string[] = [];
  sources.read = async (_, name) => {
    reads.push(name);
    return name === repo ? [fact] : [];
  };
  const fields = (login: string, project = a) => ({ project, revision, scope: historyScope(login, revision) });
  const serve = (load?: PolicyLoad) => createHandler(() => cfg, undefined, undefined, sources, load);
  const handler = serve(loads);
  const get = async (login: string, path: string, status = 200, use = handler) => {
    const result = await use(new Request(origin + path, { headers: { "x-forwarded-user": login } }));
    assert.equal(result.status, status);
    assert.equal(result.headers.get("cache-control"), "no-store");
    const raw = await result.text();
    assert.ok(!raw.includes(canary), "private data in workspace response");
    return JSON.parse(raw);
  };
  const panel = async (login = "audit", project = a, previous?: string) => {
    const ref = previous ?? (await h.queue(login)).items[0].contexts.find(c => c.project === project)!.ref;
    const detail = await get(login, "/workspace/work?ref=" + ref);
    const { stamp } = detail.actions.find((action: { kind: string }) => action.kind === "continue");
    return { ...fields(login, project), ref, stamp };
  };
  return { ...h, scopes, fact, reads, get, fields, panel, serve };
}

test("#166 every scoped reader sees the same four policy results, never privileged host input", async t => {
  const { get, cfg, fields, scopes, reads, request } = fixture(t);
  const target = (login: string, project = a) => url({ ...fields(login, project), repo });
  for (const login of ["operator", "stranger", ""]) await get(login, target(login), 403);
  for (const login of ["alice", "untrusted"]) await get(login, target(login), 404);
  assert.equal((await request("audit", target("audit"), "POST")).status, 403);
  assert.equal(scopes.length, 0);
  const { actions } = await get("audit", target("audit")) as { actions: PolicyInspection[] };
  assert.deepEqual(actions.map(row => row.action), ["send", "review-access", "verify-change", "release"]);
  for (const action of actions) {
    const full = resolvePolicy(scopes[0], action.action, { now }, cfg.securityProfiles);
    assert.equal(action.policyRevision, full.policyRevision);
    assert.deepEqual(action.reasons, full.reasons);
    assert.deepEqual(action.checks.map(c => c.measure), full.checks.map(c => c.measure));
    assert.deepEqual(action.projects.map(p => p.id), [a, b]);
  }
  for (const login of ["both", "mixed", "audit"]) {
    for (const project of [a, b]) {
      const data = await get(login, target(login, project));
      assert.equal(data.login, login);
      assert.equal(data.project, project);
      assert.equal(data.repo, repo);
      assert.equal(data.preview, false);
      assert.deepEqual(data.actions, actions);
      assert.doesNotMatch(JSON.stringify(data.actions), /untrusted|example\/rb|example\/ra|other-reviewer|sourceId|ownerRef/);
    }
  }
  assert.ok(scopes.every(s => s.workItem === undefined));
  assert.equal(reads.length, 0);
});

test("#166 reject ambiguous targets, caller-supplied policy decisions and account switches before loading", async t => {
  const { fields, get, reads, scopes } = fixture(t);
  const args = { ...fields("audit"), repo };
  const base = url(args);
  for (const key of ["login", "project", "revision", "scope", "repo", "workItem", "action", "ref", "stamp",
    "provider", "source", "sourceRevision", "approved", "inputs", "author", "evidence", "candidate", "mode", "now"])
    await get("audit", base + "&" + key + "=" + canary, 404);
  for (const query of [{ scope: "" }, { revision: "" }, { project: "" }, { repo: "" },
    { preview: "0" }, { preview: canary }, { project: canary }, { repo: "example/rb" }])
    await get("audit", url({ ...args, ...query }), 404);
  await get("audit", base + "&preview=1&preview=1", 404);
  await get("both", base, 404);
  await get("audit", url({ ...args, revision: randomUUID() }), 409);
  assert.equal(scopes.length, 0);
  assert.equal(reads.length, 0);
});

test("#166 sealed item links verify the current source, stamp and membership even for history", async t => {
  const { fact, panel, scopes, get, reads, fields, sources, serve } = fixture(t);
  const params = await panel();
  reads.length = 0;
  await get("audit", url({ ...params, project: b }), 404);
  await get("audit", url({ ...params, ref: params.ref + "x" }), 404);
  await get("alice", url({ ...params, ...fields("alice") }), 404);
  await get("both", url(params), 404);
  assert.equal(reads.length, 0);
  const active = await get("audit", url(params));
  assert.deepEqual(reads, [repo]);
  assert.equal(active.stamp, params.stamp);
  assert.equal(active.actions[2].bindings.sourceRevision, head);
  assert.ok(scopes.length > 0 && scopes.every(s => s.workItem === prKey && s.repo === repo));
  const preview = await get("audit", url({ ...params, preview: "1" }));
  assert.ok(preview.preview && preview.actions.every((row: PolicyInspection) => row.preview && !row.ready));
  assert.deepEqual(preview.actions[2].checks, active.actions[2].checks);
  assert.equal(preview.actions[2].policyRevision, active.actions[2].policyRevision);
  const staleEvidence = serve(() => ({ now, inputs: { sourceRevision: "e".repeat(40) } }));
  await get("audit", url(params), 412, staleEvidence);
  scopes.length = 0;
  fact.sourceRevision = "b".repeat(40);
  await get("audit", url(params), 412);
  fact.sourceId = "replaced";
  await get("audit", url(params), 404);
  sources.read = async () => [];
  sources.historical = async () => ({ ...fact, terminal: "merged" });
  await get("audit", url(params), 404);
  fact.sourceId = canary;
  await get("audit", url(params), 412);
  assert.equal(scopes.length, 0);
  const reopened = await panel("audit", a, params.ref);
  const past = await get("audit", url(reopened));
  assert.equal(past.actions[2].bindings.sourceRevision, fact.sourceRevision);
});

test("#166 work-item policy identity is independent of display project and distinct across repositories", async t => {
  const { panel, queue, get, scopes, sources, fact } = fixture(t);
  for (const project of [a, b]) {
    const fields = await panel("audit", project);
    await get("audit", url(fields));
    assert.equal(scopes.at(-1)!.workItem, prKey);
  }
  sources.read = async (_, name) => name === "example/ra" ? [{ ...fact, sourceId: "different" }] : [];
  const ref = (await queue("audit")).items[0].contexts[0].ref;
  await get("audit", url(await panel("audit", a, ref)));
  const other = scopes.at(-1)!.workItem!;
  assert.match(other, /^pr:[a-f0-9]{64}$/);
  assert.notEqual(other, prKey);
});

test("#166 checking an issue cannot open a question and a failed read retries without cached grants", async t => {
  const { fact, get, sources, panel, draft, publish, scopes, fields } = fixture(t);
  Object.assign(fact, { type: "issue", stage: "question", sourceRevision: new Date(now).toISOString() });
  let questions = 0;
  sources.clarification = async () => { questions++; return null; };
  const params = await panel("both");
  const read = sources.read!;
  sources.read = async () => { throw new Error(canary); };
  assert.deepEqual(await get("both", url(params), 503), { error: "unavailable" });
  sources.read = read;
  await get("both", url(params));
  assert.equal(questions, 0);
  assert.equal(scopes[0].workItem, issueKey);
  scopes.length = 0;
  let current = "";
  sources.read = async (...args) => {
    draft.memberships = draft.memberships.filter(m => m.login !== "both" || m.project !== b);
    current = publish();
    return read(...args);
  };
  await get("both", url(params), 409);
  await get("both", url({ ...fields("both"), revision: current, scope: historyScope("both", current), repo }), 404);
  assert.equal(scopes.length, 0);
});

test("#166 the browser can inspect a reviewed candidate without leaking private content or activating it", async t => {
  const { cfg, get, fields, serve } = fixture(t);
  const path = url({ ...fields("audit"), repo });
  cfg.securityProfiles = { mode: "managed" };
  const wording = { en: "Review the audience", de: "Empfängerkreis prüfen" };
  const use = serve((scope, _, preview) => ({
    now, revisions: !preview ? [] : scope.projects.map(({ id, offerings }) => {
      const { plan, catalogues } = fossPolicy(scope.organisation, id, offerings);
      const disclosure = catalogues[0].measures.find(m => m.id === "FOSS-DISCLOSURE")!;
      disclosure.purpose = canary;
      disclosure.verification.evidenceSource = canary;
      return {
        project: id, revision: head, bindingRevision: scope.revision, source: canary, catalogues, plan,
        ismsApproved: true, ownerApproved: false, active: false, effectiveAt: now, expiresAt: now + 60_000,
        display: [{ measure: { id: disclosure.id, revision: disclosure.revision }, ...wording }],
      };
    }),
  }));
  const candidate = await get("audit", path + "&preview=1", 200, use);
  const disclosure = candidate.actions[0];
  assert.equal(disclosure.status, "preview");
  assert.deepEqual(disclosure.checks[0].display, wording);
  assert.ok(!disclosure.ready && disclosure.reasons.includes("owner-approval-required"));
  const active = await get("audit", path, 200, use);
  assert.equal(active.actions[0].status, "unavailable");
  assert.deepEqual(active.actions[0].checks, []);
});

test("#166 production defaults are read-only and distinguish missing, switched off and failed sources", async t => {
  const { cfg, get, fields, serve } = fixture(t);
  const path = url({ ...fields("audit"), repo });
  cfg.securityProfiles = { mode: "off" };
  const active = serve();
  const disabled = await get("audit", path, 200, active);
  assert.ok(disabled.actions.every((r: PolicyInspection) => r.status === "off" && !r.ready));
  cfg.securityProfiles.requiredSources = { example: "mandatory" };
  const missing = await get("audit", path, 200, active);
  assert.ok(missing.actions.every((r: PolicyInspection) => r.status === "unavailable" && !r.ready));
  const failed = serve(() => { throw new Error(canary); });
  assert.deepEqual(await get("audit", path, 503, failed), { error: "unavailable" });
  const drift = serve(() => { cfg.securityProfiles = { mode: "foss" }; return { now }; });
  await get("audit", path, 409, drift);
});

test("#227 reviewed assistance shows only host-projected limits and expires with the earliest check", () => {
  const assistance = {
    revision: "FOSS-ASSISTANT:1", purpose: "workbench", provider: "Example", model: "example-model",
    destination: "Model gateway", audience: "Contributors", sources: 2, maxCalls: 6, maxBytes: 16384, expiresAt: now + 30000,
    operations: ["model", "source-read", "tool-read"], classifications: ["public", "synthetic"],
    exclusions: ["writes", "publication", "restricted", "unclassified"], privateNotes: canary,
  };
  const base = {
    evaluatedAt: now, validUntil: new Date(now + 60000).toISOString(), status: "allow", next: "proceed",
    reasons: ["allowed"], inherited: [], classification: ["public"], sources: [], tools: [], writes: [], destinations: [], models: [],
    user: "Contributor", service: "Agent", provider: "Example", model: "example-model", observed: 0, changes: 0,
  };
  for (const lang of ["en", "de"]) {
    const en = lang === "en", values: string[] = [];
    const el = (tag: string, text: string) => {
      assert.notEqual(tag, "button");
      if (text) values.push(text);
      return { dataset: {}, setAttribute() {}, append() {} };
    };
    const line = (_box: unknown, _field: string, value: string) => values.push(value);
    const show = new Function("el", "line", "labels", "let sequence = 0;" + CALLS_JS + AGENT_SECURITY_JS + "; return agentView;")(
      el, line, { [lang]: { none: "-", fields: {}, reasons: {}, invalid: "invalid" } });
    assert.equal(show(base, lang).ttl, 60000);
    assert.doesNotMatch(values.join(" "), /Assistance session limits|Assistenzsitzung/);
    values.length = 0;
    assert.equal(show({ ...base, assistance }, lang).ttl, 30000);
    const summary = values.join(" ");
    assert.match(summary, en ? /Assistance session limits/ : /Grenzen der Assistenzsitzung/);
    assert.match(summary, en ? /Workbench assistance/ : /Workbench-Assistenz/);
    assert.match(summary, en ? /Model call · Source read · Tool read/ : /Modellaufruf · Quelle lesen · Mit Werkzeug lesen/);
    assert.match(summary, en ? /Public · Synthetic/ : /Öffentlich · Synthetisch/);
    assert.match(summary, en ? /Writes · Publication · Restricted material · Unclassified content/ :
      /Schreibzugriffe · Veröffentlichung · Geschützte Inhalte · Ungeprüfte Inhalte/);
    assert.ok(summary.includes("Example example-model Model gateway Contributors"));
    assert.ok(summary.includes("2 6 " + assistance.maxBytes.toLocaleString(lang)));
    assert.ok(!summary.includes(canary));
    assert.equal(show({ ...base, assistance: { ...assistance, expiresAt: now + 90000 } }, lang).ttl, 60000);
    values.length = 0;
    show({ ...base, status: "deny", next: "change", reasons: [
      "access-review", "independent-owner", "assistance-scope", "assistance-content", "budget", "revoked",
    ] }, lang);
    const guidance = values.join(" ");
    assert.match(guidance, en ? /project owner.*repository permissions.*independent owner/ : /Projektleitung.*Repository-Rechte.*unabhängig prüfen/);
    assert.match(guidance, en ? /fresh authorisation.*work local.*usage limit.*revoked/ : /neue Freigabe.*lokal.*Nutzungslimit.*widerrufen/);
    assert.ok(!guidance.includes("invalid"));
  }
});

test("#182 all six execution states show safe guidance, including observation-only unknown results", () => {
  const states = [
    ["queued", "waiting", "Queued", "In der Warteschlange"],
    ["stopped", "cancelled", "Stopped", "Gestoppt"],
    ["blocked", "policy", "Blocked", "Gesperrt"],
    ["in-flight", "running", "In flight", "In Ausführung"],
    ["unknown", "uncertain", "Outcome unknown", "Ergebnis unbekannt"],
    ["confirmed", "received", "Confirmed", "Bestätigt"],
  ];
  const at = Date.UTC(2027, 0, 1);
  for (const lang of ["en", "de"]) {
    const labels: string[] = [], values: string[] = [];
    const el = (_tag: string, value: string, cls: string) => {
      if (cls === "execution-status") labels.push(value);
      return { dataset: {}, append() {}, setAttribute() {} };
    };
    const line = (_box: unknown, _field: string, value: string) => values.push(value);
    const notes: string[] = [];
    const show = new Function("el", "line", "note", "button", CALLS_JS + EXECUTION_JS + "; return executionPanel;")(
      el, line, (message: string) => notes.push(message), () => assert.fail("no controls on read-only views"));
    show(states.map(([status, reason]) => ({
      status, reason, at, correlation: "1234abcd", stopRequested: status === "in-flight" || status === "unknown",
      last: status === "queued" ? undefined : { operation: "tool-write", at, result: "changed" },
    })), lang);
    assert.deepEqual(labels, states.map(s => s[lang === "en" ? 2 : 3]));
    assert.equal(notes.length, 2);
    assert.match(notes[0], lang === "en" ? /Stop requested/ : /Stopp angefordert/);
    assert.equal(values.length, 5 * states.length);
    assert.ok(values.every(Boolean));
    const details = values.join(" ");
    assert.match(details, lang === "en" ? /No effect confirmed/ : /Keine Wirkung bestätigt/);
    assert.match(details, lang === "en" ? /Tool write · Change confirmed/ : /Mit Werkzeug schreiben · Änderung bestätigt/);
    assert.match(details, lang === "en" ? /Do not retry/ : /Keine Wiederholung starten/);
    assert.match(details, /1234abcd/);
  }
});
