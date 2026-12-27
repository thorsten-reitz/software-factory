// Synthetic, offline test and demo setup only. The planning API has no way
// to write a completed assessment. Stand in for the future assessor (#197).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Detail } from "./workspace-delivery-store.ts";

export function completeFixture(dataDir: string, project: string, generation: string, id: string) {
  const dir = join(dataDir, "workspace-deliveries", createHash("sha256").update(JSON.stringify([project, generation])).digest("hex"));
  const index = join(dir, "index.json");
  const value = JSON.parse(readFileSync(index, "utf8"));
  const row = value.rows.find((r: Detail) => r.id === id);
  if (!row || row.revision !== 1 || !/^[a-f0-9]{64}$/.test(row.head)) throw new Error("Expected a fresh demo delivery");
  const path = join(dir, row.head + ".json");
  const revision = JSON.parse(readFileSync(path, "utf8"));
  row.state = revision.snapshot.state = "completed";
  row.assessedAt = revision.snapshot.assessedAt = revision.snapshot.at;
  writeFileSync(path, JSON.stringify(revision));
  writeFileSync(index, JSON.stringify(value));
}
