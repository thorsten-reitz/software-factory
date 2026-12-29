// Read-only, bounded IPC. Execution, the registry and its credential resolver
// stay out of the admin dependency graph. Progress uses the witnessed inbox.
import { createConnection } from "node:net";
import type { ReviewView } from "./action-reviews.ts";
import type { Offer, Subject } from "./workbench-conversation.ts";
import type { AssistantCatalogue } from "./workbench-routing.ts";
import type { Recovery } from "./workbench-recovery.ts";

export const socketPath = "/run/software-factory-assistant/workbench.sock";
export type Available = {
  subject: Subject; catalogue: NonNullable<ReturnType<AssistantCatalogue>>; account: string;
  offer: Omit<Offer, "recovery"> & { recovery: Pick<Recovery, "resources" | "routes" | "tools" | "pickup"> };
  resumes: string[]; releases: string[];
};
export type Metadata = {
  reason: string; choices: Available[]; reviews: ReviewView[];
};
export type OperatorStatus = {
  enabled: boolean; reason: string; models?: { model: string; accountLabel: string }[];
  usage?: { model: string; input: number; output: number; unknown: number }[];
  held?: number; lastError?: string; rejected?: number;
};
export type Query = { kind: "status" } | { kind: "offers" | "reviews"; actor: string };

// Only the installed service binds this private socket. A connection failure
// cannot fall back to a cached offer or block the local editor indefinitely.
export function readAssistant(query: Query, path = socketPath) {
  return new Promise<Metadata | OperatorStatus | undefined>(resolve => {
    const socket = createConnection(path);
    let data = Buffer.alloc(0);
    function finish(result?: Metadata | OperatorStatus) {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    }
    const timer = setTimeout(finish, 4000);
    socket.on("error", () => finish());
    socket.on("connect", () => socket.write(JSON.stringify(query) + "\n"));
    socket.on("data", bytes => {
      if (data.length + bytes.length > 4 * 1024 * 1024) return finish();
      data = Buffer.concat([data, bytes]);
      if (data.at(-1) !== 10) return;
      try { finish(JSON.parse(data.toString("utf8"))); } catch { finish(); }
    });
    socket.on("close", () => finish());
  });
}
