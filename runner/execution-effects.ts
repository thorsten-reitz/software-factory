// A stable logical effect can span attempts, workers and restarts. This host
// ledger never receives payloads or credentials. Each handover step gets an
// independent effect key. The host still checks authority under every claim.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { regular } from "./archive-files.ts";
import type { Result } from "./security-action-events.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";

export type EffectClaim = { effect: string; attempt: string; request: string; binding: string; at: number };
export type EffectState = "in-flight" | "unknown" | "stopped" | "absent" | "observed" | "changed";
export type EffectEntry = { claim: EffectClaim; state: EffectState; at: number; evidence?: string };
export type EffectProof = {
  effect: string; attempt: string; binding: string; result: "observed" | "changed" | "absent";
  evidence: string; at: number; final: boolean;
};
type Resolution = { state: Result | "absent"; at: number; evidence?: string };

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Execution effect state unavailable");
}
const hash = (s: string) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const time = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000;
const fields = (v: object, keys: string[]) => v && Object.getPrototypeOf(v) === Object.prototype &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
function valid(c: EffectClaim) {
  return fields(c, ["effect", "attempt", "request", "binding", "at"]) &&
    [c.effect, c.attempt, c.request, c.binding].every(hash) && time(c.at);
}
function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  check(stat.isDirectory() && (process.platform === "win32" || (!(stat.mode & 0o077) && stat.uid === process.getuid!())));
  return true;
}

