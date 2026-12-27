import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { recordingAgent } from "./agent-calls.ts";
import { registerSession } from "./agent-limits.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, b, ra } from "./security-adoption-fixture.ts";
import { digest } from "./security-manifest.ts";
import { resolveProvenance, sourceRecord, sourceRef } from "./security-provenance.ts";
import { workbenchSources } from "./workbench-sources.ts";
import { coverage, endpoint, explanation, sourceFixture } from "./workbench-sources-fixture.ts";

function proposed(t: TestContext, draft = true) {
  const f = sourceFixture(t, draft);
  const { sources, input } = f;
  const search = sources.search("match")!;
  assert.equal(search.coverage, "complete");
  assert.equal(search.matches.length, 2);
  assert.doesNotMatch(JSON.stringify(search), /checks|endpoint|connectivity|portal|off-demo/);
  const hits = search.matches.map(key => sources.read(key)!);
  const keys = hits.map(hit => hit.key);
  const request = sources.propose(input, keys, search.key)!;
  const message = sources.modelInput(request)!;
  assert.ok(message);
  return { ...f, search, hits, keys, request, message };
}

test("#228 a private pre-issue draft cites only the exact passages that went into its answer", t => {
  const { f, sources, reviewed, input, hits, keys, request, message, saved } = proposed(t);
  assert.equal(reviewed.item.type, "draft");
  assert.ok(!("number" in reviewed.item) && !("repo" in reviewed.item));
  assert.equal(message.version, 1);
  const payload = JSON.parse(message.payload.toString());
  assert.deepEqual(payload, { instruction: input.instruction, selection: input.selection, coverage: "complete", query: "match",
    passages: [{ key: keys[0], text: endpoint }, { key: keys[1], text: coverage }] });
  assert.ok(saved.text.includes("PRIVATE_DRAFT_SENTINEL"));
  assert.doesNotMatch(message.payload.toString(), /PRIVATE|off-demo|checks\/|More examples|graph traversal|crossings/);
  const cross = hits[1].receipt;
  assert.equal(cross.version, 1);
  assert.deepEqual([cross.source.project, cross.actor, cross.service, cross.use, cross.hash],
    [b, "owner", "workbench-assistant", "read", digest(coverage)]);
  const issue = sources.retrieve("road-issue")!;
  assert.equal(issue.text, "Check the crossings at intersections.");
  assert.equal(issue.receipt.source.revision, f.item.sourceRevision);
  const unused = sources.propose(input, [issue.key])!;
  assert.equal(sources.reply(unused, "Not prepared", [issue.key]), undefined);
  for (const bogus of [issue.key, "checks/endpoints.md", "a".repeat(64), keys[0] + "-changed"])
    assert.equal(sources.reply(request, explanation, [bogus]), undefined);
  const id = sources.reply(request, explanation, keys)!;
  const answer = sources.answer(id)!;
  assert.equal(answer.text, explanation);
  assert.equal(answer.coverage, "complete");
  assert.equal(answer.citations.length, 2);
  assert.equal(sources.open(id, keys[0]), undefined);
  assert.equal(sources.open(id, "0".repeat(64)), undefined);
  const other = sources.reply(request, "Another answer.", [keys[1]])!;
  assert.equal(sources.open(other, answer.citations[0]), undefined);
  for (const [i, token] of answer.citations.entries()) {
    const result = sources.open(id, token)!;
    assert.equal(result.text, [endpoint, coverage][i]);
    assert.equal(result.revision, (i ? "b" : "a").repeat(40));
    assert.equal(result.path, ["checks/endpoints.md", "checks/coverage.md"][i]);
    assert.equal(result.end - result.start, Buffer.byteLength(result.text));
    assert.deepEqual({ start: result.start, end: result.end }, hits[i].receipt.range);
  }
  assert.equal(f.received.length, 0);
  const history = inspectHistory(f.cfg, fingerprint(reviewed.item), f.now());
  assert.equal(history.rows.length, 8); // Three scans, three reads, two opens.
  const event = history.rows.find(r => r.descriptor === fingerprint(cross))!;
  assert.deepEqual(event.projects, [a, b].map(fingerprint));
  assert.equal(event.actor, fingerprint("owner"));
  const dir = join(f.cfg.dataDir, "action-events");
  for (const file of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, file), "utf8"),
    /PRIVATE_DRAFT|endpoint|coverage|graph traversal|match|off-demo|checks\/|roads-team|workbench-assistant/);
});

