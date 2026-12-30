// Authenticated, bounded handoff from Admin to the exclusive assistant
// poller. Each request family has its own directory and signing domain.
import { createHmac, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uuid } from "../admin/workspace-contribution-store.ts";
import { regular } from "./archive-files.ts";
import type { Config } from "./config.ts";
import { matchesSignature } from "./context-watch-access.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";

type Envelope<T> = { actor: string; at: number; scope: string; request: T };

function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || process.platform !== "win32" && (stat.uid !== process.getuid!() || stat.mode & 0o077))
    throw Error("Private inbox unavailable");
  return true;
}

function discard(dir: string) {
  unlinkSync(join(dir, "request.json"));
  rmdirSync(dir);
}

// Bind the id before publishing the first request. A retry can race
// dequeue, or arrive much later, after the envelope has been removed.
// The digest has no authority to execute or confirm a request.
function bindRequest(dir: string, actor: string, request: { requestId: string }) {
  const ids = join(dir, "bindings");
  mkdirSync(ids, { recursive: true, mode: 0o700 });
  if (!directory(ids)) return false;
  const file = join(ids, request.requestId);
  const expected = fingerprint([actor, request]);
  try {
    writeFileSync(file, expected, { flag: "wx", mode: 0o600, flush: true });
    syncDirectory(ids);
    return true;
  } catch {
    return regular(file, 64, true).data.toString("utf8") === expected;
  }
}

export function requestInbox<T extends { requestId: string }>(kind: "model-deployment" | "workbench-default" | "local-handover",
    parse: (input: unknown) => T | undefined, authorise: (cfg: Config, actor: string, request: T) => string | undefined) {
  const root = (cfg: Config) => join(cfg.dataDir, kind + "-requests");

  function signature(cfg: Config, data: Envelope<T>) {
    const secret = regular(join(cfg.dataDir, "admin", "secret"), 1024, true).data.toString("utf8").trim();
    if (secret.length < 32) throw Error("Missing request key");
    return createHmac("sha256", secret).update(kind + "-request/v1/" + fingerprint(data)).digest("hex");
  }

  function read(cfg: Config, id: string): Envelope<T> | undefined {
    const dir = join(root(cfg), id);
    if (!directory(dir)) return;
    const { data, tag } = JSON.parse(regular(join(dir, "request.json"), 8192, true).data.toString("utf8"));
    if (matchesSignature(tag, signature(cfg, data)) && Number.isSafeInteger(data.at) &&
        parse(data.request)?.requestId === id) return data;
  }

  // An interrupted staging write or an envelope signed before key rotation
  // must never consume a queue slot indefinitely or hide a withdrawal.
  function* pending(cfg: Config) {
    for (const id of readdirSync(root(cfg)).filter(uuid)) {
      try {
        const row = read(cfg, id);
        if (row) yield row;
      } catch { /* Never interpret a damaged request. */ }
    }
  }

  function enqueue(cfg: Config, actor: string, input: T): boolean {
    const request = parse(input);
    if (!request || lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return false;
    const scope = authorise(cfg, actor, request);
    if (!scope) return false;
    const dir = root(cfg), id = request.requestId;
    if (!directory(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!directory(dir)) return false;
      syncDirectory(cfg.dataDir);
    }
    const same = () => {
      const prior = read(cfg, id);
      return prior?.actor === actor && fingerprint(prior.request) === fingerprint(request);
    };
    if (directory(join(dir, id))) return same();
    let count = 0;
    for (const _ of pending(cfg)) if (++count >= 64) return false;
    if (!bindRequest(dir, actor, request)) return false;
    const data = { actor, at: Date.now(), scope, request };
    const json = JSON.stringify({ data, tag: signature(cfg, data) });
    // A rename cannot replace an existing nonempty request directory.
    const temp = join(dir, ".tmp-" + randomUUID());
    mkdirSync(temp, { mode: 0o700 });
    writeFileSync(join(temp, "request.json"), json, { flag: "wx", mode: 0o600, flush: true });
    syncDirectory(temp);
    try { renameSync(temp, join(dir, id)); }
    catch { discard(temp); return same(); }
    syncDirectory(dir);
    return true;
  }

  function tick(load: () => Config, consume: (cfg: Config, row: Envelope<T>, expired: boolean) => void) {
    const cfg = load(), dir = root(cfg);
    if (!directory(dir) || lstatSync(join(cfg.dataDir, ".activation"), { throwIfNoEntry: false })) return;
    let count = 0;
    for (const row of pending(cfg)) {
      if (++count > 64) return;
      try {
        const live = load(), age = Date.now() - row.at;
        if (cfg.dataDir !== live.dataDir) return;
        consume(live, row, age < 0 || age > 60_000);
        discard(join(dir, row.request.requestId));
        syncDirectory(dir);
      } catch { /* An unreadable request never authorises any action. */ }
    }
  }
  function queued(cfg: Config, actor: string, id: string) {
    if (!uuid(id)) return;
    const row = read(cfg, id);
    if (row?.actor === actor) return row.request;
  }
  return { enqueue, tick, queued };
}
