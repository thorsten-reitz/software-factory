// Isolated OFF host for tests and the loopback walkthrough. Only the importer
// receives the synthetic publisher's signed, in-memory releases.
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { WorkspaceMap } from "../admin/workspace-map.ts";
import { activateWorkspace, activeWorkspace, previewWorkspace } from "../admin/workspace-store.ts";
import { loadConfig } from "./config.ts";
import { initializeHistory, witnessPath } from "./action-history.ts";
import { refreshSource } from "./security-cache.ts";
import { canonicalJSON, type Catalogue } from "./security-catalogue.ts";
import type { Plan } from "./security-catalogue/composition.ts";
import type { ImpactSample } from "./security-impact.ts";
import { digest, type Statement } from "./security-manifest.ts";
import type { Coverage } from "./security-payload.ts";

export const a = "off-engine", b = "off-portal", c = "unrelated";
export const repo = "off-demo/shared", ra = "off-demo/engine", rb = "off-demo/portal", rc = "public-demo/unrelated";
const pin = (n: number) => ({ tag: "v" + n + ".0.0", commit: n.toString(16).padStart(40, "0") });
type Options = {
  automatic?: boolean; ruleRevision?: number; workItem?: string;
  allowedData?: NonNullable<Coverage["experimentRule"]>["allowedData"];
  restricted?: boolean; compatibility?: string; projects?: string[]; baselineRevision?: number;
  effectiveAt?: number; expiresAt?: number; author?: string; reviewer?: string;
  notices?: Statement["notices"]; noticeOnly?: boolean;
};

