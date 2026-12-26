import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { policyCommand } from "../admin/policy-cli.ts";
import { workspaceSecurity } from "../admin/workspace-security.ts";
import { activateWorkspace, activeWorkspace, previewWorkspace } from "../admin/workspace-store.ts";
import type { WorkspaceMap } from "../admin/workspace-map.ts";
import { loadConfig } from "./config.ts";
import type { Plan } from "./security-catalogue/composition.ts";
import { BUMP_CHECK_MS } from "./pipelines.ts";
import { refreshSource } from "./security-cache.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { inspectStaging, localPolicy, type PolicyPin } from "./security-local.ts";
import { digest, type Statement } from "./security-manifest.ts";
import { resolvePolicy, type PolicyScope } from "./security-policy.ts";
import { releasePoll } from "./security-poll.ts";
import type { ReleaseReader } from "./security-release.ts";

const a = "sample-a", b = "sample-b", repo = "example/shared";
const pin = (n: number) => ({ tag: "v" + n + ".0.0", commit: String(n).repeat(40) });
const failed = { message: "Policy refresh failed" };
const canary = "private-" + randomUUID();
const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const hash = (m: Statement) => digest(canonicalJSON(m));
const selection = (m: Statement): PolicyPin => ({ source: "service", commit: m.commit, digest: hash(m) });

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const path = join(root, "config.json");
  const source = {
    repo: "sample/distribution", repoId: 33, anchor: pin(1), issuer: "issuer", audience: "pilot", projects: [a, b],
    publicKey: publicKey.export({ format: "pem", type: "spki" }),
    app: { appId: 11, installationId: 22, slug: "reader", keyRef: canary },
  };
  writeFileSync(path, JSON.stringify({
    dataDir: root, repos: ["example/ra", "example/rb", repo], policySources: { service: source },
    admin: { domain: "factory.example.org", users: [], workspace: { enabled: true } },
    securityProfiles: { mode: "off", requiredSources: { example: "service" } },
  }));
  const load = () => loadConfig(path);
  const cfg = load();
  const draft: WorkspaceMap = json("../workspace-map.example.json");
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "TEST-1", "host").revision;
  const revision = publish();
  const bindings = () => activeWorkspace(cfg);
  const targets = draft.projects.slice(0, 2).map(({ id, offerings, repositories }) => ({ project: id, offerings, repositories }));
  const catalogue = json("./security-catalogue/open-source.example.json");
  catalogue.usage = "proposal";
  catalogue.measures[0].purpose = canary;
  const baseline = { id: "BASE", revision: 1 };
  const plan: Plan = {
    organisation: { id: "example", profiles: [baseline] },
    profiles: [{ ...baseline, name: "Base", description: "Test", requires: [], measures: [{ id: "TOM-TRANSFER", revision: 1 }] }],
    offerings: draft.offerings.map(({ id }) => ({ id, profiles: [] })),
    projects: targets.map(({ project: id, offerings }) => ({
      id, ownerRef: "project.owner", offerings, profiles: [{ id: "OPEN-SOURCE", revision: 1 }], workItems: [],
    })),
  };
  const content = { format: "factory-policy/v1", catalogues: [catalogue], plan };
  const bytes = Buffer.from(JSON.stringify(content));
  const start = Date.now() - 10_000;
  const clock = { now: start };
  const now = () => clock.now;
  function statement(n: number, previous?: Statement): Statement {
    return {
      format: "factory-policy-release/v1", issuer: source.issuer, audience: source.audience, source: "service",
      repo: source.repo, repoId: source.repoId, issuedAt: start, notices: [], ...pin(n),
      ...(previous && { previous: { tag: previous.tag, commit: previous.commit, digest: hash(previous) } }),
      bundle: {
        sha256: digest(bytes), effectiveAt: start, expiresAt: start + 200_000,
        coverage: { bindingRevision: revision, compatibility: "v1", targets: structuredClone(targets), mandatoryBaseline: baseline },
        approval: { author: "editor", reviewer: canary, approvedAt: start, expiresAt: start + 100_000, projects: [a, b] },
      },
    };
  }
  function header(m: Statement) {
    const signature = sign(null, Buffer.from(canonicalJSON(m)), privateKey).toString("base64url");
    return { tag: m.tag, commit: m.commit, body: JSON.stringify({ manifest: m, signature }) };
  }
  const pulls: string[] = [];
  function reader(...releases: Statement[]): ReleaseReader {
    return {
      async release(tag) {
        const m = tag ? releases.find(r => r.tag === tag) : releases.at(-1);
        if (!m) throw new Error(canary);
        return header(m);
      },
      async payload(commit) { pulls.push(commit); return bytes; },
    };
  }
  const refresh = (r: ReleaseReader) => refreshSource(load(), "service", r, bindings, now);
  const list = (commit?: string) => inspectStaging(load(), "service", now(), commit);
  const request = { revision, project: a, repo, action: "send" };
  const service = (adopted?: (project: string) => PolicyPin | undefined, candidate?: () => PolicyPin) =>
    workspaceSecurity(load, "example-owner", localPolicy(load(), { adopted, candidate, now }));
  const cache = join(root, "policy-cache", digest("service"));
  const first = statement(1);
  return { cfg, load, statement, first, header, reader, pulls, refresh, list, service, start, clock, request,
    cache, publish, draft, content, bytes, revision };
}

