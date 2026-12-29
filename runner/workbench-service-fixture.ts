import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext } from "node:test";
import { adminSecret } from "../admin/main.ts";
import { historyScope, workLinks } from "../admin/workspace-links.ts";
import { loopbackKey } from "./anthropic-model.ts";
import { installedExample } from "./workbench-installed-fixture.ts";
import { installedModels } from "./workbench-registration.ts";
import { loopbackRegistration, syntheticMessages } from "./workbench-registration-fixture.ts";

const privateFile = (path: string, data: unknown) =>
  writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
const windows = process.platform === "win32";
const pipeName = () => "\\\\.\\pipe\\sf-test-" + randomUUID();

export async function installation(t: TestContext, exact = false) {
  const dir = mkdtempSync(join(tmpdir(), "sf-292-"));
  const credentials = join(dir, "credentials");
  mkdirSync(credentials, { mode: 0o700 });
  const key = join(credentials, "workbench-api-key");
  const file = join(dir, "models.json"), config = join(dir, "config.json");
  const path = windows ? pipeName() : join(dir, "host.sock");
  const pipe = windows ? pipeName() : "";
  const sends: Buffer[] = [];
  let reply = (body: Buffer, res: ServerResponse) => {
    res.writeHead(200, { "content-type": "text/event-stream" }).end(syntheticMessages(body));
  };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    sends.push(body);
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/messages");
    assert.equal(req.headers["x-api-key"], loopbackKey);
    reply(body, res);
  });
  if (pipe) server.listen(pipe);
  else server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = pipe ? 12345 : (server.address() as { port: number }).port;
  const children: ChildProcess[] = [], logs: string[] = [];
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    for (const child of children) if (child.exitCode === null && !child.signalCode) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    rmSync(dir, { recursive: true, force: true });
    assert.ok(!logs.join("").includes(loopbackKey));
  });
  const primary = loopbackRegistration(port);
  const other = loopbackRegistration(port, { deploymentId: "old", accountLabel: "Other account",
    members: ["owner"], model: "claude-haiku-4-5-20251001", settings: { maxOutputTokens: 1024 } });
  const setModels = (...models: object[]) => privateFile(file, models);
  setModels(primary, other);
  writeFileSync(key, loopbackKey, { mode: 0o600 });
  const registry = installedModels({ file, credentials, port });
  const { models } = registry();
  assert.equal(models.length, 2);
  const x = installedExample(t, models[0], [models[1]], exact ? { review: "exact" } : {});
  const { row, cfg, item, actor, binding: revision } = x;
  const configure = (options: object = {}) => privateFile(config, { ...cfg, ...options });
  configure();
  privateFile(join(dir, "profiles.json"), [x.profile]);
  const updateIssue = (sources: object[], incomplete = false) =>
    privateFile(join(dir, "current-issue.json"), { sources, incomplete });
  updateIssue([row]);
  const { repo, type, number, sourceId, repoId, project, generation } = item;
  const origin = "https://" + cfg.admin!.domain;
  const { ref } = workLinks(() => adminSecret(cfg)).linksFor([project], repo, type, number, sourceId, { generation, repoId })[0];

  async function start(role: string, competing = false) {
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP,
      ...(role === "assistant" && { CREDENTIALS_DIRECTORY: credentials }) };
    const child = fork(new URL("./workbench-service-process.ts", import.meta.url),
      [role, dir, path, String(port), pipe], { env, silent: true, execArgv: [] });
    children.push(child);
    for (const stream of [child.stdout!, child.stderr!])
      stream.on("data", data => logs.push(data.toString()));
    const next = () => new Promise<any>((resolve, reject) => {
      const done = () => { child.off("exit", fail); child.off("message", receive); };
      const fail = () => { done(); reject(Error("Child failed: " + role + " " + logs.join("").slice(-800))); };
      const receive = (msg: any) => { if (msg !== "draining") { done(); resolve(msg); } };
      child.on("message", receive).on("exit", fail);
    });
    if (competing) {
      assert.notEqual((await once(child, "exit"))[0], 0);
      assert.match(logs.join(""), /EADDRINUSE/);
      return;
    }
    assert.equal(await next(), "ready");
    return {
      async drain() {
        const ack = once(child, "message");
        child.send({ drain: true });
        assert.equal((await ack)[0], "draining");
      },
      async call(msg: object = {}) {
        const result = next();
        child.send(msg);
        return result;
      },
      async stop() {
        const exited = once(child, "exit");
        child.kill();
        await exited;
        if (role !== "runner" && !windows) rmSync(role === "assistant" ? path : path + ".reader", { force: true });
      },
    };
  }
  const runner = (await start("runner"))!;
  let admin = (await start("admin"))!;
  let assistant = (await start("assistant"))!;
  async function request(route: string, body?: object, token = "", offer?: string, expected = 200, login = actor,
      requestId?: string) {
    const params = new URLSearchParams({ ref, revision, scope: historyScope(login, revision) });
    if (requestId) params.set("requestId", requestId);
    const url = origin + "/workspace/" + route + "?" + params;
    const res = await admin.call({ url, row, init: {
      method: body ? "POST" : "GET", headers: { origin, "content-type": "application/json",
        "x-forwarded-user": login, "x-csrf-token": token, ...(offer && { "x-workbench-offer": offer }) },
      body: JSON.stringify(body),
    } });
    assert.equal(res.status, expected, route + " " + JSON.stringify(res.result?.error ?? res.status));
    return res.result;
  }
  const page = (login = actor) => request("assistant", undefined, "", undefined, 200, login);
  const ask = (p: any, prompt: string, index = 0, status = 200, id = p.live.offers?.[index]?.id, action = "ask") =>
    request("conversation", { version: p.version, base: p.base, requestId: randomUUID(), action, prompt,
      selection: x.text, lang: "en", start: 0, end: x.text.length }, p.live.token, id, status);
  const control = (p: any, action: string) => request("conversation", { action, requestId: p.live.pending.requestId,
    ...(action !== "collect" && { reference: p.live.pending.reference }) }, p.live.token);
  return { ...x, sends, path, port, credentials, request, ask, control, page, setModels, primary, other, configure, key, dir, logs,
    chat: () => assistant, status: () => admin.call(), runner, start, updateIssue, respond: (fn: typeof reply) => { reply = fn; },
    review: (review: string, refuse = false) => admin.call({ review, refuse, row }),
    accept: (review: string) => admin.call({ review, approve: true, row }),
    restartAdmin: async () => { await admin.stop(); admin = (await start("admin"))!; },
    restartAssistant: async () => { assistant = (await start("assistant"))!; } };
}
