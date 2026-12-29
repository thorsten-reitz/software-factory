// Synthetic saved issue for independent processes. No fixture is imported by
// the installed host or either service entry point.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { documentStore } from "../admin/workspace-document-store.ts";
import { workspaceSecurity } from "../admin/workspace-security.ts";
import { blobOf } from "./archive-files.ts";
import type { Config } from "./config.ts";
import { installedAssistanceRevision } from "./foss-assistance.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, adoptionFixture, ra } from "./security-adoption-fixture.ts";
import { localPolicy } from "./security-local.ts";
import { digest } from "./security-manifest.ts";
import { policyWorkItem } from "./security-work-item.ts";
import { savedConversation } from "./workbench-conversation.ts";
import { decideInstalledProfile, type InstalledProfile } from "./workbench-installed-host.ts";
import { registeredSummary, type RegisteredModel } from "./workbench-registration.ts";

export function installedExample(t: TestContext, model: RegisteredModel, others: RegisteredModel[] = [],
    options: { review?: "exact"; text?: string; content?: string; adopt?: boolean; actor?: string } = {}) {
  const workspace = adoptionFixture(t);
  const { revision: binding } = workspace, { deployment, target, provider } = model.catalogue;
  const { destination, audience } = model.catalogue.routes.model!;
  const actor = options.actor ?? "owner", project = a, repo = ra, number = 42;
  const members = ["owner", "contributor", "author"];
  const cfg: Config = { ...workspace.cfg, allowedUsers: members, policySources: {}, securityProfiles: { mode: "foss" },
    agentExecution: { deployment, target, mandates: [] }, workbenchAssistant: { enabled: true, deployment, target,
      provider, projects: [{ id: project, generation: binding, members }] } };
  const item = { type: "issue" as const, repo, project, generation: binding, number, sourceId: "issue-42", repoId: "OFF",
    sourceRevision: "2026-12-10T15:00:00.000Z" };
  const row = { ...item, title: "OFF road connectivity" };
  const now = Date.now;
  const text = options.text ?? "Match endpoints. Check connectivity.";
  documentStore(cfg.dataDir, item).save(actor, binding, [{ id: project, generation: binding }], {
    base: 0, requestId: randomUUID(), text, sourceRevision: item.sourceRevision, repin: false,
  }, () => {});
  const content = options.content ?? "A local match does not establish network-wide connectivity.";
  const profile: InstalledProfile = {
    version: 1, rule: installedAssistanceRevision, binding, item, members, allowQuestions: true, questionClass: "synthetic",
    grantRevision: fingerprint([repo, binding, members]), review: options.review ?? "routine", expiresAt: now() + 3600000,
    limits: { turns: 4, tools: 8, bytes: 524288, durationMs: 240000, tokens: 100000 },
    registrations: [model, ...others].map(registeredSummary),
    resources: [{ text: content, pin: {
      kind: "file", id: "coverage", repo, project, generation: binding, repoId: "OFF", root: "checks",
      path: "checks/coverage.md", mode: "100644", sourceId: blobOf(Buffer.from(content)), revision: "a".repeat(40),
      digest: digest(content), uses: ["read", "model", "search", "cite"],
      handling: { categories: ["synthetic"], obligations: [], destinations: [destination], audiences: [audience] },
    } }],
  };
  const approve = (choice: "pass-access" | "adopt" | "revoke" | "fail-access", owner = "author") =>
    decideInstalledProfile(cfg, owner, project, profile, choice, now());
  if (options.adopt !== false) { approve("pass-access"); approve("adopt"); }
  const policy = workspaceSecurity(() => cfg, actor, localPolicy(cfg, { now })).resolve({
    revision: binding, project, repo, workItem: policyWorkItem(repo, "issue", number), action: "edit-offline",
  }).policyRevision;
  const subject = { actor, binding, item: { ...item, revision: savedConversation(cfg, item, policy).base } };
  return { cfg, actor, profile, item, row, now, text, policy, subject, binding, project, repo, approve, workspace,
    f: { cfg, item, binding } };
}