test("#165 a verified local dependency is idempotent and never supplies its own adoption", async t => {
  const f = fixture(t);
  const { first, request, revision } = f;
  const read = f.reader(first);
  assert.deepEqual(await f.refresh(read), { staged: 1, pending: 0, tag: first.tag });
  assert.equal((await f.refresh(read)).staged, 0);
  assert.deepEqual(f.pulls, [first.commit]);
  const [row] = f.list(first.commit);
  assert.deepEqual(row.coverage, first.bundle!.coverage);
  assert.equal(row.state, "verified");
  assert.equal(row.digest, hash(first));
  assert.ok(!("coverage" in f.list()[0]));
  if (process.platform !== "win32") {
    assert.equal(statSync(f.cache).mode & 0o777, 0o700);
    for (const name of ["history.json", first.commit + ".json"])
      assert.equal(statSync(join(f.cache, name)).mode & 0o777, 0o600);
  }

  const choose = () => selection(first);
  const active = workspaceSecurity(f.load, "example-owner").resolve(request);
  assert.ok(active.reasons.includes("missing-revision"));
  const preview = f.service(undefined, choose).preview(request);
  assert.ok(!preview.policyReady && preview.reasons.includes("owner-approval-required"));
  assert.ok(preview.checks.length);
  // Stand in for #167's trusted host lookup, without persisting any adoption.
  const resolved = f.service(choose).resolve(request);
  assert.ok(resolved.policyReady && !resolved.ready);
  const scope: PolicyScope = {
    revision, repo, organisation: "example",
    projects: f.draft.projects.slice(0, 2).map(({ id, offerings, repositories }) =>
      ({ id, offerings, repositories, owners: id === a ? ["example-owner"] : [] })),
  };
  const expected = resolvePolicy(scope, "send", { now: f.start, revisions: [a, b].map(project => ({
    project, revision: first.commit, bindingRevision: revision, source: "service", active: true, ownerApproved: true,
    ismsApproved: true, effectiveAt: f.start, expiresAt: row.expiresAt, compatibility: "v1",
    mandatoryBaseline: first.bundle!.coverage.mandatoryBaseline, catalogues: f.content.catalogues, plan: f.content.plan,
  })) }, f.cfg.securityProfiles);
  assert.deepEqual(resolved, expected);
  assert.ok(!JSON.stringify([active, preview, resolved, f.list()]).includes(canary));
  assert.throws(() => workspaceSecurity(f.load, "example-contributor").resolve(request), /not-found/);
  assert.throws(() => f.service().preview({ ...request, source: "service" }), /not-found/);
  assert.ok(!f.service(() => ({ ...choose(), digest: "f".repeat(64) })).resolve(request).policyReady);
});

