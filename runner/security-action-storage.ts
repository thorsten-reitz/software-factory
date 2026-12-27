// Shared by the action journal and the execution ledger.
import { closeSync, fsyncSync, openSync } from "node:fs";
import { canonicalJSON } from "./security-catalogue.ts";
import { digest } from "./security-manifest.ts";

export const fingerprint = (value: unknown) => digest(canonicalJSON(value));
export function syncDirectory(path: string) {
  if (process.platform === "win32") return; // Node cannot open a directory for fsync on Windows.
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
