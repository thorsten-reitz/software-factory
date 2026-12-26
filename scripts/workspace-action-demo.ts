// Isolated GET-only OFF demo. The optional recording happens once before serving.
import { createServer } from "node:http";
import { actionFixture } from "../runner/security-action-fixture.ts";

if (import.meta.main) {
  const [port = "0", mode = "empty", extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !["empty", "recorded"].includes(mode) || extra)
    throw Error("Expected [port] [empty|recorded]");
  const f = await actionFixture();
  process.on("exit", f.cleanup);
  f.host.now = Date.now;
  if (mode === "recorded" && (await f.service.dispatch("example-model")).status !== "allow")
    throw Error("Recording failed");
  const server = createServer(async (req, res) => {
    try {
      const address = server.address();
      if (!address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port)
        return res.writeHead(403).end();
      const origin = "http://" + req.headers.host;
      const url = new URL(req.url!, origin);
      if (req.method !== "GET" || url.origin !== origin ||
          (url.pathname !== "/workspace" && !url.pathname.startsWith("/workspace/")))
        return res.writeHead(404).end();
      const response = await f.handle(new Request(url, { headers: { "x-forwarded-user": "owner" } }));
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