test("#178 signed model narrowing survives migration, redaction and rollback checks", async t => {
  const { first, service, request, statement, content, reader, refresh, start } = fixture(t);
  await refresh(reader(first));
  const use = (release: Statement) => service(() => selection(release));
  const original = use(first).resolve(request);
  assert.ok(original.policyReady && !original.constraints.allowedModels);

  const second = statement(2, first);
  const { profiles, organisation } = content.plan;
  profiles[0].revision = 2;
  organisation.profiles[0] = { id: profiles[0].id, revision: 2 };
  second.bundle!.coverage.mandatoryBaseline = organisation.profiles[0];
  const allowedModels = ["example-assistant/" + canary];
  profiles[0].measures[0].narrow = { allowedModels };
  const bytes = Buffer.from(JSON.stringify(content));
  second.bundle!.sha256 = digest(bytes);
  // The previous payload is still valid in isolation, but cannot satisfy
  // this release even when the publisher and target scope are identical.
  await assert.rejects(refresh(reader(second)), failed);
  assert.deepEqual(use(first).resolve(request), original);
  await refresh({ ...reader(second), payload: async () => bytes });
  const resolved = use(second).resolve(request);
  assert.deepEqual(resolved.constraints.allowedModels, allowedModels);
  assert.ok(resolved.policyReady && resolved.reasons.includes("missing-model"));
  const { action, ...target } = request;
  const projected = use(second).inspect(target, false).actions.find(r => r.action === action)!;
  assert.match(projected.constraints.allowedModels![0], /^ref-[a-f0-9]+$/);
  assert.ok(!JSON.stringify(projected).includes(canary));
  assert.deepEqual(use(first).resolve(request), original);
  const mandatory = statement(3, second);
  delete mandatory.bundle;
  mandatory.notices.push({ type: "require", project: a, revision: second.commit, action: "send", effectiveAt: start });
  await refresh(reader(mandatory));
  assert.ok(use(first).resolve(request).reasons.includes("update-required"));
  assert.ok(use(second).resolve(request).policyReady);
});

test("#165 updates and withdrawals persist independently of failed downloads, restarts and adoption", async t => {
  const { first, refresh, reader, statement, clock, start, service, list, request } = fixture(t);
  await refresh(reader(first));
  const choose = () => selection(first);
  const resolve = (action = "send") => service(choose).resolve({ ...request, action });
  const second = statement(2, first);
  second.notices.push({ type: "require", revision: second.commit, project: a, repo, action: "send", effectiveAt: start + 30 });
  const unavailable = async () => { throw new Error(canary); };
  await assert.rejects(refresh({ ...reader(second), payload: unavailable }), failed);
  assert.equal(list().length, 1);
  assert.ok(resolve().policyReady);
  clock.now += 30;
  assert.ok(resolve().reasons.includes("update-required"));
  assert.ok(resolve("review-access").policyReady);
  assert.ok(service(choose).resolve({ ...request, repo: "example/ra" }).policyReady);
  assert.ok(service(choose).resolve({ ...request, project: b, repo: "example/rb" }).policyReady);
  await assert.rejects(refresh(reader(first)), failed);
  assert.equal((await refresh(reader(second))).staged, 1);
  assert.ok(resolve().reasons.includes("update-required"));
  const both = service(id => selection(id === a ? second : first)).resolve(request);
  // #167 requires each target of this release to sign separately, even
  // when the publisher retained the previous compatibility identifier.
  assert.ok(!both.policyReady && both.reasons.includes("shared-approval-required"));
  assert.ok(service(() => selection(second)).resolve(request).policyReady);
  assert.deepEqual(both.projects.map(p => p.revision), [second.commit, first.commit]);
  const third = statement(3, second);
  delete third.bundle;
  third.notices.push({ type: "withdraw", revision: first.commit, project: b, effectiveAt: clock.now });
  await refresh(reader(third));
  assert.ok(resolve().reasons.includes("withdrawn"));
  assert.ok(resolve("review-access").reasons.includes("withdrawn"));
  await assert.rejects(refresh(reader(second)), failed);
  const replay = statement(4, third);
  delete replay.bundle;
  replay.notices.push({ ...second.notices[0], revision: first.commit, effectiveAt: clock.now + 1 });
  await assert.rejects(refresh(reader(replay)), failed);
  await assert.rejects(refresh({ release: unavailable, payload: unavailable }), failed);
  assert.ok(resolve().reasons.includes("withdrawn"));
  assert.equal(list().length, 2);
});

