// Local, read-only OFF walkthrough. Use Node 24 and the URL printed on startup.
// node scripts/workspace-security-demo.ts [port] [scenario] [role]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler } from "../admin/main.ts";
import type { WorkspaceMap } from "../admin/workspace-map.ts";
import type { QueueSources } from "../admin/workspace-queue.ts";
import { activateWorkspace, previewWorkspace } from "../admin/workspace-store.ts";
import { loadConfig } from "../runner/config.ts";
import type { Catalogue } from "../runner/security-catalogue.ts";
import type { Evidence } from "../runner/security-evidence.ts";
import type { PolicyInputs, PolicyScope, ProjectRevision } from "../runner/security-policy.ts";

const scenarios = ["active", "pending", "conflict", "deadline", "expired", "withdrawn", "retry", "missing",
  "stale", "revoke", "off", "foss"];
const roles = ["contributor", "owner", "auditor", "operator", "partial"];
const repo = "off-demo/off-engine";
const issueDate = "2026-12-10T15:00:00.000Z";
const head = "fc1ef17324".repeat(4);
const pin = (id: string) => ({ id, revision: 1 });
const queue: QueueSources = {
  read: async () => [
    { type: "issue", number: 41, title: "Choose a road network for the test run", stage: "question",
      assignment: ["demo-contributor"], since: issueDate, sourceId: "issue-41", sourceRevision: issueDate },
    { type: "pr", number: 42, title: "Check connectivity across road segments", requested: true,
      assignment: ["demo-owner"], since: issueDate, sourceId: "pr-42", sourceRevision: head },
  ],
  historical: async () => null,
  clarification: async () => ({
    sourceId: "issue-41", sourceRevision: issueDate, comment: "https://github.com/" + repo + "/issues/41#issuecomment-1",
    text: "Which network should the test cover?",
    details: { visibility: "PUBLIC", repoId: "demo", fingerprint: "b".repeat(64),
      options: ["Urban roads", "Rural roads"], recommend: 1 },
  }),
};

function example(scenario: string, started: number) {
  // As in #164, only the synthetic host supplies simulated adoption and evidence.
  const doc: Catalogue = JSON.parse(readFileSync(new URL(
    "../runner/security-catalogue/open-source.example.json", import.meta.url), "utf8"));
  doc.usage = "proposal";
  if (scenario === "conflict") doc.measures[0].rule.parameters!.allowedProviders!.push("second-provider");
  return (scope: PolicyScope, preview: boolean): PolicyInputs => {
    const now = Date.now();
    if (scenario === "missing" || scenario === "off" || scenario === "foss") return { now };
    const inputs = {
      provider: "example-assistant", destination: "example-review-space", audience: "reviewers",
      sourceRevision: scope.workItem?.startsWith("issue:") ? issueDate : head, payloadDigest: "c".repeat(64),
      artefactDigest: "d".repeat(64), changeVerification: "ci", resource: "grants", grantRevision: "demo-1",
    };
    const revisions: ProjectRevision[] = scope.projects.map(({ id, offerings }) => {
      const current = !preview && !(scenario === "pending" && id === "portal");
      const limit = pin("LIMIT-" + id);
      const provider = scenario === "conflict" && id === "portal" ? "second-provider" : "example-assistant";
      return {
        project: id, revision: (preview ? "2" : "1").repeat(40), source: "demo", bindingRevision: scope.revision,
        ismsApproved: true, ownerApproved: current, active: current,
        effectiveAt: started - 86_400_000, expiresAt: started + 86_400_000,
        catalogues: [doc],
        display: [{
          measure: pin("TOM-TRANSFER"),
          en: "Review the road network excerpt before sharing",
          de: "Ausschnitt des Straßennetzes vor der Weitergabe prüfen",
        }],
        plan: {
          profiles: [{ ...limit, name: "Demo", description: "Synthetic provider restriction", requires: [],
            measures: [{ ...pin("TOM-TRANSFER"), narrow: { allowedProviders: [provider] } }] }],
          organisation: { id: scope.organisation, profiles: [] },
          offerings: offerings.map(id => ({ id, profiles: [] })),
          projects: [{ id, offerings, ownerRef: "project.owner", profiles: [pin("OPEN-SOURCE"), limit],
            workItems: scope.workItem ? [{ id: scope.workItem, profiles: [] }] : [] }],
        },
      };
    });
    const evidence: Evidence[] = revisions.flatMap(row => doc.measures
      .filter(m => m.action === "send" || m.action === "verify-change")
      .map(m => ({
        kind: m.rule.type, source: m.verification.evidenceSource, result: "passed" as const, measure: pin(m.id),
        project: row.project, repo, workItem: scope.workItem, bindingRevision: scope.revision, inputs,
        projectRevision: row.revision, at: started - (scenario === "stale" && m.action === "send" ? 3_660_000 : 60_000),
        ...(m.action === "send" && { reviewer: "demo-owner" }),
      })));
    const notices: PolicyInputs["notices"] = [];
    if (scenario === "withdrawn") notices.push({
      project: "off-engine", action: "send", type: "withdraw", revision: "1".repeat(40), effectiveAt: started,
    });
    if (scenario === "deadline" || scenario === "expired") notices.push({
      project: "off-engine", action: "send", type: "require", revision: "2".repeat(40),
      effectiveAt: started + (scenario === "deadline" ? 60_000 : -60_000),
    });
    return { now, inputs, revisions, notices, evidence, author: "demo-contributor" };
  };
}

