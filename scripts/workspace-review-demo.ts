// A private loopback OFF host. One proposed disclosure, no live transport.
import { createServer } from "node:http";
import { reviewFixture } from "../runner/action-review-fixture.ts";

if (import.meta.main) {
  const [port = "0", mode, extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || mode && mode !== "lost-response" || extra)
    throw Error("Expected [port] [lost-response]");
  const f = await reviewFixture();
  process.on("exit", f.cleanup);
  let loseReply = mode === "lost-response";
  const server = createServer(async (req, res) => {
    try {
      const address = server.address();
      if (!address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port)
        return res.writeHead(403).end();
      const origin = "http://" + req.headers.host, url = new URL(req.url!, origin);
      if (url.origin !== origin || (url.pathname !== "/workspace" && !url.pathname.startsWith("/workspace/")))
        return res.writeHead(404).end();
      const headers = new Headers({ "x-forwarded-user": "owner" });
      let body: string | undefined;
      if (req.method === "POST" && url.pathname === "/workspace/review" && req.headers.origin === origin) {
        headers.set("origin", "https://" + f.cfg.admin!.domain);
        headers.set("x-csrf-token", String(req.headers["x-csrf-token"] ?? ""));
        headers.set("content-type", String(req.headers["content-type"] ?? ""));
        body = "";
        for await (const chunk of req.setEncoding("utf8")) {
          body += chunk;
          if (body.length > 64) return res.writeHead(413).end();
        }
      } else if (req.method !== "GET") return res.writeHead(403).end();
      const response = await f.handle(new Request(url, { method: req.method, headers, body }));
      if (response.status === 202) {
        f.process(); // Isolated runner cycle. Never dispatch from a browser request.
        if (loseReply) { loseReply = false; return res.destroy(); }
      }
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  server.listen(Number(port), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log("OFF #42 http://127.0.0.1:" + address.port + "/workspace?view=work&project=off-engine");
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