test("#165 cold start checks every predecessor and enforces approval expiry offline", async t => {
  const f = fixture(t);
  const { first, reader, statement, refresh } = f;
  const second = statement(2, first);
  delete second.bundle;
  second.notices.push({ type: "withdraw", revision: first.commit, project: a, effectiveAt: f.start });
  const third = statement(3, second);
  await assert.rejects(refresh(reader(first, third)), failed);
  const fork = structuredClone(third);
  fork.previous!.digest = "0".repeat(64);
  await assert.rejects(refresh(reader(first, second, fork)), failed);
  assert.deepEqual(f.pulls, []);
  assert.equal((await refresh(reader(first, second, third))).staged, 2);
  assert.ok(f.service(() => selection(first)).resolve(f.request).reasons.includes("withdrawn"));
  const current = () => f.service(() => selection(third)).resolve(f.request);
  assert.ok(current().policyReady);
  f.clock.now = third.bundle!.approval.expiresAt;
  assert.ok(current().reasons.includes("expired"));
  assert.equal(f.list()[1].state, "expired");
  await assert.rejects(refresh(reader(third)), failed);
  assert.ok(!current().policyReady);
});

test("#165 signatures bind release, approval scope, reviewer, tag and issuer before a payload is requested", async t => {
  const { first, header, reader, refresh, pulls, list, clock } = fixture(t);
  const mutations: ((m: Statement) => void)[] = [
    m => { m.issuer = canary; }, m => { m.audience = "other"; }, m => { m.source = "override"; },
    m => { m.repoId++; }, m => { m.repo = "sample/wrong"; }, m => { m.issuedAt++; },
    m => { m.bundle!.approval.projects.pop(); }, m => { m.bundle!.approval.author = canary.toUpperCase(); },
    m => { m.bundle!.approval.approvedAt++; }, m => { m.bundle!.approval.expiresAt = clock.now; },
    m => { m.bundle!.expiresAt = clock.now; }, m => { m.bundle!.coverage.targets[0].project = "unknown"; },
    m => { Object.assign(m, { format: "future/v9" }); }, m => { Object.assign(m.bundle!, { approval: true }); },
    m => { Object.assign(m, { approved: true }); }, m => { delete m.bundle; },
  ];
  for (const change of mutations) {
    const candidate = structuredClone(first);
    change(candidate);
    await assert.rejects(refresh(reader(candidate)), failed);
  }
  for (const moved of [
    { ...header(first), commit: pin(2).commit }, { ...header(first), tag: pin(2).tag },
    { ...header(first), body: header(first).body.replace(canary, "altered") },
    { ...header(first), body: JSON.stringify({ manifest: first, signature: "a".repeat(86) }) },
  ]) await assert.rejects(refresh({ ...reader(first), release: async () => moved }), failed);
  assert.equal(pulls.length, 0);
  await refresh(reader(first));
  const changed = structuredClone(first);
  changed.bundle!.coverage.compatibility = "other";
  await assert.rejects(refresh(reader(changed)), failed);
  assert.equal(list()[0].digest, hash(first));
});

test("#165 bad payloads cannot replace a healthy revision or mix with another project's coverage", async t => {
  const f = fixture(t);
  const { first, reader, refresh, statement, list, request } = f;
  await refresh(reader(first));
  const active = () => f.service(() => selection(first)).resolve(request);
  const original = active();
  const stale = statement(2, first);
  stale.bundle!.coverage.bindingRevision = randomUUID();
  await assert.rejects(refresh(reader(stale)), failed);
  const incomplete = statement(3, stale);
  incomplete.bundle!.coverage.targets[0].repositories = [repo];
  await assert.rejects(refresh(reader(incomplete)), failed);
  const changed = statement(4, incomplete);
  await assert.rejects(refresh({ ...reader(changed), payload: async () => Buffer.from(canary) }), failed);
  const incompatible = statement(5, changed);
  incompatible.bundle!.coverage.compatibility = "v2";
  incompatible.bundle!.effectiveAt++;
  const result = await refresh(reader(incompatible));
  assert.equal(result.staged, 2); // #4 retries with intact bytes, #5 is scheduled
  assert.equal(result.pending, 2);
  assert.equal(list().at(-1)?.state, "scheduled");
  assert.deepEqual(active(), original);
  const mixed = () => f.service(project => selection(project === a ? incompatible : first)).resolve(request);
  assert.ok(mixed().reasons.includes("not-yet-effective"));
  f.clock.now++;
  assert.ok(mixed().reasons.includes("incompatible-revisions"));
  f.draft.projects[0].primary = "south";
  const revision = f.publish();
  assert.deepEqual(list(), []);
  assert.ok(f.service(() => selection(first)).resolve({ ...request, revision }).reasons.includes("missing-revision"));
});

