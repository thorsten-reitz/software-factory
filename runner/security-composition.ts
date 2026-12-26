// A private, offline projection for the resolver. The caller supplies a complete
// candidate and a trusted target, never an access decision from a client.
import {
  CatalogueError, canonicalJSON, checkRevision, validateCatalogue,
  type Catalogue, type Level, type Measure, type Parameters, type Pin, type RevisionLookup,
} from "./security-catalogue.ts";
import { readPlan, type Plan, type Profile, type Requirement, type Target } from "./security-catalogue/composition.ts";

type Origin = { level: Level; id: string; path: Pin[]; narrow?: Parameters };
type Node = Profile & { digest: string };
type Entry = { measure: Measure; digest: string };
type Trace = { path?: Pin[]; measure?: Pin; other?: Pin[]; otherMeasure?: Pin; level?: Level; id?: string };

export class CompositionError extends Error {
  readonly #trace: Trace;

  constructor(message: string, trace: Trace = {}) {
    super(message);
    this.name = "CompositionError";
    this.#trace = trace;
  }

  // Identifiers are private. Never include them in general logs or JSON errors.
  reviewerTrace() { return structuredClone(this.#trace); }
}

const canonicalCopy = <T>(value: T): T => JSON.parse(canonicalJSON(value));
const pin = ({ id, revision }: Pin): Pin => ({ id, revision });
const key = (p: Pin) => JSON.stringify([p.id, p.revision]);
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byPin = (a: Pin, b: Pin) => compare(a.id, b.id) || a.revision - b.revision;

function uniquePins(refs: Pin[]) {
  return [...new Map(refs.map(p => [key(p), pin(p)])).values()].sort(byPin);
}

const lists = ["allowedProviders", "allowedTools", "allowedDestinations"] as const;

function requirements(refs: Requirement[], profile: Pin) {
  const seen = new Map<string, Requirement>();
  for (const ref of refs) {
    const normalized: Requirement = pin(ref);
    if (ref.narrow) {
      const narrow: Parameters = {};
      for (const k of lists) if (ref.narrow[k]) narrow[k] = [...ref.narrow[k]].sort();
      if (ref.narrow.maxApprovalMinutes !== undefined) narrow.maxApprovalMinutes = ref.narrow.maxApprovalMinutes;
      if (!Object.keys(narrow).length)
        throw new CompositionError("Empty restriction", { path: [pin(profile)], measure: pin(ref) });
      normalized.narrow = narrow;
    }
    const prior = seen.get(key(ref));
    if (prior && JSON.stringify(prior) !== JSON.stringify(normalized))
      throw new CompositionError("Conflicting measure references", { path: [pin(profile)], measure: pin(ref) });
    seen.set(key(ref), normalized);
  }
  return [...seen.values()].sort(byPin);
}

function checkNarrower(base: Parameters, next: Parameters, trace: Trace) {
  for (const k of lists) {
    const allowed = base[k];
    if (allowed && next[k]?.some(value => !allowed.includes(value)))
      throw new CompositionError("Restriction broadens " + k, trace);
  }
  if (base.maxApprovalMinutes !== undefined && next.maxApprovalMinutes !== undefined &&
      next.maxApprovalMinutes > base.maxApprovalMinutes)
    throw new CompositionError("Restriction increases approval lifetime", trace);
}

function checkedCatalogue(document: unknown, index: number, lookup?: RevisionLookup) {
  try {
    return validateCatalogue(document, lookup);
  } catch (error) {
    if (error instanceof CatalogueError) throw new CompositionError("catalogues[" + index + "]." + error.message);
    throw error;
  }
}

function indexDefinitions(catalogues: unknown[], profiles: Profile[], lookup?: RevisionLookup) {
  const definitions = new Map<string, Node>();
  const measures = new Map<string, Entry>();
  function register(profile: Profile, digest: string) {
    const previous = definitions.get(key(profile));
    if (previous && previous.digest !== digest)
      throw new CompositionError("Conflicting profile content", { path: [pin(profile)] });
    definitions.set(key(profile), { ...canonicalCopy(profile), digest });
  }

  let usage: Catalogue["usage"] | undefined;
  for (const [index, document] of catalogues.entries()) {
    const { catalogue, digests } = checkedCatalogue(document, index, lookup);
    if (usage && usage !== catalogue.usage) throw new CompositionError("Mixed catalogue usage");
    usage = catalogue.usage;
    const profile = catalogue.profile;
    register({ ...profile, measures: requirements(profile.measures, profile), requires: [] }, digests.profile);
    for (const [i, measure] of catalogue.measures.entries()) {
      const digest = digests.measures[i];
      const prior = measures.get(key(measure));
      if (prior && prior.digest !== digest)
        throw new CompositionError("Conflicting measure content", { measure: pin(measure) });
      measures.set(key(measure), { measure: canonicalCopy(measure), digest });
    }
  }
  if (!usage) throw new CompositionError("Missing catalogue");
  const context = { format: "security-composition/v1" as const, usage };
  for (const p of profiles) {
    const profile = { ...p, requires: uniquePins(p.requires), measures: requirements(p.measures, p) };
    if (!profile.requires.length && !profile.measures.length)
      throw new CompositionError("Empty profile", { path: [pin(p)] });
    try {
      register(profile, checkRevision(context, "profile", profile, "profile", lookup));
    } catch (error) {
      if (error instanceof CatalogueError) throw new CompositionError(error.message, { path: [pin(p)] });
      throw error;
    }
  }
  return { ...context, definitions, measures };
}

type Index = ReturnType<typeof indexDefinitions>;
type Contribution = { path: Pin[]; entry: Entry; narrow?: Parameters };

// Different revisions can be staged together. They must not be mandatory
// together within a single profile or a selected set of assignments.
function versionCheck() {
  const profiles = new Map<string, { revision: number; path: Pin[] }>();
  const measures = new Map<string, { revision: number; path: Pin[] }>();
  return ({ path, entry }: Contribution, scope?: Pick<Origin, "id" | "level">) => {
    for (const ref of path) {
      const prior = profiles.get(ref.id);
      if (prior && prior.revision !== ref.revision)
        throw new CompositionError("Incompatible profile revisions", { ...scope, path, other: prior.path });
      if (!prior) profiles.set(ref.id, { revision: ref.revision, path });
    }
    const m = entry.measure;
    const prior = measures.get(m.id);
    if (prior && prior.revision !== m.revision)
      throw new CompositionError("Incompatible measure revisions", {
        ...scope, path, measure: pin(m), other: prior.path, otherMeasure: { id: m.id, revision: prior.revision },
      });
    if (!prior) measures.set(m.id, { revision: m.revision, path });
  };
}

// Cache complete relative paths, not a "visited" flag. Each side of a diamond
// prepends its own prefix, while duplicate edges have already been removed.
function expandGraph({ definitions, measures }: Index) {
  const paths = new Map<string, Contribution[]>();
  let remaining = 100_000;
  function expand(ref: Pin, ancestors: Pin[]): Contribution[] {
    const id = key(ref);
    const path = [...ancestors, pin(ref)];
    const cached = paths.get(id);
    if (cached) return cached;
    const node = definitions.get(id);
    if (!node) throw new CompositionError("Missing profile revision", { path });
    if (ancestors.some(p => key(p) === id)) throw new CompositionError("Profile dependency cycle", { path });
    if (path.length > 128) throw new CompositionError("Profile dependency depth exceeded", { path });

    const result: Contribution[] = [];
    const direct = new Map<string, Parameters>();
    for (const requirement of node.measures) {
      const entry = measures.get(key(requirement));
      const trace = { path, measure: pin(requirement) };
      if (!entry) throw new CompositionError("Missing measure revision", trace);
      const { narrow } = requirement;
      if (narrow) {
        if (entry.measure.action !== "send") throw new CompositionError("Unsupported action restriction", trace);
        checkNarrower(entry.measure.rule.parameters ?? {}, narrow, trace);
        direct.set(key(requirement), narrow);
      }
      result.push({ entry, path: [pin(ref)], ...(narrow && { narrow }) });
    }
    remaining -= result.length;
    if (remaining < 0) throw new CompositionError("Profile expansion limit exceeded", { path });
    for (const dependency of node.requires) {
      for (const child of expand(dependency, path)) {
        // Bound accumulated path storage, including when reusing a cached suffix.
        remaining -= child.path.length + 1;
        if (remaining < 0) throw new CompositionError("Profile expansion limit exceeded", { path });
        if (child.path.length >= 128) throw new CompositionError("Profile dependency depth exceeded", { path });
        const parentRule = direct.get(key(child.entry.measure));
        if (parentRule && child.narrow)
          checkNarrower(child.narrow, parentRule, { path: [...path, ...child.path], measure: pin(child.entry.measure) });
        result.push({ ...child, path: [pin(ref), ...child.path] });
      }
    }
    const check = versionCheck();
    for (const contribution of result) check(contribution);
    paths.set(id, result);
    return result;
  }

  // Check even definitions that are not selected for the current work item.
  for (const profile of [...definitions.values()].sort(byPin)) expand(profile, []);
  return paths;
}

function assignments(plan: Plan, paths: Map<string, Contribution[]>) {
  const ids = new Set<string>();
  let remaining = 100_000;
  function scope(level: Level, assignment: { id: string; profiles: Pin[] }) {
    const { id } = assignment;
    if (level !== "work-item") {
      if (ids.has(id)) throw new CompositionError("Duplicate workspace binding", { level, id });
      ids.add(id);
    }
    const profiles = uniquePins(assignment.profiles);
    for (const root of profiles) {
      const entries = paths.get(key(root));
      if (!entries) throw new CompositionError("Missing assigned profile", { level, id, path: [root] });
      remaining -= entries.length;
      if (remaining < 0) throw new CompositionError("Assignment expansion limit exceeded", { level, id });
      for (const { entry, path } of entries) {
        if (!entry.measure.applicability.levels.includes(level))
          throw new CompositionError("Measure outside assignment scope", { level, id, path, measure: pin(entry.measure) });
      }
    }
    return { level, id, profiles };
  }

  const organisation = scope("organisation", plan.organisation);
  const offerings = new Map(plan.offerings.map(o => [o.id, scope("offering", o)]));
  const projects = plan.projects.map(project => {
    // An automatic assignment references a direct organisation pin. Keep
    // its measures at that level, even when a TOM allows both levels.
    const baseline = project.automaticBaseline;
    if (baseline) {
      const matches = plan.organisation.profiles.filter(p => p.id === baseline.id && p.revision === baseline.revision);
      if (project.profiles.length || matches.length !== 1)
        throw new CompositionError("Invalid automatic baseline", { level: "project", id: project.id });
    } else if (!project.profiles.length) {
      throw new CompositionError("Missing project profile", { level: "project", id: project.id });
    }
    const assignment = scope("project", project);
    const linked = [...new Set(project.offerings)].sort().map(id => {
      const offering = offerings.get(id);
      if (!offering) throw new CompositionError("Unknown offering binding", { level: "offering", id });
      return offering;
    });
    const items = new Map<string, ReturnType<typeof scope>>();
    for (const item of project.workItems) {
      if (items.has(item.id)) throw new CompositionError("Duplicate work item", { level: "work-item", id: item.id });
      items.set(item.id, scope("work-item", item));
    }
    return { assignment, linked, items, ownerRef: project.ownerRef, inheritItems: !!project.automaticBaseline };
  });
  return { organisation, projects };
}

function scopesFor({ organisation, projects }: ReturnType<typeof assignments>, target: Target) {
  const project = projects.find(p => p.assignment.id === target.project);
  if (!project) throw new CompositionError("Unknown project binding", { level: "project", id: target.project });
  const scopes = [organisation, ...project.linked, project.assignment];
  if (target.workItem !== undefined) {
    const item = project.items.get(target.workItem);
    // A signed organisation rule covers new items by inheritance. Ordinary
    // explicit plans still require an assignment, even when it is empty.
    if (item) scopes.push(item);
    else if (!project.inheritItems)
      throw new CompositionError("Unknown work-item binding", { level: "work-item", id: target.workItem });
  }
  return { scopes, ownerRef: project.ownerRef };
}

function projectGraph(index: Index, paths: Map<string, Contribution[]>, bindings: ReturnType<typeof assignments>, target: Target) {
  const { scopes, ownerRef } = scopesFor(bindings, target);
  const profiles = new Map<string, Node>();
  const measures = new Map<string, Entry & { origins: Origin[] }>();
  const check = versionCheck();
  for (const { level, id, profiles: roots } of scopes) {
    for (const root of roots) {
      for (const contribution of paths.get(key(root))!) {
        check(contribution, { level, id });
        const { path, entry, narrow } = contribution;
        for (const ref of path) profiles.set(ref.id, index.definitions.get(key(ref))!);
        const m = entry.measure;
        const previous = measures.get(m.id);
        const item = previous ?? { ...entry, origins: [] as Origin[] };
        item.origins.push({ level, id, path, ...(narrow && { narrow }) });
        measures.set(m.id, item);
      }
    }
  }
  return {
    format: index.format, usage: index.usage, target: canonicalCopy(target), ownerRef,
    profiles: [...profiles.values()].sort(byPin),
    measures: [...measures.values()].sort((a, b) => byPin(a.measure, b.measure)),
  };
}

// A host import checks all scopes against one validated plan and keeps even
// unassigned definitions in the immutable revision history.
export function prepareComposition(catalogues: unknown[], plan: Plan, lookup?: RevisionLookup) {
  const index = indexDefinitions(catalogues, plan.profiles, lookup);
  const paths = expandGraph(index);
  const bindings = assignments(plan, paths);
  return { index, project: (target: Target) => projectGraph(index, paths, bindings, target) };
}

export function composeProfiles(catalogues: unknown[], input: unknown, target: unknown, lookup?: RevisionLookup) {
  try {
    if (!Array.isArray(catalogues)) throw new CompositionError("Expected catalogue array");
    const checked = readPlan(input, target);
    return prepareComposition(catalogues, checked.plan, lookup).project(checked.target);
  } catch (error) {
    if (error instanceof CatalogueError) throw new CompositionError(error.message);
    throw error;
  }
}
