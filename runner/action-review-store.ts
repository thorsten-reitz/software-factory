// One trusted host. Each project decision has three immutable slots. A
// submission expresses intent. Only a runner resolution can supply evidence.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "./archive-files.ts";
import { GITHUB_LOGIN } from "./issues.ts";
import { fingerprint, syncDirectory } from "./security-action-events.ts";
import { canonicalJSON } from "./security-catalogue.ts";

export type ReviewRequest = {
  id: string; scope: string; item: string; locator: string; project: string;
  kind: "exact" | "session" | "redaction"; at: number; expiresAt: number;
};
export type Submission = { actor: string; reference: string; choice: "approve" | "refuse"; at: number };
export type Resolution = { submission: string; status: "approved" | "refused" | "stale"; at: number };
export type ReviewRow = { request: ReviewRequest; submission?: Submission; result?: Resolution };
type Slots = ReviewRow & { claim: string };
type Slot = keyof Slots;
type Entry = ReviewRequest | Submission | Resolution;

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Action review unavailable");
}
const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const time = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000;
const fields = (value: Entry, keys: string[]) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
function validRequest(r: ReviewRequest) {
  return fields(r, ["id", "scope", "item", "locator", "project", "kind", "at", "expiresAt"]) &&
    [r.id, r.scope, r.item, r.locator].every(hash) && typeof r.project === "string" &&
    /^[a-z0-9][a-z0-9._-]*$/.test(r.project) && ["exact", "session", "redaction"].includes(r.kind) &&
    time(r.at) && time(r.expiresAt) && r.at < r.expiresAt;
}
function validSubmission(s: Submission) {
  return fields(s, ["actor", "reference", "choice", "at"]) && typeof s.actor === "string" &&
    GITHUB_LOGIN.test(s.actor) && hash(s.reference) && ["approve", "refuse"].includes(s.choice) && time(s.at);
}
function validResult(r: Resolution) {
  return fields(r, ["submission", "status", "at"]) && hash(r.submission) &&
    ["approved", "refused", "stale"].includes(r.status) && time(r.at);
}
function matches(r: ReviewRequest, s: Submission, result: Resolution) {
  return result.submission === fingerprint(s) && result.at >= s.at &&
    (result.status === "stale" || (result.at < r.expiresAt &&
      result.status === (s.choice === "approve" ? "approved" : "refused")));
}
const same = (a: Entry, b: Entry) => fingerprint(a) === fingerprint({ ...b, at: a.at });

function directory(path: string) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return false;
  check(st.isDirectory() && (process.platform === "win32" || (!(st.mode & 0o077) && st.uid === process.getuid!())));
  return true;
}

// Keep paths, contents, credentials and review UI text out of these files.
// Bind the previous entry as well as the slot to detect torn or mixed restores.
function encode(id: string, slot: Slot, value: Entry | string, previous?: Entry) {
  const body = { format: "factory-action-review/v1", id, slot, value, previous: previous && fingerprint(previous) };
  return canonicalJSON({ ...body, hash: fingerprint(body) });
}
const maxBytes = 8192;

export function reviewStore(dataDir: string) {
  const root = join(dataDir, "action-reviews");
  const path = (id: string, slot: Slot) => join(root, id + "." + slot);

  function entry<K extends Slot>(id: string, slot: K, previous?: Entry): NonNullable<Slots[K]> {
    const dir = path(id, slot);
    check(directory(dir) && readdirSync(dir).length === 1);
    const file = join(dir, "entry.json");
    if (process.platform !== "win32") check(lstatSync(file).uid === process.getuid!());
    const json = regular(file, maxBytes, true).data.toString("utf8");
    const { value } = JSON.parse(json);
    check(json === encode(id, slot, value, previous));
    return value;
  }

  function read(id: string): ReviewRow | undefined {
    check(hash(id));
    if (!directory(root)) return;
    // Snapshot newest first. An older stage cannot disappear while we read.
    const resolved = directory(path(id, "result")), submitted = directory(path(id, "submission"));
    if (!directory(path(id, "request"))) {
      check(!submitted && !resolved);
      return;
    }
    const request = entry(id, "request");
    check(validRequest(request) && request.id === id);
    if (!submitted) {
      check(!resolved);
      return { request };
    }
    const submission = entry(id, "submission", request);
    check(validSubmission(submission) && submission.at >= request.at && submission.at < request.expiresAt);
    if (!resolved) return { request, submission };
    const result = entry(id, "result", submission);
    check(validResult(result) && matches(request, submission, result));
    return { request, submission, result };
  }

  // A rename cannot replace a nonempty directory. Competing processes
  // publish a complete entry or reread the winner, even after a lost reply.
  function publish(id: string, slot: Slot, value: Entry | string, previous?: Entry) {
    const json = encode(id, slot, value, previous);
    check(Buffer.byteLength(json) <= maxBytes);
    const temp = join(root, ".tmp-" + randomUUID());
    mkdirSync(temp, { mode: 0o700 });
    try {
      writeFileSync(join(temp, "entry.json"), json, { mode: 0o600, flag: "wx", flush: true });
      syncDirectory(temp);
      try { renameSync(temp, path(id, slot)); }
      catch (error) {
        if (!directory(path(id, slot))) throw error;
        return false;
      }
      syncDirectory(root);
      return true;
    } finally { rmSync(temp, { recursive: true, force: true }); }
  }

  function initialise() {
    mkdirSync(root, { mode: 0o700, recursive: true });
    check(directory(root));
    syncDirectory(dataDir);
  }

  function create(request: ReviewRequest) {
    check(validRequest(request));
    initialise();
    if (!read(request.id)) publish(request.id, "request", request);
    const row = read(request.id)!;
    check(same(row.request, request));
    return row;
  }

  // An exact decision may be shared by duplicate proposals with different
  // logical request IDs. Only one of them may proceed to the attempt journal.
  function claimed(scope: string) {
    check(hash(scope));
    if (!directory(root) || !directory(path(scope, "claim"))) return;
    const request = entry(scope, "claim");
    check(hash(request));
    return request;
  }

  function claim(scope: string, request: string) {
    check(hash(scope) && hash(request));
    initialise();
    if (claimed(scope)) return false;
    return publish(scope, "claim", request);
  }

  function list() {
    if (!directory(root)) return [];
    const ids = new Set<string>();
    for (const name of readdirSync(root)) {
      if (name.startsWith(".tmp-")) continue; // No decision until publication.
      const match = /^([a-f0-9]{64})\.(request|submission|result|claim)$/.exec(name);
      check(match);
      if (match[2] === "claim") check(claimed(match[1]));
      else ids.add(match[1]);
    }
    return [...ids].sort().map(id => read(id)!);
  }

  function submit(id: string, submission: Submission) {
    check(validSubmission(submission));
    const row = read(id);
    if (!row) return false;
    if (row.submission) return same(row.submission, submission);
    if (submission.at < row.request.at || submission.at >= row.request.expiresAt) return false;
    publish(id, "submission", submission, row.request);
    return same(read(id)!.submission!, submission);
  }

  function resolve(id: string, result: Resolution) {
    check(validResult(result));
    const row = read(id);
    if (!row?.submission) return false;
    if (row.result) return same(row.result, result);
    if (!matches(row.request, row.submission, result)) return false;
    publish(id, "result", result, row.submission);
    return same(read(id)!.result!, result);
  }

  return { create, read, list, submit, resolve, claim, claimed };
}
