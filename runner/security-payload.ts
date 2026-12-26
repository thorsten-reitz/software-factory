// Only the host reads this private payload. Approval, integrity and coverage
// come from the verified release statement, never from the payload itself.
import type { WorkspaceMap } from "../admin/workspace-map.ts";
import { parseCatalogueJSON, type Catalogue, type Pin } from "./security-catalogue.ts";
import { readPlan, type Plan } from "./security-catalogue/composition.ts";
import { prepareComposition } from "./security-composition.ts";
import { ensure } from "./security-manifest.ts";

export type Coverage = {
  bindingRevision?: string;
  experimentRule?: Pin & {
    organisation: string; allowedData: ("synthetic" | "public" | "internal")[];
  };
  targets: { project: string; repositories: string[]; offerings: string[] }[];
  mandatoryBaseline?: Pin;
  compatibility: string;
};
export type Bindings = { revision: string; map: WorkspaceMap };

function exact(actual: string[], expected: string[]) {
  const ids = new Set(actual);
  ensure(ids.size === actual.length && ids.size === expected.length && expected.every(id => ids.delete(id)));
}

function checkCoverage(plan: Plan, { targets, bindingRevision, mandatoryBaseline }: Coverage, bindings?: Bindings) {
  ensure(bindingRevision && plan.projects.every(p => !p.automaticBaseline));
  if (bindings) {
    ensure(bindings.revision === bindingRevision);
    ensure(plan.organisation.id === bindings.map.organisation.id);
  }
  if (mandatoryBaseline) {
    const { id, revision } = mandatoryBaseline;
    ensure(plan.organisation.profiles.some(pin => pin.id === id && pin.revision === revision));
  }
  exact(plan.projects.map(p => p.id), targets.map(t => t.project));
  exact(plan.offerings.map(o => o.id), [...new Set(targets.flatMap(t => t.offerings))]);
  for (const { project, repositories, offerings } of targets) {
    const assignment = plan.projects.find(p => p.id === project)!;
    exact(assignment.offerings, offerings);
    const repos = repositories.map(r => r.toLowerCase());
    ensure(new Set(repos).size === repos.length);
    // Historical entries still pin revisions even after the workspace changes.
    if (bindings) {
      const current = bindings.map.projects.find(p => p.id === project);
      ensure(current);
      exact(current.offerings, offerings);
      exact(current.repositories.map(r => r.toLowerCase()), repos);
    }
  }
}

const key = (kind: string, id: string, revision: number) => JSON.stringify([kind, id, revision]);

// Optional copy reviewed for every scoped workspace reader. It travels
// inside the signed payload. No rendering of source TOMs or private IDs.
type Wording = { measure: Pin; en: string; de: string };
export function safeWording(text: unknown): text is string {
  return typeof text === "string" && text.length > 0 && text.length <= 300 && text === text.trim() &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>]|:\/\/|www\.|[\w.+-]+@[\w.-]+/iu.test(text);
}

function readDisplay(raw: unknown, measures: ReadonlyMap<string, unknown>): Wording[] {
  ensure(Array.isArray(raw) && raw.length <= measures.size);
  const used = new Set<string>();
  return raw.map(row => {
    exact(Object.keys(row), ["measure", "en", "de"]);
    const { measure, en, de } = row;
    exact(Object.keys(measure), ["id", "revision"]);
    const pin = JSON.stringify([measure.id, measure.revision]);
    ensure(measures.has(pin) && !used.has(pin) && safeWording(en) && safeWording(de));
    used.add(pin);
    return { measure, en, de };
  });
}

// A v2 publisher signs a closed organisation template, never project IDs,
// owners or repository grants. Verify it even on an empty installation.
// At use time only the activated map can supply the local project binding.
function experimentPlan(input: unknown, coverage: Coverage, bindings?: Bindings, project?: string) {
  const rule = coverage.experimentRule!;
  const template = input as Omit<Plan, "projects"> & { workItems: Plan["projects"][number]["workItems"] };
  exact(Object.keys(template), ["profiles", "organisation", "offerings", "workItems"]);
  const { organisation, profiles, offerings, workItems } = template;
  ensure(coverage.mandatoryBaseline && organisation.id === rule.organisation &&
    (!bindings || bindings.map.organisation.id === rule.organisation));
  const current = bindings?.map.projects.find(p => p.id === project);
  ensure(project === undefined || current);
  const linked = current?.offerings ?? offerings.map(o => o.id);
  // Never silently drop an unrecognised secondary offering. The composition
  // reader validates every declared offering, including unused definitions.
  const ids = new Set([organisation.id, ...offerings.map(o => o.id)]);
  let id = "template";
  while (ids.has(id)) id += "0";
  id = current?.id ?? id;
  const assignment = {
    id, ownerRef: "project.owner", offerings: linked, profiles: [], workItems,
    automaticBaseline: coverage.mandatoryBaseline,
  };
  const { plan } = readPlan({ profiles, organisation, offerings, projects: [assignment] }, { project: id });
  return plan;
}

export function checkPayload(
  bytes: Uint8Array, coverage: Coverage, bindings: Bindings | undefined, known: Map<string, string>, projectId?: string,
): { catalogues: Catalogue[]; plan: Plan; display?: Wording[] } {
  try {
    const raw = parseCatalogueJSON(bytes) as Record<string, unknown>;
    const hasDisplay = Object.hasOwn(raw, "display");
    exact(Object.keys(raw), ["format", "catalogues", "plan", ...(hasDisplay ? ["display"] : [])]);
    const rule = coverage.experimentRule;
    ensure(raw.format === (rule ? "factory-policy/v2" : "factory-policy/v1"));
    const { catalogues } = raw;
    ensure(Array.isArray(catalogues));
    const plan = rule ? experimentPlan(raw.plan, coverage, bindings, projectId)
      : readPlan(raw.plan, { project: coverage.targets[0].project }).plan;
    if (!rule) checkCoverage(plan, coverage, bindings);
    // Bound repeated projection work separately from the graph expansion limits.
    ensure(plan.projects.reduce((n, p) => n + 1 + p.workItems.length, 0) <= 128);
    const { index, project } = prepareComposition(catalogues, plan,
      (kind, id, revision) => known.get(key(kind, id, revision)));
    ensure(index.usage === "proposal");
    const display = hasDisplay ? readDisplay(raw.display, index.measures) : undefined;
    for (const { id, workItems } of plan.projects) {
      project({ project: id });
      for (const item of workItems) project({ project: id, workItem: item.id });
    }

    // Commit only after the whole plan passes, including every work item.
    if (rule) {
      const ref = key("experiment", rule.id, rule.revision);
      const definition = JSON.stringify([rule.organisation, [...rule.allowedData].sort()]);
      ensure(!known.has(ref) || known.get(ref) === definition);
      known.set(ref, definition);
    }
    for (const p of index.definitions.values()) known.set(key("profile", p.id, p.revision), p.digest);
    for (const { measure, digest } of index.measures.values()) known.set(key("measure", measure.id, measure.revision), digest);
    return { catalogues, plan, ...(display && { display }) };
  } catch {
    throw new Error("Invalid policy payload");
  }
}
