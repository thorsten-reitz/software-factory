// Disposable OFF workspace. Only plans, links, drafts, experiments, context and synthetic decisions can change. No runner,
// production map, GitHub access or operator surface is attached.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler } from "../admin/main.ts";
import { assessmentFixture, recordingAssessments } from "../admin/workspace-assessment-fixture.ts";
import type { ContributionSource } from "../admin/workspace-contribution-sources.ts";
import { completeFixture } from "../admin/workspace-delivery-fixture.ts";
import { deliveryStore } from "../admin/workspace-delivery-store.ts";
import { installedAssessments } from "../admin/workspace-evidence.ts";
import { recordingHandover } from "../admin/workspace-handover-fixture.ts";
import { sessionFixture } from "../admin/workspace-session-fixture.ts";
import type { WorkspaceMap } from "../admin/workspace-map.ts";
import { activateWorkspace, previewWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { loadConfig } from "../runner/config.ts";
import { fingerprint } from "../runner/security-action-storage.ts";

// R#7 and S#7 are distinct. S#7 is open only in the Workbench walkthrough.
const r = "off-demo/r", s = "off-demo/s";
function issue(repo: string, number: number, title: string, closed = false): ContributionSource {
  return {
    repo, number, title, type: "issue", repoId: "repo-" + repo.slice(-1),
    sourceId: "issue-" + repo.slice(-1) + "-" + number, sourceRevision: "2026-11-09T09:00:00.000Z",
    issueSince: "2026-01-01T00:00:00.000Z",
    ...(closed && { terminal: "closed" as const }),
  };
}

if (import.meta.main) {
  const [port = "0", role = "contributor", scenario = "normal", extra] = process.argv.slice(2);
  const roles = ["contributor", "owner", "auditor", "operator", "mixed"];
  const sessionScenarios = ["sessions", "revoke-sessions", "unavailable-sessions", "partial-sessions"];
  const evidenceScenarios = ["evidence", "stale-evidence", "empty-evidence", "wrong-evidence", "revoke-evidence", "unavailable-evidence"];
  const assessmentScenarios = ["assessment", "lost-decision", "stale-decision", "revoke-assessment", "unavailable-assessment",
    ...evidenceScenarios];
  const documentScenarios = ["workbench", "unavailable-document", "failed-document",
    "lost-document", "stale-document", "revoke-document"];
  const experimentScenarios = ["experiments", "lost-experiment", "revoke-experiment"];
  const contextScenarios = ["context", "stale-context", "revoke-context", "failed-context",
    "assistant", "revoke-assistant", "lost-assistant", ...experimentScenarios];
  const scenarios = ["normal", "lost-response", "revoke", "unavailable", "links", "lost-link", "revoke-shared",
    "handover", "revoke-handover", ...sessionScenarios, ...assessmentScenarios, ...documentScenarios, ...contextScenarios];
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !roles.includes(role) || !scenarios.includes(scenario) || extra)
    throw new Error("Expected [port] [" + roles.join("|") + "] [" + scenarios.join("|") + "]");

  const login = "demo-" + role;
  const installed = evidenceScenarios.includes(scenario);
  const assessing = assessmentScenarios.includes(scenario);
  const contextual = contextScenarios.includes(scenario);
  const experimenting = experimentScenarios.includes(scenario);
  const sessions = assessing || contextual || sessionScenarios.includes(scenario);
  const handover = sessions || scenario === "handover" || scenario === "revoke-handover";
  const workbench = contextual || documentScenarios.includes(scenario);
  const start = workbench ? "/workspace?view=work&project=road-network" : "/workspace?view=projects";
  const linking = handover || workbench || ["links", "lost-link", "revoke-shared"].includes(scenario);
  const sources = linking ? [
    issue(r, 4, "Validate geometry"), issue(r, 7, "Publish roads"), issue(s, 7, "Review topology", !workbench),
  ] : [];
  const pull: ContributionSource = {
    repo: s, repoId: "repo-s", sourceId: "pr-s-8", sourceRevision: "b".repeat(40),
    number: 8, type: "pr", title: "Repair topology",
  };
  if (installed) sources.push(pull);
  const root = mkdtempSync(join(tmpdir(), "sf-delivery-demo-"));
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({
    dataDir: root, language: "en", repos: linking ? [r, s] : ["off-demo/road-network"],
    ...(installed && { agentExecution: { deployment: "test", target: "off-evidence", mandates: [] } }),
    admin: { domain: "demo.invalid", users: ["demo-operator"], workspace: { enabled: true } },
  }));
  const cfg = loadConfig(file);
  const roads = "road-network", shared = "shared-pilot";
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
  if (linking) {
    draft.projects.push({ id: shared, name: "Shared pilot", offerings: [], repositories: [s] });
    draft.memberships.push(
      { project: shared, login: "demo-contributor", role: "contributor" },
      { project: shared, login: "demo-owner", role: "owner" },
      { project: shared, login: "demo-auditor", role: "auditor" },
      { project: roads, login: "demo-mixed", role: "contributor" },
      { project: shared, login: "demo-mixed", role: "auditor" },
    );
  }
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "DEMO-1", "demo");
  const { revision } = publish();
  const generation = projectGenerations(cfg, revision).get(roads)!;
  if (sessions) {
    const { store, retry } = sessionFixture(root, r, s);
    if (scenario === "partial-sessions")
      writeFileSync(join(store.path(retry.sessionId), "session.json"), JSON.stringify({ ...retry, schemaVersion: 99 }));
  }
  const recording = handover ? recordingHandover(roads, generation, shared, sources) : undefined;
  const store = deliveryStore(root, roads, generation);
  const example = assessing ? assessmentFixture(store, revision) : undefined;
  const evidence = example && recordingAssessments(root, roads, generation,
    example.release, example.goal, example.training, sources);
  let assessments = evidence?.provider;
  const batch = installed && example && evidence?.batches.get(example.release.id);
  if (batch && evidence) {
    // S#8 is held while the validation image from R#7 has reached staging.
    // Capture the complete expected inventory before simulating any outage.
    const gate = batch.requirements.find(r => r.id === "topology")!;
    const fact = batch.facts.find(f => f.requirement === gate.id)!;
    const { repo, repoId, sourceId, type, number } = pull;
    gate.subject.item = { repo, repoId, sourceId, type, number };
    fact.subject = structuredClone(gate.subject);
    fact.result = "failed";
    fact.record = fingerprint(["off-record", gate.id, fact.subject]);
    fact.evidence = fingerprint([fact.record, fact.observedAt, fact.result]);
    assessments = installedAssessments(() => cfg, () => ({ batches: evidence.batches, readers: [login] }));
    if (scenario === "empty-evidence") batch.facts = [];
    if (scenario === "wrong-evidence") batch.binding = fingerprint(["other plan revision", batch.binding]);
  }
  const delivery = example?.release ?? store.save("demo-owner", revision, {
    requestId: randomUUID(), base: 0, owner: "demo-owner", reopen: false,
    ...(linking ? { name: "Road service release", kind: "release", target: "v2.1.0" } :
      { name: "Road review pilot", kind: "outcome", target: "A reviewer can publish and check a road network." }),
    criteria: [{ id: randomUUID(), text: "A reviewer confirms the route is connected.", human: true }],
  }, () => {}).delivery;
  if (!linking) completeFixture(root, roads, generation, delivery.id);
  const open = (repo: string) => sources.filter(f => f.repo === repo && !f.terminal);
  const publication = contextual ? structuredClone(sources.find(f => f.repo === r && f.number === 7)) : undefined;
  const handle = createHandler(() => cfg, undefined,
    async (_, repo) => open(repo).map(f => ({ number: f.number, clarification: false })), {
      handovers: recording?.provider,
      assessments,
      // This is a read-only recording of a single authorised experiment.
      experiments: contextual && !experimenting ? target => {
        if (!publication || target.login !== login || target.project !== roads || target.generation !== generation ||
            target.repo !== publication.repo || target.repoId !== publication.repoId || target.type !== publication.type ||
            target.number !== publication.number || target.sourceId !== publication.sourceId ||
            target.sourceRevision !== publication.sourceRevision ||
            !draft.memberships.some(m => m.project === roads && m.login === target.login)) return [];
        return [{ id: "off-signs-v1", label: "Compare road signs", summary: "Test road signs under low visibility." }];
      } : undefined,
      contributions: async (_, repo, numbers) => ({
        sources: sources.filter(f => f.repo === repo && (!numbers || numbers.includes(f.number))), incomplete: false,
      }),
      read: async (_, repo) => open(repo).map(f => ({ ...f, stage: "review", assignment: [],
        ...(f.type === "pr" ? { since: "2026-11-09T09:00:00.000Z", requested: true, factoryIssue: 7 } : { since: f.sourceRevision }),
      })),
      historical: async (_, repo, type, number) => {
        const f = sources.find(f => f.repo === repo && f.type === type && f.number === number && f.terminal);
        return f ? { ...f, assignment: null, since: f.sourceRevision } : null;
      },
    });
  const plans = "/workspace/deliveries", links = "/workspace/contributions", assessment = "/workspace/delivery-assessment";
  // Populate read-only examples through the same service used by an editor.
  // This is fixture setup before the browser connects. The HTTP adapter
  // below binds each listener to one fixed identity.
  if (linking && (workbench || sessions || role === "auditor" || role === "mixed" ||
      scenario === "revoke-shared" || scenario === "revoke-handover")) {
    const path = "https://demo.invalid" + links + "?revision=" + revision + "&project=" + roads + "&delivery=" + delivery.id;
    const headers = { "x-forwarded-user": "demo-owner" };
    async function link(repo: string, specification: boolean, number = 7) {
      const search = await handle(new Request(path + (specification ? "&q=check" : "&q=" + number), { headers }));
      const { token, items, specifications, planRevision } = await search.json();
      const item = (specification ? specifications : items)?.find((i: { repo: string; sourceRevision: string }) =>
        i.repo === repo && (!specification || i.sourceRevision === "v1"));
      if (!item) throw new Error("Demo source unavailable");
      const response = await handle(new Request(path, {
        method: "POST", headers: { ...headers, origin: "https://demo.invalid", "x-csrf-token": token, "content-type": "application/json" },
        body: JSON.stringify({ requestId: randomUUID(), planRevision, ref: item.ref,
          sourceRevision: item.sourceRevision, base: item.version, action: "link" }),
      }));
      if (!response.ok) throw new Error("Demo link unavailable");
    }
    for (const repo of [r, s]) await link(repo, handover);
    if (sessions) await link(r, false); // R#7 also contributes directly.
    if (installed) await link(s, false, pull.number);
  }
  let simulate = true;
  const serve = (actor: string) => createServer(async (req, res) => {
    try {
      if (!req.socket.localPort || req.headers.host !== "127.0.0.1:" + req.socket.localPort)
        return res.writeHead(403).end();
      const origin = "http://" + req.headers.host;
      const url = new URL(req.url!, origin);
      if (url.origin === origin && url.pathname === "/" && req.method === "GET")
        return res.writeHead(303, { location: start }).end();
      if (url.origin !== origin || (url.pathname !== "/workspace" && !url.pathname.startsWith("/workspace/")))
        return res.writeHead(404).end();
      const isDocument = workbench && url.pathname === "/workspace/document";
      const isContext = workbench && url.pathname === "/workspace/context";
      const isAssistant = workbench && url.pathname === "/workspace/assistant";
      const isExperiment = experimenting && url.pathname === "/workspace/experiment";
      const headers = new Headers({ "x-forwarded-user": actor });
      let body: string | undefined;
      if (req.method === "POST") {
        if ((url.pathname !== plans && url.pathname !== links && !(example && url.pathname === assessment) &&
            !isDocument && !isContext && !isAssistant && !isExperiment) ||
            (experimenting && !isDocument && !isContext && !isExperiment) ||
            req.headers.origin !== origin) return res.writeHead(403).end();
        headers.set("origin", "https://" + cfg.admin!.domain);
        headers.set("x-csrf-token", String(req.headers["x-csrf-token"] ?? ""));
        headers.set("content-type", String(req.headers["content-type"] ?? ""));
        const limit = isDocument || isExperiment ? 6 * 256 * 1024 + 4096 : 192 * 1024;
        body = "";
        for await (const chunk of req.setEncoding("utf8")) {
          body += chunk;
          if (body.length > limit) return res.writeHead(413).end();
        }
      } else if (req.method !== "GET") return res.writeHead(403).end();
      if (simulate && isDocument) {
        if (scenario === "unavailable-document" || (scenario === "failed-document" && req.method === "POST")) {
          simulate = false;
          return res.writeHead(503).end();
        }
        if (scenario === "stale-document" && req.method === "POST") {
          simulate = false;
          sources.find(f => f.repo === r && f.number === 7)!.sourceRevision = "2026-11-10T09:00:00.000Z";
        }
      }
      if (simulate && example && scenario === "stale-decision" && url.pathname === assessment && req.method === "POST") {
        simulate = false;
        const { id, owner, kind, name, criteria, revision: base } = example.goal;
        store.save("demo-owner", revision, {
          requestId: randomUUID(), id, owner, kind, name, criteria, base, reopen: false,
          target: "A reviewer can publish two road networks.",
        }, () => {});
      }
      if (simulate && scenario === "stale-evidence" && url.pathname === "/workspace/work" && url.searchParams.has("ref")) {
        simulate = false;
        pull.sourceRevision = "c".repeat(40);
      }
      const outage = simulate && scenario === "unavailable-evidence" && url.pathname === assessment;
      if (outage) evidence!.batches.delete(delivery.id);
      const response = await handle(new Request(url, { method: req.method, headers, body }));
      if (outage && batch) {
        simulate = false;
        evidence!.batches.set(delivery.id, batch);
      }
      if (simulate && response.ok) {
        const history = url.pathname === "/workspace/delivery-sessions";
        const change = isContext && body ? JSON.parse(body).action : undefined;
        const experiment = isExperiment && body ? JSON.parse(body).action : undefined;
        if (scenario === "stale-context" && change === "pin") {
          simulate = false;
          sources.find(f => f.repo === r && f.number === 4)!.sourceRevision = "2026-11-10T09:00:00.000Z";
        }
        if ((history && scenario === "unavailable-sessions") || (url.pathname === assessment &&
            (scenario === "unavailable-assessment" || (scenario === "lost-decision" && req.method === "POST"))) ||
            (change === "notes" && scenario === "failed-context") ||
            (experiment === "promote" && scenario === "lost-experiment") ||
            (isAssistant && scenario === "lost-assistant" && body && JSON.parse(body).action === "accept") ||
            (url.pathname === links && scenario === "lost-link" && req.method === "POST") ||
            (isDocument && scenario === "lost-document" && req.method === "POST")) {
          simulate = false;
          return res.writeHead(503).end();
        }
        // The broad result is already in flight when the shared grant goes away.
        const revokeLinks = (scenario === "revoke-shared" || scenario === "revoke-handover") &&
          url.pathname === links && url.searchParams.has("delivery");
        if (revokeLinks || (history && scenario === "revoke-sessions" && url.searchParams.has("session")) ||
            (url.pathname === assessment && (scenario === "revoke-assessment" || scenario === "revoke-evidence")) ||
            (change === "pin" && scenario === "revoke-context") ||
            (experiment === "edit" && scenario === "revoke-experiment") ||
            (isAssistant && scenario === "revoke-assistant" && req.method === "POST") ||
            (isDocument && scenario === "revoke-document" && req.method === "POST")) {
          simulate = false;
          draft.memberships = draft.memberships.filter(m => m.login !== login || m.project !== shared);
          publish();
        }
      }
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
  // Exercise privacy and competing edits against the same data directory.
  // The second identity has its own loopback origin and CSRF protection.
  const rolesToServe = scenario === "experiments" && role === "contributor" ? [role, "owner"] : [role];
  const servers = rolesToServe.map(name => serve("demo-" + name));
  const addresses = await Promise.all(servers.map((server, i) => new Promise<string>(resolve => {
    server.listen(i ? 0 : Number(port), "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Demo unavailable");
      resolve("OFF deliveries (" + rolesToServe[i] + ", " + scenario + ") http://127.0.0.1:" + address.port + start);
    });
  })));
  console.log(addresses.join("\n"));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
    for (const server of servers) server.close();
  });
}
