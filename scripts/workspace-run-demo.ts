// Private loopback OFF walkthrough. Each port has a fixed demo identity.
// Only the runner loop can consume a request or process a tool review.
import { createServer } from "node:http";
import { workbenchExecution } from "../runner/workbench-execution.ts";
import { recordingPlan, reviewTool, workbenchHandler } from "../runner/workbench-recording.ts";

export function demoOptions(modes: string[]) {
  const [port = "0", mode = "normal", extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !modes.includes(mode) || extra !== undefined)
    throw Error("Expected [port] [" + modes.join("|") + "]");
  return { port: Number(port), mode };
}

if (import.meta.main) {
  const { port, mode } = demoOptions(["normal", "slow", "denied", "changed", "lost", "review"]);
  const f = await recordingPlan();
  process.once("exit", f.cleanup);
  if (mode === "denied") f.records[0].resourceAccess = false;
  if (mode === "slow") f.host.recorded = async (claim, signal) => {
    f.claims.push(claim);
    if (f.claims.length !== 2) return;
    // The tool reached the receiver. Stopping cannot attest its outcome.
    if (!signal.aborted) await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true }));
    throw Error("Recording reply lost");
  };
  const broker = workbenchExecution(f.host, f.key, f.target);
  await serveWorkbench({
    port, mode, domain: f.cfg.admin!.domain, endpoint: "/workspace/run", handle: workbenchHandler(f, broker),
    async step() {
      await broker.tick();
      if (f.claims.length === 1) {
        if (mode === "changed") f.records[1].resourceAccess = false;
        else if (mode === "review") broker.runner.reviews(f.key)?.process();
        else reviewTool(f, broker.runner);
      }
    },
  });
}

// Both synthetic walkthroughs keep the scheduler independent of HTTP.
type Walkthrough = {
  port: number; mode: string; domain: string; endpoint: "/workspace/run" | "/workspace/continuation" | "/workspace/conversation";
  handle: (request: Request) => Promise<Response>; step: () => Promise<void>;
};

export function workbenchServer(login: "owner" | "author", { domain, endpoint, handle, mode }: Omit<Walkthrough, "port" | "step">) {
  let loseReply = mode === "lost";
  const writes = login === "author" ? ["/workspace/review"] :
    ["/workspace/document", "/workspace/context", "/workspace/assistant", endpoint];
  if (login === "owner" && endpoint === "/workspace/run") writes.push("/workspace/stop");
  return workspaceServer(login, domain, writes, async request => {
    const response = await handle(request);
    if (loseReply && request.method === "POST" && new URL(request.url).pathname === endpoint && response.ok) {
      loseReply = false;
      return new Response(null, { status: 503 });
    }
    return response;
  });
}

// Synthetic walkthroughs only. Admission, login and the POST allowlist
// belong to the local test server, never to the incoming request.
export function workspaceServer(login: string, domain: string, writes: string[], handle: Walkthrough["handle"]) {
  const server = createServer(async (req, res) => {
    try {
      const address = server.address();
      if (!address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port)
        return res.writeHead(403).end();
      const origin = "http://" + req.headers.host, url = new URL(req.url!, origin);
      if (url.origin !== origin || (url.pathname !== "/workspace" && !url.pathname.startsWith("/workspace/")))
        return res.writeHead(404).end();
      const headers = new Headers({ "x-forwarded-user": login });
      let body: string | undefined;
      if (req.method === "POST") {
        if (!writes.includes(url.pathname) || req.headers.origin !== origin) return res.writeHead(403).end();
        headers.set("origin", "https://" + domain);
        headers.set("x-csrf-token", String(req.headers["x-csrf-token"] ?? ""));
        if (url.pathname === "/workspace/conversation" && req.headers["x-workbench-offer"] !== undefined)
          headers.set("x-workbench-offer", String(req.headers["x-workbench-offer"]));
        headers.set("content-type", String(req.headers["content-type"] ?? ""));
        const limit = url.pathname === "/workspace/document" ? 6 * 256 * 1024 + 1024 : 192 * 1024;
        body = "";
        for await (const chunk of req.setEncoding("utf8")) {
          body += chunk;
          if (body.length > limit) return res.writeHead(413).end();
        }
      } else if (req.method !== "GET") return res.writeHead(403).end();
      const response = await handle(new Request(url, { method: req.method, headers, body }));
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  return server;
}

export async function serveWorkbench(options: Walkthrough) {
  const { port, mode, step } = options;
  let closing = false;
  async function cycle() {
    await step();
    if (!closing) setTimeout(cycle, 250).unref();
  }

  function serve(login: "owner" | "author", port: number) {
    const server = workbenchServer(login, options);
    return server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address !== "string")
        console.log("OFF #42 " + login + " http://127.0.0.1:" + address.port + "/workspace?view=work&project=off-engine");
    });
  }
  const servers = [serve("owner", port)];
  if (mode === "review") servers.push(serve("author", 0));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
    closing = true;
    for (const server of servers) server.close();
  });
  await cycle();
}
