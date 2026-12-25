// Publication receipts live outside both the session and its recovery archives.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { directory, regular } from "../runner/archive-files.ts";
import { atomic } from "../runner/sessions.ts";
import type { Config } from "../runner/config.ts";
import { ensure } from "../runner/export-safety.ts";

type Receipt = {
  sessionId: string; source: string; repo: string; repositoryId: number; path: string;
  operator: string; digest: string; at: string; url?: string; reconciledBy?: string; confirmedAt?: string;
};

function file(cfg: Config, id: string, repo: string, create = false) {
  const folder = join(directory(join(cfg.dataDir, "admin")), "session-exports");
  if (create) mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!existsSync(folder)) return;
  const key = createHash("sha256").update(id + "/" + repo.toLowerCase()).digest("hex");
  return join(directory(folder), key + ".json");
}

export function receipt(cfg: Config, source: string, sessionId: string, repo: string): Receipt | undefined {
  const path = file(cfg, sessionId, repo);
  if (!path || !existsSync(path)) return;
  const r: Receipt = JSON.parse(regular(path, 8192).data.toString("utf8"));
  const prefix = "https://github.com/" + r.repo + "/pull/";
  ensure(r.source === source && r.sessionId === sessionId && r.repo.toLowerCase() === repo.toLowerCase() &&
    Number.isSafeInteger(r.repositoryId) && /^[a-z0-9_-]{1,39}$/i.test(r.operator) &&
    new Date(r.at).toISOString() === r.at && (r.url === undefined ||
      r.url.startsWith(prefix) && /^[1-9]\d*$/.test(r.url.slice(prefix.length))),
    "Invalid export receipt.");
  return r;
}

export function record(cfg: Config, result: Receipt) {
  atomic(file(cfg, result.sessionId, result.repo, true)!, JSON.stringify(result, null, 2) + "\n");
}

// A different operator can recover a lost response. Attribute the PR to the original requester where known.
export function confirm(cfg: Config, request: Receipt, url: string, recovered: boolean) {
  const previous = recovered && receipt(cfg, request.source, request.sessionId, request.repo);
  const original = previous && previous.repositoryId === request.repositoryId && previous.digest === request.digest
    ? previous : request;
  record(cfg, { ...original, url, confirmedAt: new Date().toISOString(),
    ...(recovered ? { reconciledBy: request.operator } : {}) });
}