test("#165 interrupted publication resumes exactly once and a missing journal cannot reset the anchor", async t => {
  const f = fixture(t);
  const { first, request, reader, refresh, list, cache, pulls, bytes } = f;
  const file = join(cache, first.commit + ".json");
  const journal = join(cache, "history.json");
  const current = () => f.service(() => selection(first)).resolve(request);
  await assert.rejects(refresh({ ...reader(first), payload: async () => { throw new Error(canary); } }), failed);
  assert.deepEqual(list(), []);
  // A crash after writing the payload but before marking it as complete.
  writeFileSync(file, bytes, { mode: 0o600 });
  assert.deepEqual(list(), []);
  assert.ok(!current().policyReady);
  assert.equal((await refresh(reader(first))).staged, 1);
  assert.equal((await refresh(reader(first))).staged, 0);
  assert.equal(pulls.length, 0);
  assert.ok(current().policyReady);
  unlinkSync(file);
  assert.ok(!current().policyReady);
  const second = f.statement(2, first);
  await assert.rejects(refresh({ ...reader(second), payload: async () => Buffer.from(canary) }), failed);
  assert.deepEqual(list(), []);
  await refresh(reader(second));
  assert.deepEqual(pulls, [first.commit, second.commit]);
  assert.ok(current().policyReady);
  writeFileSync(file, canary);
  assert.ok(!current().policyReady);
  assert.throws(() => list(first.commit), { message: "Candidate unavailable" });
  assert.equal(list().length, 1);
  unlinkSync(journal);
  await assert.rejects(refresh(reader(first)), failed);
  assert.ok(!current().policyReady);
});

test("#165 host import operations are closed, aggregated and scrubbed, with no direct activation command", async t => {
  const { first, load, reader } = fixture(t);
  let connected = 0;
  const connect = async () => { connected++; return reader(first); };
  const cli = (args: string[], uid = 0) => policyCommand(args, load, uid, connect);
  for (const command of [["refresh"], ["list", "service"], ["inspect", "service", first.commit]])
    await assert.rejects(cli(command, 1001), /maintainer/);
  for (const command of [["refresh", canary], ["list", ".."], ["list", "constructor"], ["inspect", "service", "../"],
    ["inspect", "service", first.commit, canary], ["activate", "service", first.commit]])
    await assert.rejects(cli(command), /^Error: (Invalid policy command|Policy data unavailable)$/);
  assert.equal(connected, 0);
  const report = await cli(["refresh"]);
  assert.deepEqual(report, { staged: 1, pending: 0, failed: 0 });
  const result = await cli(["inspect", "service", first.commit]);
  assert.ok(Array.isArray(result) && result[0].coverage.bindingRevision === first.bundle!.coverage.bindingRevision);
  assert.deepEqual(await cli(["list", "service"]), result.map(({ coverage, ...row }) => row));
  assert.equal(connected, 1);
  const outage = await policyCommand(["refresh"], load, 0, async () => { throw new Error(canary); });
  assert.deepEqual(outage, { staged: 0, pending: 0, failed: 1 });
  const guide = readFileSync(new URL("../docs/security-import.md", import.meta.url), "utf8");
  assert.ok(!JSON.stringify([guide, report, result, outage]).includes(canary));
});

test("#165 poller is opt-in, non-overlapping, hourly and reports only a generic failure", t => {
  const { cfg } = fixture(t);
  const jobs: ((failed: boolean) => void)[] = [];
  const events: unknown[] = [];
  const poll = releasePoll(done => { jobs.push(done); });
  const error = (...values: unknown[]) => events.push(values);
  poll({ ...cfg, policySources: undefined }, error, 0);
  assert.equal(jobs.length, 0);
  poll(cfg, error, 0);
  poll(cfg, error, BUMP_CHECK_MS);
  assert.equal(jobs.length, 1);
  jobs[0](true);
  assert.deepEqual(events, [[]]);
  poll(cfg, error, BUMP_CHECK_MS - 1);
  assert.equal(jobs.length, 1);
  poll(cfg, error, BUMP_CHECK_MS);
  assert.equal(jobs.length, 2);
  jobs[1](false);
  assert.equal(events.length, 1);
});