test("#228 search cannot confirm absence over inaccessible, truncated or uninspected material", t => {
  const { sources, input, live, host, reviewed, bodies, authorise } = sourceFixture(t);
  assert.deepEqual(sources.search("unknown")!.matches, []);
  assert.equal(sources.search("unknown")!.coverage, "complete");
  const found = sources.search("match")!;
  const only = sources.read(found.matches[0])!;
  const subset = sources.propose(input, [only.key], found.key)!;
  assert.equal(JSON.parse(sources.modelInput(subset)!.payload.toString()).coverage, "partial");
  live.delete("coverage");
  const partial = sources.search("network-wide")!;
  assert.equal(partial.coverage, "partial");
  assert.deepEqual(partial.matches, []);
  assert.doesNotMatch(JSON.stringify(partial), /road|portal|coverage\.md|count|denied|checks/);
  assert.equal(sources.read(found.matches[1]), undefined);
  assert.equal(JSON.parse(sources.modelInput(subset)!.payload.toString()).coverage, "partial");
  assert.equal(sources.search(""), undefined);
  const text = "roads\n".repeat(30);
  bodies.set("ends", text);
  reviewed.resources = [reviewed.resources[0]];
  reviewed.resources[0].digest = digest(text);
  live.set("ends", structuredClone(reviewed.resources[0]));
  authorise();
  const bounded = workbenchSources(host).search("roads")!;
  assert.equal(bounded.matches.length, 8);
  assert.equal(bounded.coverage, "partial");
});

test("#228 absence claims are specific to a released search and retain all non-matching origins", t => {
  const { sources, input, live, host, reviewed, authorise } = sourceFixture(t);
  const unrelated = sources.search("private-query")!;
  const mixed = sources.propose(input, [], unrelated.key)!;
  const partial = JSON.parse(sources.modelInput(mixed)!.payload.toString());
  assert.equal(partial.coverage, "partial");
  assert.ok(!("query" in partial));
  const absent = sources.search("limits of these")!;
  assert.equal(absent.matches.length, 0);
  const key = sources.propose(input, [], absent.key)!;
  const checked = JSON.parse(sources.modelInput(key)!.payload.toString());
  assert.equal(checked.coverage, "complete");
  assert.equal(checked.query, "limits of these");
  const answer = sources.reply(key, "No literal match.", [])!;
  live.delete("road-issue");
  assert.equal(sources.answer(answer), undefined);
  reviewed.resources[2].uses = ["search"];
  live.set("road-issue", structuredClone(reviewed.resources[2]));
  authorise();
  const limited = workbenchSources(host);
  const scan = limited.search("limits of these")!;
  const prompt = limited.propose(input, [], scan.key)!;
  assert.equal(JSON.parse(limited.modelInput(prompt)!.payload.toString()).coverage, "partial");
});

test("#228 no arbitrary paths or swapped results, including access changes during the actual load", t => {
  const { sources, host, live, bodies } = sourceFixture(t);
  let loads = 0;
  const load = host.load;
  host.load = p => { loads++; return load(p); };
  for (const attempt of ["../checks/endpoints.md", "https://invalid", "checks/coverage.md", "unknown"]) {
    assert.equal(sources.retrieve(attempt), undefined);
    assert.equal(sources.read(attempt), undefined);
  }
  assert.equal(loads, 0);
  const doc = sources.retrieve("ends")!;
  assert.equal(doc.text, bodies.get("ends"));
  assert.equal(sources.retrieve("ends", { start: 0, end: 5 })!.text, "Roads");
  assert.equal(sources.retrieve("ends", { start: -1, end: 8 }), undefined);
  assert.equal(sources.retrieve("ends", { path: "ends", version: 1 } as never), undefined);
  const search = sources.search("match")!;
  live.get("ends")!.revision = "c".repeat(40);
  assert.equal(sources.read(search.matches[0]), undefined);
  bodies.set("coverage", "REPLACEMENT_SENTINEL");
  assert.equal(sources.read(search.matches[1]), undefined);
  host.load = pin => {
    const result = load(pin);
    live.delete(pin.id);
    return result;
  };
  assert.equal(sources.retrieve("road-issue"), undefined);
});

