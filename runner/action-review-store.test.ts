import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { reviewStore, type Resolution, type ReviewRequest, type Submission } from "./action-review-store.ts";
import { fingerprint } from "./security-action-events.ts";

const id = fingerprint("off-engine:one");
const request: ReviewRequest = {
  id, scope: fingerprint("scope"), item: fingerprint("issue-42"), locator: fingerprint("private-host-key"),
  project: "off-engine", kind: "exact", at: 1000, expiresAt: 2000,
};
const submission: Submission = { actor: "owner", reference: fingerprint("confirmation"), choice: "approve", at: 1100 };
const result: Resolution = { submission: fingerprint(submission), status: "approved", at: 1200 };

function example(t: TestContext) {
  const data = mkdtempSync(join(tmpdir(), "sf-review-"));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const root = join(data, "action-reviews");
  return { data, root, store: reviewStore(data) };
}

test("#181 review records remain immutable across restarts and repeated clicks", t => {
  const { data, store } = example(t);
  assert.deepEqual(store.list(), []);
  assert.equal(store.submit(id, submission), false);
  assert.deepEqual(store.create(request), { request });
  assert.throws(() => store.create({ ...request, scope: fingerprint("other-review") }));
  assert.equal(store.resolve(id, result), false);
  assert.equal(store.submit(id, submission), true);
  assert.equal(store.submit(id, { ...submission, choice: "refuse" }), false);
  assert.equal(store.submit(id, { ...submission, actor: "someone-else" }), false);
  assert.deepEqual(reviewStore(data).read(id), { request, submission });
  assert.equal(store.resolve(id, { ...result, submission: fingerprint("wrong submission") }), false);
  assert.equal(store.resolve(id, { ...result, status: "refused" }), false);
  assert.equal(store.resolve(id, result), true);
  const fresh = reviewStore(data);
  assert.equal(fresh.submit(id, { ...submission, at: 1300 }), true);
  assert.equal(fresh.resolve(id, { ...result, at: 1500 }), true);
  assert.equal(fresh.resolve(id, { ...result, status: "stale" }), false);
  assert.deepEqual(fresh.create({ ...request, at: 1500 }), { request, submission, result });
  assert.deepEqual(fresh.list(), [{ request, submission, result }]);
});

test("#181 review slots enforce deadlines, request-only submissions and restricted storage fields", t => {
  const { store, root } = example(t);
  assert.throws(() => store.read("../elsewhere"));
  assert.throws(() => store.create({ ...request, id: "../issue" }));
  assert.throws(() => store.create({ ...request, payload: "private" } as ReviewRequest));
  assert.throws(() => store.create({ ...request, expiresAt: request.at }));
  store.create(request);
  assert.throws(() => store.submit(id, { ...submission, approved: true } as Submission));
  assert.equal(store.submit(id, { ...submission, at: 999 }), false);
  assert.equal(store.submit(id, { ...submission, at: 2000 }), false);
  assert.equal(store.submit(id, submission), true);
  assert.equal(store.resolve(id, { ...result, at: 1099 }), false);
  assert.equal(store.resolve(id, { ...result, at: 2000 }), false);
  assert.equal(store.resolve(id, { ...result, status: "stale", at: 2000 }), true);
  const raw = readFileSync(join(root, id + ".request", "entry.json"), "utf8");
  assert.doesNotMatch(raw, /private-host-key|issue-42|payload/);
});

test("#181 competing review processes converge on one submission and one resolution", async t => {
  const { data, store } = example(t);
  const script = `
    import { reviewStore } from "${new URL("./action-review-store.ts", import.meta.url).href}";
    const [dir, method, seed, value] = process.argv.slice(1);
    const store = reviewStore(dir), request = JSON.parse(seed);
    store.create(request);
    console.log(store[method](method === "claim" ? request.scope : request.id, JSON.parse(value)));
  `;
  const run = async (method: "submit" | "resolve" | "claim", value: Submission | Resolution | string) => {
    const { stdout } = await promisify(execFile)(process.execPath,
      ["--input-type=module", "-e", script, data, method, JSON.stringify(request), JSON.stringify(value)]);
    return JSON.parse(stdout);
  };
  const choices: Submission[] = [submission, { ...submission, actor: "second", choice: "refuse" }];
  const responses = await Promise.all(choices.map(value => run("submit", value)));
  assert.equal(responses.filter(Boolean).length, 1);
  const winner = choices[responses.indexOf(true)];
  assert.deepEqual(store.read(id), { request, submission: winner });
  const decision: Resolution = { ...result, submission: fingerprint(winner),
    status: winner.choice === "approve" ? "approved" : "refused" };
  const results: Resolution[] = [decision, { ...decision, status: "stale" }];
  const confirmations = await Promise.all(results.map(value => run("resolve", value)));
  assert.equal(confirmations.filter(Boolean).length, 1);
  assert.deepEqual(store.list(), [{ request, submission: winner, result: results[confirmations.indexOf(true)] }]);
  const calls = [fingerprint("one"), fingerprint("duplicate")];
  const claims = await Promise.all(calls.map(value => run("claim", value)));
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(store.claimed(request.scope), calls[claims.indexOf(true)]);
});

test("#181 exact claims survive restarts and an uncertain result cannot be claimed again", t => {
  const { data, root, store } = example(t);
  const scope = request.scope, call = fingerprint("request");
  assert.equal(store.claimed(scope), undefined);
  assert.throws(() => store.claim(scope, "raw request"));
  assert.throws(() => store.claim("../other", call));
  assert.equal(store.claim(scope, call), true);
  assert.equal(store.claim(scope, call), false);
  const fresh = reviewStore(data);
  assert.equal(fresh.claim(scope, fingerprint("duplicate")), false);
  assert.equal(fresh.claimed(scope), call);
  assert.deepEqual(fresh.list(), []);
  writeFileSync(join(root, scope + ".claim", "entry.json"), "{");
  assert.throws(() => fresh.claimed(scope));
  assert.throws(() => fresh.claim(scope, call));
  assert.throws(() => fresh.list());
});

test("#181 interrupted writes do not become approvals, mixed or incomplete review records fail closed", t => {
  const { root, store } = example(t);
  store.create(request);
  mkdirSync(join(root, ".tmp-unpublished"));
  assert.deepEqual(store.list(), [{ request }]);
  const other = fingerprint("off-portal:one");
  store.create({ ...request, id: other, project: "off-portal" });
  store.submit(id, submission);
  store.submit(other, submission);
  store.resolve(id, result);
  const path = (key: string) => join(root, key + ".submission", "entry.json");
  copyFileSync(path(id), path(other));
  assert.throws(() => store.resolve(other, result));
  assert.throws(() => store.list());
  writeFileSync(path(id), "{");
  assert.throws(() => store.read(id));
  assert.throws(() => store.submit(id, submission));
  rmSync(join(root, id + ".submission"), { recursive: true });
  assert.throws(() => store.read(id));
});

test("#181 review files require a private host directory and reject linked slots", t => {
  const { data, root, store } = example(t);
  store.create(request);
  if (process.platform !== "win32") {
    chmodSync(root, 0o755);
    assert.throws(() => store.list());
    chmodSync(root, 0o700);
    chmodSync(join(root, id + ".request", "entry.json"), 0o644);
    assert.throws(() => store.read(id));
    chmodSync(join(root, id + ".request", "entry.json"), 0o600);
  }
  symlinkSync(data, join(root, id + ".submission"), "junction");
  assert.throws(() => store.submit(id, submission));
  assert.throws(() => store.list());
});
