// In-process client for isolated rehearsals. It follows the same scoped,
// CSRF-protected workspace requests as the browser. It has no dispatch method.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { adminSecret } from "../admin/main.ts";
import { historyScope, workLinks } from "../admin/workspace-links.ts";
import { roadDraft, type conversationFixture } from "./workbench-conversation-fixture.ts";

type Fixture = ReturnType<typeof conversationFixture>;
type Host = Pick<Fixture, "handler" | "row"> & { f: {
  cfg: Fixture["f"]["cfg"]; binding: string; item: Pick<Fixture["f"]["item"], "project" | "generation">;
} };

export function conversationClient({ f, handler, row }: Host, actor = "owner") {
  const { cfg, binding: revision, item: { project, generation } } = f;
  const { repo, type, number, sourceId, repoId, sourceRevision } = row;
  const { ref } = workLinks(() => adminSecret(cfg)).linksFor([project], repo, type, number, sourceId, { generation, repoId })[0];
  const origin = "https://" + cfg.admin!.domain;
  const call = async (path: string, body?: object, token = "", status = 200, login = actor) => {
    const params = new URLSearchParams({ ref, revision, scope: historyScope(login, revision) });
    const response = await handler()(new Request(origin + "/workspace/" + path + "?" + params, {
      method: body ? "POST" : "GET", headers: { origin, "content-type": "application/json",
        "x-forwarded-user": login, "x-csrf-token": token }, body: JSON.stringify(body),
    }));
    const page = await response.json();
    assert.equal(response.status, status, "Unexpected workspace response on " + path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return page;
  };
  const save = async (text: string) => {
    const { token, document } = await call("document");
    return call("document", { sourceRevision, repin: false, requestId: randomUUID(), base: document.version, text }, token);
  };
  const page = () => call("assistant");
  const message = (p: any, prompt = "What is checked?", action = "ask", selection = roadDraft, start = 0) => ({
    base: p.base, version: p.version, prompt, action, start, end: start + selection.length, selection,
    lang: "en", requestId: randomUUID(),
  });
  const submit = (p: any, body: object = message(p), status = 200) => call("conversation", body, p.live.token, status);
  const control = (p: any, action: string, extra = {}, status = 200) => {
    const { requestId, reference } = p.live.pending;
    return submit(p, { action, requestId, reference, ...extra }, status);
  };
  const collect = (p: any, status = 200) => call("conversation",
    { action: "collect", requestId: p.live.pending.requestId }, p.live.token, status);
  const decide = (p: any, body: object, status = 200) => call("assistant",
    { base: p.base, version: p.version, requestId: randomUUID(), ...body }, p.token, status);
  return { call, page, save, message, submit, collect, decide, control };
}
