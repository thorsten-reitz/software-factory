// The browser can identify a reviewed offer, never construct a route,
// attest verification, supply an actor or upload a transcript.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { uuid } from "../admin/workspace-contribution-store.ts";
import type { Config } from "./config.ts";
import type { LocalCommand, LocalPage } from "./local-contract.ts";
import { validLocalReturn } from "./local-return.ts";
import { fingerprint } from "./security-action-storage.ts";
import { requestInbox } from "./workbench-request-inbox.ts";

export type LocalReader = (cfg: Config, actor: string, requestId?: string) => Omit<LocalPage, "token"> | undefined;
export const localId = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);

export function parseLocal(input: unknown): LocalCommand | undefined {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype) return;
  const command = input as LocalCommand;
  const { id, action, confirmation, claim, requestId, candidate } = command;
  const fields = ["id", "action", "confirmation", "requestId"];
  if (!localId(id) || !uuid(requestId) || !localId(confirmation) ||
      !["claim", "resume", "abandon", "return"].includes(action)) return;
  if (action !== "claim") {
    if (!localId(claim)) return;
    fields.push("claim");
  }
  if (action === "return") {
    if (!validLocalReturn(candidate)) return;
    fields.push("candidate");
  }
  if (fields.length === Object.keys(command).length && fields.every(f => Object.hasOwn(command, f))) return command;
}

export function localScope(cfg: Config, actor: string, request: LocalCommand) {
  const member = workspacePrincipal(cfg, actor);
  if (actor === actor.toLowerCase() && member?.repositories.some(r => r.answer))
    return fingerprint(["local-request/v1", actor, member.revision, request.id]);
}

export const localRequests = requestInbox("local-handover", parseLocal, localScope);
