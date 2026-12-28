// A workspace can submit one confirmed request per source. Only the runner
// publishes observations. Never persist a GitHub response or a document here.
import { lstatSync, mkdirSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { regular } from "./archive-files.ts";
import type { Config } from "./config.ts";
import type { WatchAction, WatchTarget } from "./context-watch.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import { atomic } from "./sessions.ts";

export type WatchRequest = {
  id: string; sourceId: string; actor: string; revision: string; expires: number;
  action: WatchAction; base: number; binding: string; target: WatchTarget; commit?: string; confirmation: string;
};
type Result = Pick<WatchRequest, "id" | "actor" | "action" | "revision" | "binding"> & {
  digest: string; at: number; status: "applied" | "rejected";
};
export type WatchState = {
  sourceId: string; instance: string; version: number; binding: string; target: WatchTarget;
  paused: boolean; removed: boolean; health: "current" | "updated" | "failed" | "missing" | "revoked";
  commit?: string; checkedAt?: number; attemptedAt: number; history: string[]; last: Result;
};
type Saved = WatchState | { last: Result };

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Context watch unavailable");
}

export function watchStore(cfg: Config, sourceId: string) {
  check(/^[a-z][a-z0-9_-]{0,47}$/.test(sourceId));
  const root = join(cfg.dataDir, "context-watches");
  const prefix = join(root, fingerprint(["context-watch/v1", sourceId]));
  const state = prefix + ".json", inbox = prefix + ".request", lock = prefix + ".lock";

  function directory() {
    const st = lstatSync(root, { throwIfNoEntry: false });
    if (!st) return false;
    check(st.isDirectory() && (process.platform === "win32" || st.uid === process.getuid!() && !(st.mode & 0o077)));
    return true;
  }
  const checksum = (path: string, value: unknown) =>
    fingerprint(["context-watch/v1", sourceId, path === state ? "state" : "request", value]);
  function load<T>(path: string): T | undefined {
    if (!directory() || !lstatSync(path, { throwIfNoEntry: false })) return;
    const { value, digest } = JSON.parse(regular(path, 65536, true).data.toString("utf8"));
    check(value && digest === checksum(path, value));
    return value;
  }
  function save(path: string, value: WatchRequest | Saved) {
    const bytes = JSON.stringify({ value, digest: checksum(path, value) });
    check(Buffer.byteLength(bytes) <= 65536);
    atomic(path, bytes);
    syncDirectory(root);
  }

  // The critical section is synchronous, including across admin and runner
  // processes. Never hold it over a remote read or wait for another writer.
  function locked<T>(run: () => T) {
    check(!lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false }));
    if (!directory()) {
      mkdirSync(root, { mode: 0o700, recursive: true });
      check(directory());
      syncDirectory(cfg.dataDir);
    }
    mkdirSync(lock, { mode: 0o700 });
    try { return run(); }
    finally { rmdirSync(lock); }
  }

  const last = () => load<Saved>(state)?.last;
  function read(): WatchState | undefined {
    const saved = load<Saved>(state);
    if (saved && "sourceId" in saved) return saved;
  }
  function pending() {
    const req = load<WatchRequest>(inbox);
    if (req && last()?.digest !== fingerprint(req)) return req;
  }
  function enqueue(req: WatchRequest): "queued" | "duplicate" | "stale" {
    return locked(() => {
      const digest = fingerprint(req), result = last(), open = pending();
      if (req.sourceId !== sourceId) return "stale";
      if (result?.id === req.id) return result.digest === digest ? "duplicate" : "stale";
      if (open) return fingerprint(open) === digest ? "duplicate" : "stale";
      if (req.base !== (read()?.version ?? 0)) return "stale";
      save(inbox, req);
      return "queued";
    });
  }

  // A slow poll cannot supersede a newer observation, pause, removal or
  // queued request. Publish the receipt and the watch in the same rename.
  function settle(before: WatchState | undefined, req: WatchRequest | undefined,
                  watch: Omit<WatchState, "last"> | undefined, result: Result) {
    return locked(() => {
      if (fingerprint([before, req]) !== fingerprint([read(), pending()])) return false;
      save(state, watch ? { ...watch, last: result } : { last: result });
      // An interruption before cleanup is harmless. pending() recognises
      // the durable receipt, even if the user lost their response too.
      if (req) {
        rmSync(inbox, { force: true });
        syncDirectory(root);
      }
      return true;
    });
  }
  return { read, pending, last, enqueue, settle };
}
