// Test-only child process harness. The production services do not import it.
import assert from "node:assert/strict";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { serveIssueChecks } from "../admin/workspace-issue-check.ts";
import { loadConfig } from "./config.ts";
import { legacyIssueGate } from "./agent-gate.ts";
import { createHandler } from "../admin/main.ts";
import { installedQueue, assistantStatus } from "../admin/workspace-installed.ts";

const [role, directory, path, port, pipe] = process.argv.slice(2);
const load = () => loadConfig(join(directory, "config.json"));
type Receive = (message: any) => Promise<unknown>;
let respond: Receive;
if (role === "assistant") {
  // Windows sandbox: use the same HTTP parser, headers and body over a
  // private named pipe. Linux CI uses the adapter's actual loopback TCP.
  if (pipe) {
    const request = http.request;
    http.request = ((url: string, opts: http.RequestOptions, callback: any) => {
      assert.equal(url, "http://127.0.0.1:" + port + "/v1/messages");
      return request(url, { ...opts, socketPath: pipe }, callback);
    }) as typeof http.request;
    syncBuiltinESMExports();
  }
  const { assistantService, serveAssistant } = await import("./workbench-service.ts");
  const { installedModels } = await import("./workbench-registration.ts");
  assert.ok(Number(port) > 0);
  const models = installedModels({ file: join(directory, "models.json"), port: Number(port) });
  const service = assistantService({ load, models, profiles: join(directory, "profiles.json"), reader: path + ".reader" });
  const close = await serveAssistant(service, path, 600000);
  respond = async ({ drain }) => { if (drain) { service.drain(); return "draining"; } await service.tick(); return true; };
  process.on("disconnect", close);
} else {
  assert.equal(process.env.CREDENTIALS_DIRECTORY, undefined);
  assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
  if (role === "runner") {
    respond = async () => legacyIssueGate(load(), "off-demo/engine", 7, "ordinary-job");
  } else {
    assert.equal(role, "admin");
    const reader = await serveIssueChecks(load, path + ".reader",
      async () => JSON.parse(readFileSync(join(directory, "current-issue.json"), "utf8")));
    process.on("disconnect", () => reader.close());
    respond = async ({ url, init, row, review, refuse, approve }) => {
      if (review) {
        const req = new Request("https://factory.example.org/workspace/work", { headers: { "x-forwarded-user": review } });
        const desk = (await installedQueue(load, req, path)).reviews!;
        const [task] = desk.list(review, row.repo);
        if (!task) return null;
        const view = desk.detail(review, row.repo, task.issue, task.id)!;
        return refuse || approve ? desk.submit(review, row.repo, task.issue, task.id, view.reference!,
          approve ? "approve" : "refuse") : view;
      }
      if (!url) return assistantStatus(load(), path);
      const req = new Request(url, init);
      const handler = createHandler(load, undefined, async () => [], {
        ...await installedQueue(load, req, path),
        contributions: async (_, name) => ({ sources: name === row.repo ? [row] : [], incomplete: false }),
      });
      const res = await handler(req);
      return { status: res.status, result: await res.json() };
    };
  }
}
process.on("message", async msg => {
  try { process.send!(await respond(msg)); }
  catch { process.send!({ failed: true }); }
});
process.send!("ready");
