import type { LocalBrief, LocalRoute } from "./local-brief.ts";
import type { LocalReturn } from "./local-return.ts";

export type LocalAction = "claim" | "resume" | "abandon" | "return";
export type LocalCommand = {
  id: string; requestId: string; action: LocalAction; confirmation: string;
  claim?: string; candidate?: LocalReturn;
};
export type LocalReason = "access" | "source" | "policy" | "device" | "service" | "stale" | "unavailable" |
  "busy" | "base" | "candidate" | "evidence" | "return" | "revoked" | "expired" | "paused" | "capacity";
export type LocalItem = {
  id: string; repo: string; issue: number; state: "available" | "claimed" | "held" | "returned" | "abandoned" | "revoked";
  reason?: LocalReason; owner?: string; confirmation?: string; claim?: string; attempts?: number;
  brief?: LocalBrief; digest?: string; route?: LocalRoute; expires?: number;
  returned?: { commit: string; proof: string };
  history: { claim: string; attempts: number; state: "abandoned" | "revoked" | "returned" | "claimed"; at: number }[];
};
export type LocalPage = {
  login: string; revision: string; token: string; items: LocalItem[];
  result?: { requestId: string; action: LocalAction; status: "pending" | "confirmed" | "denied";
    reason?: LocalReason; current?: string; expected?: string };
};