test("#165 a scoped successor leaves the second project intact and cannot supply its policy", async t => {
  const { first, content, statement, reader, refresh, list, service, request, clock } = fixture(t);
  await refresh(reader(first));
  const adopted = () => selection(first);
  const other = { ...request, repo: "example/rb", project: b };
  const prior = service(adopted).resolve(other);
  const second = statement(2, first);
  second.bundle!.coverage.targets.pop();
  second.bundle!.approval.projects.pop();
  content.plan.projects.pop();
  const bytes = Buffer.from(JSON.stringify(content));
  second.bundle!.sha256 = digest(bytes);
  await refresh({ ...reader(second), payload: async () => bytes });
  assert.deepEqual(list(second.commit)[0].coverage!.targets.map(t => t.project), [a]);
  assert.deepEqual(service(adopted).resolve(other), prior);
  const adoptA = (id: string) => id === a ? selection(second) : adopted();
  assert.ok(service(adoptA).resolve(request).policyReady);
  assert.ok(service(adoptA).resolve({ ...request, repo: "example/ra" }).policyReady);
  assert.ok(service(() => selection(second)).resolve(other).reasons.includes("missing-revision"));
  const notice = statement(3, second);
  delete notice.bundle;
  notice.notices.push({ type: "require", project: a, revision: second.commit, effectiveAt: clock.now });
  await refresh(reader(notice));
  assert.ok(service(adopted).resolve(request).reasons.includes("update-required"));
  assert.deepEqual(service(adopted).resolve(other), prior);
  assert.ok(service(adoptA).resolve(request).policyReady);
  assert.ok(service(adoptA).resolve({ ...request, repo: "example/ra" }).policyReady);
});

test("#166 a scoped preview selects the latest staged pin per project and only the signed wording", async t => {
  const { load, first, statement, reader, refresh, request, content, start } = fixture(t);
  const service = () => workspaceSecurity(load, "example-owner", localPolicy(load(), { now: () => start }));
  const { action, ...target } = request;
  const inspect = (preview: boolean) => service().inspect(target, preview).actions.find(a => a.action === action)!;
  assert.equal(inspect(true).status, "unavailable");
  await refresh(reader(first));
  const before = inspect(true);
  assert.ok(before.checks.length && before.checks.every(c => !c.display));
  const second = statement(2, first);
  const display = [{ measure: { id: "TOM-TRANSFER", revision: 1 }, en: "Check the logs.", de: "Protokolle prüfen." }];
  const bytes = Buffer.from(JSON.stringify({ ...content, display }));
  second.bundle!.sha256 = digest(bytes);
  const corrupt = Buffer.from(JSON.stringify({ ...content, display: [{ ...display[0], en: canary }] }));
  await assert.rejects(refresh({ ...reader(second), payload: async () => corrupt }), failed);
  assert.deepEqual(inspect(true), before);
  await refresh({ ...reader(second), payload: async () => bytes });
  const after = inspect(true);
  assert.ok(after.projects.every(p => p.revision === second.commit && !p.current));
  assert.ok(after.checks.some(c => c.display?.en === display[0].en));
  assert.ok(!JSON.stringify(after).includes(canary));
  assert.ok(!after.ready && !after.policyReady);
  assert.equal(inspect(false).status, "unavailable");
  assert.deepEqual(inspect(false).checks, []);
  const third = statement(3, second);
  third.bundle!.coverage.targets.pop();
  third.bundle!.approval.projects.pop();
  content.plan.projects.pop();
  const subset = Buffer.from(JSON.stringify(content));
  third.bundle!.sha256 = digest(subset);
  await refresh({ ...reader(third), payload: async () => subset });
  const scoped = inspect(true);
  assert.deepEqual(scoped.projects.map(p => p.revision), [third.commit, second.commit]);
  assert.ok(scoped.checks.every(c => !c.display));
});
