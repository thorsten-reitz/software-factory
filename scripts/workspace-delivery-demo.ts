// Disposable OFF workspace. Only delivery plans can be changed. No runner,
// production map, GitHub access or operator surface is attached.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler } from "../admin/main.ts";
import { completeFixture } from "../admin/workspace-delivery-fixture.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import type { WorkspaceMap } from "../admin/workspace-map.ts";
import { activateWorkspace, previewWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { loadConfig } from "../runner/config.ts";

if (import.meta.main) {
  const [port = "0", role = "contributor", scenario = "normal", extra] = process.argv.slice(2);
  const roles = ["contributor", "owner", "auditor", "operator"];
  const scenarios = ["normal", "lost-response", "revoke", "unavailable"];
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !roles.includes(role) || !scenarios.includes(scenario) || extra)
    throw new Error("Expected [port] [" + roles.join("|") + "] [" + scenarios.join("|") + "]");

  const login = "demo-" + role;
  const root = mkdtempSync(join(tmpdir(), "sf-delivery-demo-"));
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({
    dataDir: root, language: "en", repos: ["off-demo/road-network"],
    admin: { domain: "demo.invalid", users: ["demo-operator"], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(file);
  const roads = "road-network";
  const draft: WorkspaceMap = {
    organisation: { id: "off", name: "OFF Demo", defaults: { language: "en", theme: "light" } },
    offerings: [{ id: "validation", name: "Validation" }, { id: "publishing", name: "Publishing" }],
    projects: [
      { id: roads, name: "OFF Road network", offerings: ["validation", "publishing"], primary: "validation", repositories: cfg.repos },
      { id: "independent", name: "Independent pilot", offerings: [], repositories: [] },
    ],
    memberships: [roads, "independent"].flatMap(project =>
      (["owner", "contributor", "auditor"] as const).map(role => ({ login: "demo-" + role, project, role }))),
  };
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "DEMO-1", "demo");
  const { revision } = publish();
  const generation = projectGenerations(cfg, revision).get(roads)!;
  const { delivery } = deliveryStore(root, roads, generation).save("demo-owner", revision, {
    requestId: randomUUID(), base: 0, name: "Road review pilot", kind: "outcome", owner: "demo-owner",
    target: "A reviewer can publish and check a road network.", reopen: false,
    criteria: [{ id: randomUUID(), text: "A reviewer confirms the route is connected.", human: true }],
  }, () => {});
  completeFixture(root, roads, generation, delivery.id);
  const handle = createHandler(() => cfg, undefined, async () => [], { read: async () => [], historical: async () => null });
  const plans = "/workspace/deliveries";
  let simulate = true;
  const server = createServer(async (req, res) => {
    try {
      const address = server.address();
      if (!address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port)
        return res.writeHead(403).end();
      const origin = "http://" + req.headers.host;
      const url = new URL(req.url!, origin);
      if (url.origin === origin && url.pathname === "/" && req.method === "GET")
        return res.writeHead(303, { location: "/workspace?view=projects" }).end();
      if (url.origin !== origin || (url.pathname !== "/workspace" && !url.pathname.startsWith("/workspace/")))
        return res.writeHead(404).end();
      const headers = new Headers({ "x-forwarded-user": login });
      let body: string | undefined;
      if (req.method === "POST") {
        if (url.pathname !== plans || req.headers.origin !== origin) return res.writeHead(403).end();
        headers.set("origin", "https://" + cfg.admin!.domain);
        headers.set("x-csrf-token", String(req.headers["x-csrf-token"] ?? ""));
        headers.set("content-type", String(req.headers["content-type"] ?? ""));
        body = "";
        for await (const chunk of req.setEncoding("utf8")) {
          body += chunk;
          if (body.length > 192 * 1024) return res.writeHead(413).end();
        }
      } else if (req.method !== "GET") return res.writeHead(403).end();
      const response = await handle(new Request(url, { method: req.method, headers, body }));
      if (simulate && response.ok && url.pathname === plans) {
        if ((scenario === "lost-response" && req.method === "POST") || scenario === "unavailable") {
          simulate = false;
          return res.writeHead(503).end();
        }
        if (scenario === "revoke" && url.searchParams.get("project") === roads && url.searchParams.has("id")) {
          simulate = false;
          draft.memberships = draft.memberships.filter(m => m.login !== login || m.project !== roads);
          publish();
        }
      }
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  server.listen(Number(port), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log("OFF deliveries (" + role + ", " + scenario + ") http://127.0.0.1:" + address.port + "/workspace?view=projects");
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
