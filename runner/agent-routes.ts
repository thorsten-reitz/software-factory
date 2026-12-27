import type { AgentJob } from "./agent-mandates.ts";

// A route is a fixed host operation, never an arbitrary command or URL.
// Approval, export, deployment and continuation have their own gates.
export const agentRoutes = {
  source: "source-read", model: "model", "read-issue": "tool-read", "write-note": "tool-write",
  report: "transfer", handover: "handover", triage: "transfer", improvement: "transfer",
} as const;
export type AgentRoute = keyof typeof agentRoutes;

export function routeStatus(runtime: "claude-code" | "recording", deployment: AgentJob["deployment"], route: string) {
  return runtime === "recording" && deployment === "test" && typeof route === "string" &&
    Object.hasOwn(agentRoutes, route) ? "recording" : "unsupported";
}
