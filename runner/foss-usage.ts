// The host resolves the root session for every descendant. Count attempted
// operations conservatively, even if the receiver never acknowledges one.
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendReceipt, hasReceipt } from "./action-history.ts";
import { regular } from "./archive-files.ts";
import type { Config } from "./config.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const blocked = Object.freeze({ available: false, reserve: () => false });

function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || (process.platform !== "win32" && (stat.mode & 0o077 || stat.uid !== process.getuid!())))
    throw Error("Private usage directory required");
  return true;
}

export function fossUsage(cfg: Config, rootSession: string, request: string, bytes: number,
    limits: { maxCalls: number; maxBytes: number }, now = Date.now()) {
  if (!cfg.dataDir || typeof rootSession !== "string" || !rootSession.trim() || typeof request !== "string" ||
      !request.trim() || !positive(bytes) || !positive(limits?.maxCalls) || !positive(limits.maxBytes)) return blocked;
  const { maxCalls, maxBytes } = limits;
  const root = join(cfg.dataDir, "foss-usage"), session = fingerprint(["foss-usage/v1", rootSession]);
  const dir = join(root, session), key = fingerprint(request);
  const slot = (n: number) => fingerprint(["foss-usage-slot/v1", session, n]);

  function check(reserve: boolean) {
    try {
      // Bind each private slot to its predecessor. Gaps, torn writes and
      // entries from a different session must never restore spending power.
      const count = directory(root) && directory(dir) ? readdirSync(dir).length : 0;
      if (count > maxCalls) return false;
      const spent = new Map<string, number>();
      let previous = session, remaining = maxBytes;
      for (let index = 1; index <= count; index++) {
        const path = join(dir, index + ".json");
        if (process.platform !== "win32" && lstatSync(path).uid !== process.getuid!()) return false;
        const row = JSON.parse(regular(path, 512, true).data.toString("utf8"));
        if (Object.keys(row).length !== 3 || typeof row.key !== "string" || !/^[a-f0-9]{64}$/.test(row.key) || spent.has(row.key) ||
            !positive(row.bytes) || row.bytes > remaining || row.hash !== fingerprint([previous, row.key, row.bytes]))
          return false;
        remaining -= row.bytes;
        spent.set(row.key, row.bytes);
        previous = row.hash;
      }
      // The independent witness binds the entire prefix even after pruning.
      // A missing successor on disk must not make a spent slot available.
      const next = slot(count + 1);
      if ((count && !hasReceipt(cfg, slot(count), previous)) || hasReceipt(cfg, next)) return false;
      // Reassessment under the claim sees its own charge exactly once.
      if (spent.has(key)) return !reserve && spent.get(key) === bytes;
      if (count === maxCalls || bytes > remaining) return false;
      if (!reserve) return true;

      for (const path of [root, dir]) {
        mkdirSync(path, { mode: 0o700, recursive: true });
        if (!directory(path)) return false;
      }
      syncDirectory(cfg.dataDir);
      syncDirectory(root);
      // All workers that saw the same prefix compete for the same slot.
      // Only its creator can dispatch. Never erase a lost or partial claim.
      const row = { key, bytes, hash: fingerprint([previous, key, bytes]) };
      writeFileSync(join(dir, count + 1 + ".json"), JSON.stringify(row), { mode: 0o600, flag: "wx", flush: true });
      syncDirectory(dir);
      // A separate control receipt keeps this charge out of item timelines.
      // An interrupted commit leaves an unwitnessed slot and blocks dispatch.
      const service = fingerprint("foss-usage/v1");
      return appendReceipt(cfg, {
        operation: "control", kind: "allowed", reason: "claimed", at: now,
        item: session, projects: [], actor: service, service, correlation: session,
        scope: session, request: key, attempt: next, policy: fingerprint([maxCalls, maxBytes]),
        evidence: row.hash, descriptor: row.hash,
      }, next, row.hash);
    } catch { return false; }
  }
  return check(false) ? { available: true, reserve: () => check(true) } : blocked;
}
