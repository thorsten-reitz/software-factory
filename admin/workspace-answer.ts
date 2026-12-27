import { randomBytes } from "node:crypto";
import type { Config } from "../runner/config.ts";
import type { Clarification } from "../runner/clarification.ts";
import { REQUEST_ID } from "../runner/issues.ts";
import {
  authentic, buildAnswer, entryAt, pendingFile, recordFile, reserve, sign, slotFor,
  type AnswerTarget, type RecordEntry,
} from "../runner/answer-request.ts";
import { csrfToken, postAllowed } from "./request-protection.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { historyScope } from "./workspace-links.ts";

type Details = NonNullable<Clarification["details"]>;
type Input = {
  revision: string; scope: string; ref: string; stamp: string; ticket: string;
  option: string; text: string; id?: string; proof?: string;
};
export type Submit = (cfg: Config, target: AnswerTarget, details: Details) => void;
const csrfKey = (key: string) => sign(key, "csrf", "workspace");
const fail = (status: number, error: string) => ({ status, body: { error } });
function receipt(entry: RecordEntry) {
  const { at, status, reason } = entry.decisions.at(-1)!;
  return { id: entry.id, slot: slotFor(entry), at, status, reason, url: entry.url };
}

export function answerForm(cfg: Config, key: string, target: AnswerTarget, details: Details) {
  const existing = entryAt(pendingFile(cfg, slotFor(target)), key);
  if (existing) return existing.login === target.login
    ? { receipt: receipt(existing) } : { busy: true };
  return {
    token: csrfToken(csrfKey(key), target.login), ticket: sign(key, "question", target),
    visibility: target.visibility, options: details.options, recommend: details.recommend,
  };
}

function valid(input: Input, confirming: boolean) {
  const fields = ["revision", "scope", "ref", "stamp", "ticket", "option", "text", ...(confirming ? ["id", "proof"] : [])];
  return input && typeof input === "object" && !Array.isArray(input) &&
    Object.keys(input).length === fields.length && fields.every(k => typeof input[k as keyof Input] === "string") &&
    !!input.revision && !!input.scope && !!input.ref && !!input.stamp &&
    (!confirming || REQUEST_ID.test(input.id!));
}

// Every preview and confirmation repeats the same scoped inspection as
// Continue. The ticket binds the displayed question, the proof the exact edit.
export async function answerRequest(current: () => Config, req: Request, url: URL, secret: (cfg: Config) => string,
                                    inspect: (input: Input, submit: Submit) => Promise<unknown>) {
  const cfg = current(), actor = workspacePrincipal(cfg, req.headers.get("x-forwarded-user"));
  if (!actor) return fail(403, "denied");
  const { revision, login } = actor;
  const key = secret(cfg);
  const result = (body: object, status = 200) => ({ status, body: { login, revision, ...body } });
  if (url.pathname === "/workspace/answer/status") {
    const p = url.searchParams, id = p.get("id"), slot = p.get("slot");
    if (p.size !== 4 || p.get("revision") !== revision || p.get("scope") !== historyScope(login, revision) ||
        !id || !REQUEST_ID.test(id) || !slot || !/^[a-f0-9]{64}$/.test(slot)) return fail(404, "not-found");
    const record = entryAt(recordFile(cfg, id), key) ?? entryAt(pendingFile(cfg, slot), key);
    if (!record || record.id !== id || slotFor(record) !== slot || record.login !== login ||
        !actor.repositories.some(r => r.repo === record.repo && r.projects.includes(record.project)))
      return fail(404, "not-found");
    return result({ receipt: receipt(record) });
  }
  if (!postAllowed(cfg, req, csrfKey(key), login)) return fail(403, "denied");
  if (url.search || req.headers.get("content-type")?.split(";")[0] !== "application/json") return fail(400, "invalid");
  const confirming = url.pathname === "/workspace/answer/confirm";
  let input: Input;
  try {
    const raw = await req.text();
    if (raw.length > 24000) return fail(400, "length");
    input = JSON.parse(raw);
  } catch { return fail(400, "invalid"); }
  if (!valid(input, confirming)) return fail(400, "invalid");
  if (input.revision !== revision || input.scope !== historyScope(login, revision)) return fail(412, "stale");
  let response: { status: number; body: object } = fail(403, "denied");
  await inspect(input, (fresh, target, details) => {
    if (fresh.dataDir !== cfg.dataDir || !postAllowed(fresh, req, csrfKey(secret(fresh)), login) ||
        !authentic(key, "question", target, input.ticket)) {
      response = fail(412, "stale");
      return;
    }
    const id = input.id ?? randomBytes(8).toString("hex");
    const answer = buildAnswer(fresh, target, details.options, id, input.option, input.text);
    if (!answer.request) { response = fail(400, answer.error); return; }
    const consent = [answer.request, input.ref, input.stamp, input.text];
    if (!confirming) {
      response = result({ id, proof: sign(key, "preview", consent), body: answer.body, slot: slotFor(target) });
      return;
    }
    if (!authentic(key, "preview", consent, input.proof)) { response = fail(412, "stale"); return; }
    const record = reserve(fresh, key, answer.request);
    if (!record || record.id !== id || record.login !== login || record.bodyHash !== answer.request.bodyHash) {
      response = fail(409, "busy");
      return;
    }
    response = result({ receipt: receipt(record) }, 202);
  });
  return response;
}
