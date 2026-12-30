// UI-only recording. No local CLI, provider, credential or repository access.
import type { LocalItem } from "./local-contract.ts";
import { fingerprint } from "./security-action-storage.ts";

export function localViewItem(state: LocalItem["state"] = "available"): LocalItem {
  const repo = "off-demo/engine", issue = 42;
  const brief = {
    format: "factory-local-brief/v1" as const, repo, issue, branch: "review/roads", base: "a".repeat(40),
    spec: "features/roads/spec.md", objective: "Match endpoints within one metre.",
    verification: ["node --test roads.test.ts"], exclusions: ["Field samples"], decisions: ["Confirm units"],
    context: ["Synthetic roads <local>"], acceptance: ["Crossings stay separate"], edits: ["roads.ts"],
  };
  const released = state === "claimed" || state === "available";
  return {
    id: fingerprint("item"), repo, issue, state, history: [],
    ...(released && { brief, digest: fingerprint(brief), confirmation: fingerprint(["confirm",state]),
      expires: Date.UTC(2030,0,1), route: { device: "team-laptop", runtime: "claude-code", provider: "anthropic",
        model: "reviewed-model", deployment: "approved-host", account: "personal-subscription",
        destinations: ["model-service.example", "telemetry.example"] } }),
    ...(state === "claimed" && { claim: fingerprint("claim"), owner: "owner", attempts: 1 }),
    ...(state === "returned" && { returned: { commit:"b".repeat(40), proof:fingerprint("verified") } }),
  };
}
