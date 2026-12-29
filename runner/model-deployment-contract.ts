// Only reviewed aliases, display data and scoped, versioned decisions cross
// the operator boundary. No transport, secret path or capability claims.
import { uuid } from "../admin/workspace-contribution-store.ts";
import { credentialFree } from "./workbench-credential-check.ts";

export type Selection = { preset: string; maxOutputTokens: number; effort?: "low" | "medium" | "high" };
export type DeploymentRequest = { requestId: string; deploymentId: string; expected: string } & (
  { action: "save"; selection: Selection } |
  { action: "test"; consent: string } |
  { action: "activate" | "deactivate" }
);
export type Preset = {
  target: string; deployment: "staging" | "production";
  id: string; model: string; modelRevision: string; operator: string; provider: string;
  protocol: string; destination: string; locations: string[]; runtime: string; audience: string;
  accountLabel: string; maxOutputTokens: number; effort: boolean;
};
export type Revision = {
  revision: string; selection: Selection; summary: Preset;
  status: "declared" | "testing" | "tested" | "failed" | "unavailable" | "active";
  ask: "declared" | "tested" | "failed" | "unavailable";
  edit: "declared" | "tested" | "failed" | "unavailable";
  testRef?: string; expiresAt?: number; consent?: string;
  preview?: string[]; evidenceMode?: "live" | "test";
  askUsage?: { input: number; output: number; testedAt: number; calls: number };
  saved?: { actor: string; at: number }; tested?: { actor: string; at: number };
  activated?: { actor: string; at: number };
};
export type DeploymentView = {
  presets: Preset[]; preview: string[]; rejected: number;
  deployments: { deploymentId: string; expected: string; active?: Revision; draft?: Revision }[];
  result?: { requestId: string; status: "pending" | "saved" | "tested" | "activated" | "deactivated" | "stale" | "failed" | "unavailable" };
};

export const deploymentId = (s: unknown): s is string =>
  typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(s);
const digest = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const exact = (v: unknown, keys: string[]) => !!v && typeof v === "object" &&
  Object.getPrototypeOf(v) === Object.prototype && Object.keys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v, k));

export function parseDeploymentRequest(input: unknown): DeploymentRequest | undefined {
  const r = input as DeploymentRequest;
  if (!r || !uuid(r.requestId) || !deploymentId(r.deploymentId) ||
      !digest(r.expected) && !(r.action === "save" && r.expected === "new")) return;
  const keys = ["requestId", "deploymentId", "expected", "action"];
  if (r.action === "save") {
    const s = r.selection;
    if (!exact(r, [...keys, "selection"]) || !s || !deploymentId(s.preset) ||
        !Number.isSafeInteger(s.maxOutputTokens) || s.maxOutputTokens < 1 || s.maxOutputTokens > 4096 ||
        !exact(s, ["preset", "maxOutputTokens", ...(s.effort === undefined ? [] : ["effort"])]) ||
        s.effort !== undefined && !["low", "medium", "high"].includes(s.effort)) return;
  } else if (r.action === "test") {
    if (!exact(r, [...keys, "consent"]) || !digest(r.consent)) return;
  } else if (!["activate", "deactivate"].includes(r.action) || !exact(r, keys)) return;
  if (credentialFree(Buffer.from(JSON.stringify(r)))) return structuredClone(r);
}