function demo(root: string, scenario: string, role: string) {
  const config = join(root, "config.json");
  writeFileSync(config, JSON.stringify({
    dataDir: root, language: "en", repos: [repo], allowedUsers: ["demo-owner", "demo-contributor"],
    admin: { domain: "demo.invalid", users: ["demo-operator"], workspace: { enabled: true } },
    securityProfiles: { mode: scenario === "off" || scenario === "foss" ? scenario : "managed" },
  }));
  const cfg = loadConfig(config);
  const shared = scenario === "pending" || scenario === "conflict" || role === "partial";
  const projects = [{ id: "off-engine", name: "OFF Engine · Demo" }];
  if (shared) projects.push({ id: "portal", name: "OFF Portal · Demo" });
  const draft: WorkspaceMap = {
    organisation: { id: "example", name: "Demo", defaults: { language: "en", theme: "light" } },
    offerings: [{ id: "off", name: "Open Fitness Framework" }],
    projects: projects.map(p => ({ ...p, offerings: ["off"], repositories: [repo] })),
    memberships: projects.flatMap(({ id }) => (["owner", "contributor", "auditor"] as const)
      .map(role => ({ login: "demo-" + role, project: id, role }))),
  };
  draft.memberships.push({ login: "demo-partial", project: "off-engine", role: "contributor" });
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "DEMO-1", "demo");
  publish();
  const policy = example(scenario, Date.now());
  let reads = 0;
  const handle = createHandler(() => cfg, undefined, async () => [{ number: 41, clarification: true }], queue,
    (scope, _action, preview) => {
      if (scenario === "retry" && reads === 1) throw new Error("Simulated interruption");
      return policy(scope, preview);
    });
  const login = "demo-" + role;
  return async (url: URL) => {
    if (url.pathname === "/workspace/security" && ++reads === 2 && scenario === "revoke") {
      draft.memberships = draft.memberships.filter(m => m.login !== login);
      publish();
    }
    return handle(new Request(url, { headers: { "x-forwarded-user": login } }));
  };
}

if (import.meta.main) {
  const [port = "0", scenario = "active", role = "contributor", extra] = process.argv.slice(2);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || !scenarios.includes(scenario) || !roles.includes(role) || extra)
    throw new Error("Expected [port] [" + scenarios.join("|") + "] [" + roles.join("|") + "]");
  const root = mkdtempSync(join(tmpdir(), "sf-security-demo-"));
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  const serve = demo(root, scenario, role);
  const server = createServer(async (req, res) => {
    try {
      const address = server.address();
      if (!address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port ||
          req.method !== "GET") return res.writeHead(403).end();
      const origin = "http://" + req.headers.host;
      const url = new URL(req.url!, origin);
      if (url.origin === origin && url.pathname === "/") return res.writeHead(303, { location: "/workspace" }).end();
      // No console, POSTs, runner or upstream requests, even in the operator scenario.
      if (url.origin !== origin || (url.pathname !== "/workspace" && !url.pathname.startsWith("/workspace/")))
        return res.writeHead(404).end();
      const result = await serve(url);
      res.writeHead(result.status, Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
    } catch { res.writeHead(500).end(); }
  });
  server.listen(Number(port), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log("OFF demo (" + scenario + ", " + role + ") http://127.0.0.1:" + address.port + "/workspace");
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}
