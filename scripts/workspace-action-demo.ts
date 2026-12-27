// Isolated OFF demo. The optional recording happens once before serving.
import { createServer } from "node:http";
import { actionFixture } from "../runner/security-action-fixture.ts";
import { assistanceFixture } from "../runner/foss-assistance-fixture.ts";
import { recordingAgent } from "../runner/agent-calls.ts";
import { processLimits } from "../runner/agent-limits.ts";

if (import.meta.main) {
  const [port = "0", mode = "empty", extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !["empty", "recorded", "assistance"].includes(mode) || extra)
    throw Error("Expected [port] [empty|recorded|assistance]");
  const f = mode === "assistance" ? assistanceFixture() : await actionFixture();
  process.on("exit", f.cleanup);
  f.host.now = Date.now;
  if (mode === "recorded") {
    const cfg: import("../runner/config.ts").Config = f.cfg;
    cfg.agentExecution = { deployment: "test", target: "off-east", mandates: [] };
    const agent = recordingAgent(f.host, [{ key: "example-model", route: "model" }]);
    if (!agent.ready || (await agent.dispatch("example-model")).status !== "allow" ||
        agent.receipts().length !== 1 ||
        (await f.service.dispatch("other-model")).status !== "deny") throw Error("Recording failed");
  }
  const server = createServer(async (req, res) => {
    try {
      const address = server.address();
      if (!address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port)
        return res.writeHead(403).end();
      const origin = "http://" + req.headers.host;
      const url = new URL(req.url!, origin);
      if (url.origin !== origin ||
          (url.pathname !== "/workspace" && !url.pathname.startsWith("/workspace/")))
        return res.writeHead(404).end();
      const headers = new Headers({ "x-forwarded-user": "owner" });
      let body: string | undefined;
      if (req.method === "POST" && mode === "recorded" && url.pathname === "/workspace/limits" && req.headers.origin === origin) {
        headers.set("origin", "https://" + f.cfg.admin!.domain);
        headers.set("x-csrf-token", String(req.headers["x-csrf-token"] ?? ""));
        headers.set("content-type", String(req.headers["content-type"] ?? ""));
        body = "";
        for await (const chunk of req.setEncoding("utf8")) {
          body += chunk;
          if (body.length > 128) return res.writeHead(413).end();
        }
      } else if (req.method !== "GET") return res.writeHead(403).end();
      const response = await f.handle(new Request(url, { method: req.method, headers, body }));
      if (response.status === 202) processLimits(f.cfg); // Simulate the runner's next cycle.
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  server.listen(Number(port), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log("OFF #42 http://127.0.0.1:" + address.port + "/workspace?view=projects");
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