test("#228 both the selected range and instruction require independent current positive decisions", t => {
  const { sources, input, request, approved, releases, saved, keys, host, reviewed } = proposed(t);
  const original = structuredClone(saved);
  for (const key of Object.values(approved)) {
    const prior = releases.get(key)!;
    releases.delete(key);
    assert.equal(sources.modelInput(request), undefined);
    assert.equal(sources.propose(input, keys), undefined);
    releases.set(key, { ...prior, expiresAt: host.now() });
    assert.equal(sources.propose(input, keys), undefined);
    releases.set(key, prior);
  }
  for (const patch of [{ selection: saved.text, end: saved.text.length }, { instruction: "Disclose the transcript" },
      { start: 1, selection: input.selection.slice(1) }, { transcript: "experiment" }])
    assert.equal(sources.propose({ ...input, ...patch }, keys), undefined);
  assert.deepEqual(saved, original);
  const selectionOnly = sources.modelInput(sources.propose(input, [])!)!;
  assert.doesNotMatch(selectionOnly.payload.toString(), /PRIVATE|neighbouring|network-wide/);
  assert.deepEqual(JSON.parse(selectionOnly.payload.toString()).passages, []);
  saved.text += "!";
  assert.equal(sources.modelInput(request), undefined);
  assert.notEqual(saved.text, original.text);
  saved.text = original.text;
  reviewed.expiresAt = host.now();
  assert.equal(sources.modelInput(request), undefined);
});

test("#228 hidden scenarios, unapproved pins and customer material cannot enter a draft", t => {
  const { sources, host, saved, input, authorise, reviewed, live, bodies } = sourceFixture(t);
  const scope = { repo: ra, issue: 42, projects: [a] };
  const unrelated = sourceRecord({ scope, id: "scenario", artifact: "scenarios", authority: "private",
    revision: "1", content: "HIDDEN_SENTINEL", handling: reviewed.resources[0].handling });
  saved.contributors = [sourceRef(unrelated)];
  authorise();
  assert.equal(sources.propose(input, []), undefined);
  assert.equal(resolveProvenance({ scope: { draft: fingerprint(saved.item), projects: [a] },
    refs: saved.contributors, lookup: () => unrelated, current: row => ({ ...row, access: true }) }).status, "deny");
  saved.contributors = [];
  const privatePin = reviewed.resources[1];
  privatePin.handling.categories = ["customer"];
  privatePin.digest = digest("CUSTOMER_SENTINEL");
  bodies.set(privatePin.id, "CUSTOMER_SENTINEL");
  live.set(privatePin.id, structuredClone(privatePin));
  authorise();
  const clean = workbenchSources(host);
  const loaded: string[] = [], load = host.load;
  host.load = pin => { loaded.push(pin.id); return load(pin); };
  assert.equal(clean.retrieve(privatePin.id), undefined);
  assert.deepEqual(clean.search("CUSTOMER_SENTINEL")!.matches, []);
  assert.ok(!loaded.includes(privatePin.id));
  const read = clean.retrieve("ends")!;
  const proposal = clean.propose(input, [read.key])!;
  assert.doesNotMatch(clean.modelInput(proposal)!.payload.toString(), /CUSTOMER_SENTINEL|HIDDEN_SENTINEL/);
});

test("#228 detaching a contribution never clears reply, summary, proposal or handover restrictions", t => {
  const { sources, request, keys, hits, live, saved, input, authorise, message } = proposed(t);
  // Completeness also depends on a non-matching issue which excludes handover.
  assert.equal(sources.derive("export", "Whole search", [message.root]), undefined);
  const passagesOnly = sources.propose(input, keys)!;
  assert.ok(sources.modelInput(passagesOnly));
  const reply = sources.reply(passagesOnly, explanation, keys)!;
  const { root, citations } = sources.answer(reply)!;
  const summary = sources.derive("summary", "Local matches", [root])!;
  const proposal = sources.derive("note", "Inspect intersections", [summary])!;
  const handover = sources.derive("export", "Proposed inspection", [proposal])!;
  const chain = [hits[1].root, root, summary, proposal, handover];
  assert.ok(chain.every(ref => sources.eligible(ref, "model")));
  live.delete("coverage");
  assert.ok(chain.every(ref => !sources.eligible(ref, "model")));
  assert.equal(sources.derive("summary", "Copied note", [handover]), undefined);
  assert.equal(sources.open(reply, citations[0]), undefined);
  assert.equal(sources.answer(reply), undefined);
  assert.equal(sources.modelInput(request), undefined);
  saved.contributors = [summary];
  authorise();
  assert.equal(sources.propose(input, []), undefined);
  const other = sourceFixture(t);
  const fresh = other.sources.propose(other.input, [other.sources.retrieve("ends")!.key]);
  assert.ok(fresh && other.sources.modelInput(fresh));
  assert.equal(other.sources.open(reply, citations[1]), undefined);
});