export function adoptionFixture(t?: TestContext, { experiments = false, allowedModels }: {
  experiments?: boolean; allowedModels?: string[];
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "sf-adoption-"));
  const cleanup = () => {
    rmSync(root, { recursive: true, force: true });
    rmSync(witnessPath(cfg), { recursive: true, force: true });
  };
  t?.after(cleanup);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const source = {
    repo: "fictional/distribution", repoId: 33, anchor: pin(1), issuer: "publisher", audience: "demo",
    ...(experiments ? { experimentOrganisation: "example", projects: [b], allowAuthorSignoff: [b] }
      : { projects: [a, b], allowAuthorSignoff: [a, b] }),
    publicKey: publicKey.export({ format: "pem", type: "spki" }),
    app: { appId: 11, installationId: 22, slug: "reader", keyRef: "fictional-reader" },
  };
  const path = join(root, "config.json");
  writeFileSync(path, JSON.stringify({
    dataDir: root, language: "en", repos: [ra, rb, repo, rc], policySources: { service: source },
    admin: { domain: "factory.example.org", users: ["operator"], workspace: { enabled: true } },
    securityProfiles: { mode: "foss", requiredSources: { "off-demo": "service" } },
  }));
  const load = () => loadConfig(path);
  const cfg = load();
  initializeHistory(cfg);
  const draft: WorkspaceMap = {
    organisation: { id: "example", name: "Demo", defaults: { language: "en", theme: "light" } },
    offerings: [{ id: "off", name: "Open Fitness Framework" }, { id: "roads", name: "Road networks" }],
    projects: [
      { id: a, name: "OFF Engine", offerings: ["off", "roads"], primary: "off", repositories: [ra, repo] },
      { id: b, name: "OFF Portal", offerings: ["off", "roads"], primary: "off", repositories: [rb, repo] },
      { id: c, name: "Independent example", offerings: [], repositories: [rc] },
    ],
    memberships: [a, b].flatMap(project => [
      { project, role: "owner", login: "owner" }, { project, role: "owner", login: "author" },
      { project, role: "auditor", login: "auditor" }, { project, role: "contributor", login: "contributor" },
    ]),
  };
  draft.memberships.push({ login: "partial", project: a, role: "owner" }, { login: "owner", project: c, role: "owner" });
  if (experiments) {
    for (const project of draft.projects.filter(p => p.id === a || p.id === c)) {
      project.policyFacts = {
        kind: "experiment", data: "internal", customerObligations: false, production: false, requiresProfile: false,
      };
    }
  }
  const publish = () => activateWorkspace(cfg, { draft }, previewWorkspace(cfg, { draft }).approval, "TEST-1", "demo").revision;
  const revision = publish();
  const bindings = () => activeWorkspace(cfg);
  const clock = { now: Date.now() - 1000 };
  const now = () => clock.now;

  const doc: Catalogue = JSON.parse(readFileSync(new URL("./security-catalogue/open-source.example.json", import.meta.url), "utf8"));
  doc.usage = "proposal";
  doc.measures[0].purpose = "private-purpose";
  if (allowedModels) doc.measures[0].rule.parameters!.allowedModels = [...allowedModels];
  if (experiments) {
    for (const { applicability } of doc.measures) {
      if (!applicability.levels.includes("organisation")) applicability.levels.push("organisation");
    }
  }
  const limit = { id: "PRIVATE-ROAD-RULE", revision: 1 };
  const transfer = { id: "TOM-TRANSFER", revision: 1 };
  let previous: Statement | undefined, number = 0;
  async function stage(opts: Options = {}) {
    const { map, revision: bindingRevision } = bindings();
    const projects = opts.automatic ? [] : opts.projects ?? source.projects;
    const targets = map.projects.filter(p => projects.includes(p.id))
      .map(({ id, repositories, offerings }) => ({ project: id, repositories, offerings }));
    const baseline = { id: "BASE", revision: opts.baselineRevision ?? 1 };
    const offerings = opts.automatic ? map.offerings.map(o => o.id) : [...new Set(targets.flatMap(t => t.offerings))];
    const plan: Plan = {
      organisation: { id: map.organisation.id, profiles: [baseline] },
      profiles: [
        { ...baseline, name: "Base", description: "Test", requires: [], measures: experiments ? doc.profile.measures : [transfer] },
        { ...limit, name: "Private", description: "Test", requires: [], measures: [
          { ...transfer, narrow: { allowedDestinations: ["example-review-space"], maxApprovalMinutes: 30 } },
        ] },
      ],
      offerings: offerings.map(id => ({
        id, profiles: opts.restricted && id === "roads" ? [limit] : [],
      })),
      projects: targets.map(({ project: id, offerings }) => ({
        id, ownerRef: "project.owner", offerings, profiles: [{ id: "OPEN-SOURCE", revision: 1 }],
        workItems: opts.workItem ? [{ id: opts.workItem, profiles: [] }] : [],
      })),
    };
    const { profiles, organisation } = plan;
    const workItems = opts.workItem ? [{ id: opts.workItem, profiles: [limit] }] : [];
    const bytes = Buffer.from(JSON.stringify(opts.automatic
      ? { format: "factory-policy/v2", catalogues: [doc], plan: { profiles, organisation, offerings: plan.offerings, workItems } }
      : { format: "factory-policy/v1", catalogues: [doc], plan }));
    const coverage: Coverage = {
      mandatoryBaseline: baseline, compatibility: opts.compatibility ?? "v1", targets,
      ...(opts.automatic ? { experimentRule: {
        id: "internal", revision: opts.ruleRevision ?? 1, organisation: map.organisation.id,
        allowedData: opts.allowedData ?? ["internal", "synthetic", "public"],
      } } : { bindingRevision }),
    };
    const expiresAt = opts.expiresAt ?? now() + 86_400_000;
    const statement: Statement = {
      ...pin(++number), format: opts.automatic ? "factory-policy-release/v2" : "factory-policy-release/v1",
      source: "service", issuer: source.issuer,
      audience: source.audience, repo: source.repo, repoId: source.repoId, issuedAt: now(), notices: opts.notices ?? [],
      ...(previous && { previous: { tag: previous.tag, commit: previous.commit, digest: digest(canonicalJSON(previous)) } }),
      ...(!opts.noticeOnly && { bundle: {
        sha256: digest(bytes), effectiveAt: opts.effectiveAt ?? now(), expiresAt, coverage,
        approval: { author: opts.author ?? "person-1", reviewer: opts.reviewer ?? "person-2",
          approvedAt: now(), projects, expiresAt },
      } }),
    };
    const signature = sign(null, Buffer.from(canonicalJSON(statement)), privateKey).toString("base64url");
    const body = JSON.stringify({ manifest: statement, signature });
    await refreshSource(load(), "service", {
      async release() { return { tag: statement.tag, commit: statement.commit, body }; },
      async payload() { return bytes; },
    }, bindings, now);
    previous = statement;
    return statement;
  }
  return { root, cfg, load, draft, publish, revision, clock, now, stage, cleanup };
}

export function disclosure(first: Statement): ImpactSample {
  const bindingRevision = first.bundle?.coverage.bindingRevision;
  if (!bindingRevision) throw new Error("Expected an explicitly bound release");
  const inputs = {
    sourceRevision: "c".repeat(40), payloadDigest: "d".repeat(64), provider: "example-assistant",
    destination: "example-public-forum", audience: "private-audience",
  };
  return {
    repo, action: "send", queued: "private-queue-reference", inputs,
    evidence: [a, b].map(project => ({
      project, projectRevision: first.commit, bindingRevision, repo, inputs,
      kind: "manual-review", measure: { id: "TOM-TRANSFER", revision: 1 }, source: "example:disclosure-decisions",
      at: first.issuedAt, reviewer: "owner", result: "passed",
    })),
  };
}