// A completed, nonempty directory wins atomically. An interrupted write
// cannot replace an existing claim, or turn a missing receipt into success.
function publish(dir: string, slot: string, value: EffectClaim | Resolution, previous: string) {
  const temp = join(dir, ".tmp-" + randomUUID());
  mkdirSync(temp, { mode: 0o700 });
  try {
    writeFileSync(join(temp, "entry.json"), encode(slot, value, previous), { mode: 0o600, flag: "wx", flush: true });
    syncDirectory(temp);
    try { renameSync(temp, join(dir, slot)); }
    catch (error) {
      if (!directory(join(dir, slot))) throw error;
      return false;
    }
    syncDirectory(dir);
    return true;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
function encode(slot: string, value: EffectClaim | Resolution, previous: string) {
  const body = { format: "factory-execution-effect/v1", slot, previous, value };
  return canonicalJSON({ ...body, digest: fingerprint(body) });
}
function readSlot(dir: string, slot: string, previous: string) {
  const path = join(dir, slot);
  check(directory(path) && readdirSync(path).length === 1);
  const file = join(path, "entry.json");
  if (process.platform !== "win32") check(lstatSync(file).uid === process.getuid!());
  const raw = regular(file, 4096, true).data.toString("utf8");
  const { value } = JSON.parse(raw);
  check(raw === encode(slot, value, previous));
  return value;
}
function retryable(e: EffectEntry) {
  return e.state === "stopped" || e.state === "absent";
}

export function effectLedger(dataDir: string) {
  const root = join(dataDir, "execution-effects");
  // Ownership is local to the live dispatcher. A new process must never
  // infer that a prior worker died before sending, even after a long delay.
  const active = new Set<string>();
  // A timed-out transport can still yield a trusted late reply on its
  // original callback. Reconstructed claims must go through observe().
  const late = new WeakMap<EffectClaim, string>();

  function history(effect: string, request?: string) {
    check(hash(effect));
    const dir = join(root, effect);
    const attempts = new Set<string>(), requests = new Set<string>();
    let latest: EffectEntry | undefined, selected: EffectEntry | undefined, count = 0;
    if (directory(root) && directory(dir)) {
      const slots = new Set(readdirSync(dir).filter(name => !name.startsWith(".tmp-")));
      while (slots.size) {
        const prefix = ++count + ".";
        check(slots.delete(prefix + "claim"));
        const c: EffectClaim = readSlot(dir, prefix + "claim", latest ? fingerprint(latest) : effect);
        check(valid(c) && c.effect === effect && !attempts.has(c.attempt) && !requests.has(c.request));
        check(!latest || (retryable(latest) && latest.at <= c.at));
        attempts.add(c.attempt);
        requests.add(c.request);
        const pin = fingerprint(c);
        latest = { claim: c, state: active.has(pin) ? "in-flight" : "unknown", at: c.at };
        for (const name of ["unknown", "final"]) {
          if (!slots.delete(prefix + name)) continue;
          const result: Resolution = readSlot(dir, prefix + name, pin);
          check(time(result.at) && result.at >= c.at);
          if (name === "unknown") check(result.state === "unknown");
          else check(["stopped", "observed", "changed", "absent"].includes(result.state));
          if (result.evidence === undefined) {
            check(fields(result, ["at", "state"]) && result.state !== "absent");
          } else {
            check(fields(result, ["at", "state", "evidence"]) && hash(result.evidence) &&
              result.state !== "stopped" && result.state !== "unknown");
          }
          latest = { claim: c, ...result };
        }
        if (c.request === request) selected = latest;
      }
    }
    return { dir, latest, selected, count, attempts, requests };
  }
  const read = (effect: string, request?: string) =>
    request === undefined ? history(effect).latest : history(effect, request).selected;

  function claim(c: EffectClaim) {
    check(valid(c));
    const { dir, latest, count, attempts, requests } = history(c.effect);
    if (latest && (!retryable(latest) || latest.at > c.at || attempts.has(c.attempt) || requests.has(c.request)))
      return false;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    check(directory(root));
    syncDirectory(dataDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    check(directory(dir));
    syncDirectory(root);
    if (!publish(dir, (count + 1) + ".claim", c, latest ? fingerprint(latest) : c.effect)) return false;
    active.add(fingerprint(c));
    return true;
  }

  function record(c: EffectClaim, result: Resolution, beforeCommit?: () => void) {
    check(valid(c));
    const pin = fingerprint(c);
    try {
      const { latest, count, dir } = history(c.effect);
      if (!latest || fingerprint(latest.claim) !== pin || !time(result.at) || result.at < latest.at) return false;
      if (latest.state !== "unknown" && latest.state !== "in-flight")
        return latest.state === result.state && (!result.evidence || !latest.evidence || result.evidence === latest.evidence);
      if (!result.evidence && !active.has(pin) && late.get(c) !== pin) return false;
      // Only the worker holding the unsent call can prove a pre-dispatch
      // stop. A timeout or a restart cannot become permission to send again.
      if (result.state === "stopped" && latest.state !== "in-flight") return false;
      // Only a validated proof for this outstanding request can be
      // recorded. A failing independent write leaves the claim unresolved.
      beforeCommit?.();
      if (result.state === "unknown") late.set(c, pin);
      return publish(dir, count + (result.state === "unknown" ? ".unknown" : ".final"), result, pin);
    } finally {
      // Missing outcome, including a failed disk write, projects as unknown.
      active.delete(pin);
    }
  }
  function finish(c: EffectClaim, result: Result, at: number) {
    check(["stopped", "observed", "changed", "unknown"].includes(result));
    return record(c, { state: result, at });
  }
  // Trusted destination adapter only. A final absence proof must also fence
  // the earlier attempt against all late delivery. A bare 404, an empty
  // response or an operator's assertion is never such a proof.
  function observe(c: EffectClaim, proof: EffectProof, beforeCommit?: () => void) {
    check(valid(c));
    if (!fields(proof, ["effect", "attempt", "binding", "result", "evidence", "at", "final"]) ||
        proof.final !== true || proof.effect !== c.effect || proof.attempt !== c.attempt ||
        proof.binding !== c.binding || !hash(proof.evidence) || !time(proof.at) || proof.at < c.at ||
        !["observed", "changed", "absent"].includes(proof.result)) return false;
    return record(c, { state: proof.result, at: proof.at, evidence: proof.evidence }, beforeCommit);
  }
  return { claim, finish, read, observe };
}
