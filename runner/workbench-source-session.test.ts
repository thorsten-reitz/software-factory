import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { inspectHistory } from "./action-history.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { workbenchSources } from "./workbench-sources.ts";
import { coverage, sourceFixture } from "./workbench-sources-fixture.ts";

function fixture(t: TestContext) {
  const example = sourceFixture(t, false);
  const { host, reviewed, f } = example;
  const loads: string[] = [];
  const read = host.load;
  host.load = pin => { loads.push(pin.id); return read(pin); };
  const history = () => inspectHistory(f.cfg, fingerprint(reviewed.item), f.now()).rows;
  const restart = () => workbenchSources(host, { session: true });
  return { ...example, loads, history, restart };
}

test("#230 only the claimed fetch reads the resource, including across a registry restart", t => {
  const { restart, input, loads, history, live } = fixture(t);
  const initial = restart();
  const pin = initial.inventory("coverage", "network")!;
  assert.equal(pin.root.fingerprint, digest(pin.payload));
  assert.equal(pin.origin.fingerprint, live.get("coverage")!.digest);
  assert.equal(initial.search("network"), undefined);
  assert.equal(initial.retrieve("coverage"), undefined);
  assert.equal(initial.fetch("unknown"), undefined);
  assert.equal(initial.fetch("coverage", "\n"), undefined);
  assert.deepEqual(loads, []);
  const snapshot = initial.fetch("coverage", "network")!;
  assert.deepEqual(loads, ["coverage"]);
  function reconstruct(sources: ReturnType<typeof restart>) {
    const [hit] = sources.restore(snapshot)!;
    assert.equal(hit.text, coverage);
    const key = sources.propose(input, [hit.key], undefined, [pin.origin])!;
    const prompt = sources.modelInput(key)!;
    assert.ok(prompt.sources.some(ref => ref.recordDigest === pin.origin.recordDigest));
    assert.ok(!prompt.payload.includes("graph traversal"));
    const envelope = sources.envelope("wire", [prompt.root])!;
    const id = sources.reply(key, "Limits", [hit.key], envelope)!;
    const answer = sources.answer(id)!;
    assert.deepEqual(sources.lineage().lookup(answer.root)!.inputs, [envelope]);
    return { key, id, answer, hit };
  }
  const previous = reconstruct(initial);
  const fresh = restart();
  assert.equal(fresh.restore({ ...snapshot, text: "different" }), undefined);
  assert.equal(fresh.restore({ ...snapshot, id: "ends" }), undefined);
  assert.deepEqual(reconstruct(fresh), previous);
  assert.deepEqual(history(), []);
  const token = previous.answer.citations[0];
  const citation = fresh.open(previous.id, token)!;
  assert.equal(citation.revision, "b".repeat(40));
  assert.equal(citation.text, coverage);
  assert.equal(history().length, 1);
  live.delete("coverage");
  assert.equal(fresh.open(previous.id, token), undefined);
  assert.equal(fresh.answer(previous.id), undefined);
  assert.equal(fresh.modelInput(previous.key), undefined);
  assert.deepEqual(loads, ["coverage"]);
});

test("#230 a search with no matches keeps the exact nonmatching origin in subsequent prompts", t => {
  const { restart, input, loads, live } = fixture(t);
  const sources = restart();
  const ref = sources.inventory("ends")!.origin;
  assert.equal(sources.propose(input, [], undefined, [ref]), undefined);
  const snapshot = sources.fetch("ends", "missing")!;
  assert.deepEqual(sources.restore(snapshot), []);
  const key = sources.propose(input, [], undefined, [ref])!;
  const prompt = sources.modelInput(key)!;
  assert.ok(prompt.sources.some(r => r.recordDigest === ref.recordDigest));
  assert.equal(JSON.parse(prompt.payload.toString()).coverage, "partial");
  live.get("ends")!.revision = "c".repeat(40);
  assert.equal(sources.modelInput(key), undefined);
  assert.equal(sources.restore(snapshot), undefined);
  assert.deepEqual(loads, ["ends"]);
});

test("#230 access lost during a read and truncated searches cannot become confirmed passages", t => {
  const { restart, host, live, reviewed, loads, bodies } = fixture(t);
  const text = "junction\n".repeat(9);
  bodies.set("ends", text);
  reviewed.resources[0].digest = digest(text);
  live.set("ends", structuredClone(reviewed.resources[0]));
  const sources = restart();
  assert.equal(sources.fetch("ends", "junction"), undefined);
  assert.equal(sources.restore({ id: "ends", text, query: "junction" }), undefined);
  const load = host.load;
  host.load = pin => { const doc = load(pin); live.delete(pin.id); return doc; };
  assert.equal(sources.fetch("road-issue"), undefined);
  assert.deepEqual(loads, ["ends", "road-issue"]);
});
