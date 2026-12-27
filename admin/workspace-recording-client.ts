// Shared HTTP checks for the isolated OFF recording hosts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { recordingPlan } from "../runner/workbench-recording.ts";
import { adminSecret } from "./main.ts";
import { historyScope, workLinks } from "./workspace-links.ts";

const origin = "https://factory.example.org";
export function recordingClient<Broker>(f: Awaited<ReturnType<typeof recordingPlan>>, pathName: string,
    broker: Broker, handler: (instance: Broker) => (req: Request) => Promise<Response>) {
  const { revision, source, cfg } = f;
  const { project } = f.facts.record;
  function link(id = project) {
    return workLinks(() => adminSecret(cfg)).linksFor([id], source.repo, source.type, source.number, source.sourceId,
      { generation: f.target.generation, repoId: source.repoId })[0].ref;
  }
  const ref = link();
  async function call(path = pathName, status = 200, options: {
    body?: unknown; token?: string; login?: string; ref?: string; host?: string; params?: string;
    broker?: Broker; method?: string;
  } = {}) {
    const who = options.login ?? "owner";
    const query = new URLSearchParams({ ref: options.ref ?? ref, revision, scope: historyScope(who, revision) });
    const response = await handler(options.broker ?? broker)(new Request(
      origin + "/workspace/" + path + "?" + query + (options.params ?? ""), {
        method: options.method ?? (options.body === undefined ? "GET" : "POST"),
        headers: { origin: options.host ?? origin, "x-forwarded-user": who, "content-type": "application/json",
          "x-csrf-token": options.token ?? "" }, body: JSON.stringify(options.body),
      }));
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result).slice(-600));
    assert.equal(response.headers.get("cache-control"), "no-store");
    if (status >= 400 && status !== 412) assert.deepEqual(Object.keys(result), ["error"]);
    return result;
  }
  const post = (page: any, body: unknown, status = 200) => call(pathName, status, { token: page.token, body });
  const save = async (text: string) => {
    const doc = await call("document");
    return call("document", 200, { token: doc.token, body: { requestId: randomUUID(), text,
      sourceRevision: doc.sourceRevision, base: doc.document.version, repin: false } });
  };
  return { call, post, link, save };
}
