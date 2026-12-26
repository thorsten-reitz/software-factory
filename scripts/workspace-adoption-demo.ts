// Temporary, synthetic OFF installation. No real account, external service,
// enrolment, job or production policy source is used by this walkthrough.
import { createServer } from "node:http";
import { createHandler } from "../admin/main.ts";
import { adoption } from "../runner/security-adoption.ts";
import { a, b, adoptionFixture, disclosure } from "../runner/security-adoption-fixture.ts";
import { localPolicy } from "../runner/security-local.ts";

if (import.meta.main) {
  const [port = "0", login = "owner", scenario = "normal", extra] = process.argv.slice(2);
  const accounts = ["owner", "partial", "author", "auditor", "contributor"];
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !accounts.includes(login) ||
      !["normal", "lost-response", "experiment"].includes(scenario) || extra)
    throw new Error("Expected [port] [" + accounts.join("|") + "] [normal|lost-response|experiment]");

  const experiments = scenario === "experiment";
  const f = adoptionFixture(undefined, { experiments });
  process.on("exit", f.cleanup);
  const sample = experiments ? undefined : disclosure(await f.stage());
  const options = { samples: () => sample ? [sample] : [] };
  const host = adoption(f.load, options);
  if (experiments) {
    // Portal retains the normal decision. Its shared repository must wait
    // while both eligible experiments can use their own resources.
    await f.stage({ projects: [b] });
    await f.stage({ automatic: true, restricted: true });
    if (host.apply().activated !== 2) throw new Error("Automatic adoption failed");
  } else {
    // Seed the previous revision using the same independent project decisions.
    for (const project of [a, b]) {
      const { review } = host.review("owner", project, f.revision);
      if (!review) throw new Error("Missing initial review");
      host.decide("owner", project, f.revision, review, "approve");
      if (host.apply().activated !== 1) throw new Error("Initial adoption failed");
    }
    await f.stage({ restricted: true, compatibility: "v2" });
  }

  const policy = localPolicy(f.cfg);
  const handle = createHandler(f.load, undefined, async () => [], { read: async () => [], historical: async () => null },
    (scope, action, preview) => {
      const data = policy(scope, action, preview);
      return sample && scope.repo === sample.repo && action === sample.action
        ? { ...data, inputs: sample.inputs, evidence: sample.evidence } : data;
    }, options);

  let dropReply = scenario === "lost-response";
  const server = createServer(async (req, res) => {
    try {
      const address = server.address();
      if (!address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port)
        return res.writeHead(403).end();
      const origin = "http://" + req.headers.host;
      const url = new URL(req.url!, origin);
      if (url.origin !== origin || (url.pathname !== "/workspace" && !url.pathname.startsWith("/workspace/")))
        return res.writeHead(404).end();
      const headers = new Headers({ "x-forwarded-user": login });
      let body: string | undefined;
      if (req.method === "POST") {
        // The demo terminates its own loopback origin. Forward only a verified
        // same-origin decision, never user-supplied authentication headers.
        if (url.pathname !== "/workspace/adoption" || req.headers.origin !== origin)
          return res.writeHead(403).end();
        headers.set("origin", "https://" + f.cfg.admin!.domain);
        headers.set("x-csrf-token", String(req.headers["x-csrf-token"] ?? ""));
        headers.set("content-type", String(req.headers["content-type"] ?? ""));
        body = "";
        for await (const chunk of req.setEncoding("utf8")) {
          body += chunk;
          if (body.length > 24000) return res.writeHead(413).end();
        }
      } else if (req.method !== "GET") return res.writeHead(403).end();
      const response = await handle(new Request(url, { method: req.method, headers, body }));
      if (dropReply && req.method === "POST" && response.ok) {
        dropReply = false;
        return res.writeHead(503).end();
      }
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  // Simulate the host cycle independently of the workspace request.
  const timer = setInterval(() => host.apply(), 3000);
  server.listen(Number(port), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log("OFF adoption (" + login + ") http://127.0.0.1:" + address.port + "/workspace?view=projects");
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { clearInterval(timer); server.close(); });
}