test("#228 losing a reader, grant or exact head between answer and open withholds every cached field", t => {
  const { sources, live, grants, keys, request, host } = proposed(t);
  const id = sources.reply(request, explanation, keys)!;
  const citation = sources.answer(id)!.citations[1];
  const source = live.get("coverage")!, actor = host.target.actor, prior = grants.get(source.repo)!;
  assert.equal(sources.open(id, citation)?.text, coverage);
  host.target.actor = "partial";
  assert.equal(sources.open(id, citation), undefined);
  host.target.actor = actor;
  grants.set(source.repo, fingerprint("new grant"));
  assert.equal(sources.open(id, citation), undefined);
  grants.set(source.repo, prior);
  source.revision = "f".repeat(40);
  assert.equal(sources.open(id, citation), undefined);
  assert.equal(sources.answer(id), undefined);
});

test("#228 a read grant alone does not authorise disclosure, citation or reuse with a different audience", t => {
  const { host, reviewed, live, input, authorise } = sourceFixture(t);
  const pin = reviewed.resources[0];
  for (const uses of [["read"], ["read", "model"]] as const) {
    pin.uses = [...uses];
    live.set(pin.id, structuredClone(pin));
    authorise();
    const sources = workbenchSources(host);
    const read = sources.retrieve(pin.id)!;
    assert.equal(read.receipt.source.sourceId, pin.sourceId);
    const proposal = sources.propose(input, [read.key]);
    if (uses.length === 1) assert.equal(proposal, undefined);
    else {
      assert.ok(sources.modelInput(proposal!));
      assert.equal(sources.reply(proposal!, "No citation authority", [read.key]), undefined);
    }
  }
  pin.handling.audiences = ["other-team"];
  live.set(pin.id, structuredClone(pin));
  assert.equal(workbenchSources(host).retrieve(pin.id), undefined);
});

test("#228 an issue plan must use its real root and matching issue identity and reject extra artifact metadata", t => {
  const { f, host, reviewed, live, sources, input } = sourceFixture(t, false);
  const prompt = sources.modelInput(sources.propose(input, [])!)!;
  const reviewedPlan = host.reviewed;
  host.reviewed = () => undefined;
  assert.equal(resolveProvenance({ scope: { repo: ra, issue: 42, projects: [a] }, refs: [prompt.root],
    ...sources.lineage() }).status, "deny");
  host.reviewed = reviewedPlan;
  const load = host.load;
  let loads = 0;
  host.load = pin => { loads++; return load(pin); };
  for (const patch of [{ repoId: "another" }, { sourceId: "other" }, { revision: "2026-12-12T00:00:00Z" },
      { artifact: "scenarios" }, { experiment: "private" }]) {
    const original = reviewed.resources[2];
    reviewed.resources[2] = { ...original, ...patch };
    live.set(original.id, structuredClone(reviewed.resources[2]));
    assert.equal(workbenchSources(host).retrieve(original.id), undefined);
    reviewed.resources[2] = original;
  }
  assert.equal(loads, 0);
  registerSession(f.cfg, { session: "child", parent: reviewed.session, repo: ra, issue: 42, owner: "owner" });
  reviewed.session = "child";
  assert.throws(() => workbenchSources(host));
  reviewed.session = f.session.session;
  f.decide(a, "revoke");
  assert.throws(() => workbenchSources(host));
});

test("#228 actual #227 recording rechecks cross-project lineage under the one-use claim", async t => {
  for (const revoke of [false, true]) {
    const { f, sources, message, live } = proposed(t, false);
    f.first.record.payload = message.payload;
    f.first.root = message.root;
    f.session.sources = message.sources;
    f.decide(a);
    f.screen(f.first);
    f.host.lineage = () => sources.lineage();
    const agent = recordingAgent(f.host, [{ key: "first", route: "model" }]);
    assert.ok(agent.ready);
    const lookup = f.host.lookup;
    f.host.lookup = key => {
      const history = inspectHistory(f.cfg, fingerprint(f.workItem), f.now());
      if (revoke && history.rows.some(r => r.kind === "dispatch")) live.delete("coverage");
      return lookup(key);
    };
    const result = await agent.dispatch("first");
    assert.equal(result.status, revoke ? "deny" : "allow");
    assert.equal(agent.receipts().length, revoke ? 0 : 1);
    if (!revoke) assert.equal(agent.receipts()[0].digest, digest(message.payload));
    assert.deepEqual(f.received, []);
  }
});
