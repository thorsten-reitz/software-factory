// The host supplies the independent example. The candidate sees its input
// in the isolated process, never the expected value or a builder verdict.
import { randomUUID } from "node:crypto";
import { runIsolatedTest, type TestCommand } from "./checkout-sandbox.ts";
import { digest } from "./security-manifest.ts";

export type AcceptanceProbe = {
  path: string; edges: number[][]; expected: number; image: string; timeoutMs: number;
};

// A fixed program, with no interpolated source, paths or case data. Capture
// the original output function and keep the challenge private before loading
// the module. A log line or an early process.exit(0) cannot pass the probe.
const program = String.raw`"use strict"; (() => {
  const { readSync, writeSync } = require("node:fs");
  const input = Buffer.alloc(8192);
  let size = 0;
  while (size < input.length && input[size - 1] !== 10) {
    const n = readSync(0, input, size, input.length - size, null);
    if (!n) return;
    size += n;
  }
  if (input[size - 1] !== 10) return;
  const [challenge, path, edges] = JSON.parse(input.toString("utf8", 0, size));
  const integer = Number.isSafeInteger;
  const count = require("/work/" + path)(edges);
  if (integer(count)) writeSync(1, challenge + " " + count + "\n");
})();`.replaceAll("\n", " ");

export function acceptanceCommand(probe: AcceptanceProbe): TestCommand | undefined {
  const { path, edges, expected, image, timeoutMs } = probe;
  if (typeof path !== "string" || path.length > 240 || !path.endsWith(".cjs") ||
      !path.split("/").every(s => /^[a-z0-9_][a-z0-9._-]*$/i.test(s)) ||
      !Number.isSafeInteger(expected) || expected < 0 ||
      !Array.isArray(edges) || !edges.length || edges.length > 128 ||
      ![...edges].every(pair => Array.isArray(pair) && pair.length === 2 && [...pair].every(Number.isSafeInteger))) return;
  return { image, timeoutMs, argv: ["/usr/local/bin/node", "--permission", "--allow-fs-read=/work",
    "--input-type=commonjs", "-e", program] };
}

const unavailable = { status: "unavailable" as const };
export function probeResult(stdout: Buffer, exit: number, challenge: string, expected: number) {
  if (exit !== 0 || stdout.length > 64) return unavailable;
  const count = Number(stdout.toString().slice(challenge.length + 1));
  if (!Number.isSafeInteger(count) || !stdout.equals(Buffer.from(challenge + " " + count + "\n"))) return unavailable;
  return { status: count === expected ? "passed" as const : "failed" as const, output: digest(stdout) };
}

export async function runAcceptanceProbe(root: string, probe: AcceptanceProbe, current: () => boolean):
    Promise<{ status: "passed" | "failed" | "unavailable"; output?: string }> {
  try {
    const reviewed = structuredClone(probe);
    const command = acceptanceCommand(reviewed);
    if (!command) return unavailable;
    const challenge = randomUUID();
    const result = await runIsolatedTest(root, command, current, {
      input: Buffer.from(JSON.stringify([challenge, reviewed.path, reviewed.edges]) + "\n"),
      inspect: (stdout, exit) => probeResult(stdout, exit, challenge, reviewed.expected),
    });
    const { status, output } = result;
    if (output && (status === "passed" || status === "failed") && current()) return { status, output };
  } catch { /* A missing or revoked probe produces no acceptance observation. */ }
  return unavailable;
}
