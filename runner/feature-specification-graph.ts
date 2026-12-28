// A repository snapshot is supplied by the host, never by the editing form.
// The INDEX parser, title boundary and dependency states match the runner.
import { parseIndex, specListed, titleHasId, type IndexRow } from "./feature-index.ts";
import { dependencyState } from "./dependencies.ts";

export type FeatureSnapshot = {
  repo: string; repoId: string; head: string; branch: string; language: "en" | "de"; index: string;
  specs: Record<string, string>; issues: { number: number; title: string; state: string; labels: string[] }[];
  label?: string;
};
export type FeatureState = "blocked" | "question" | "human" | "waiting" | "ready";
export type FeatureFinding = { feature: string; rule: number; state: FeatureState; detail: string };
type Feature = {
  id: string; title: string; path: string; status: string; inputs: string[]; outputs: string[];
  dependencies: string[]; state: "planned" | "specified" | "merged" | "blocked" | "question" | "waiting";
  issue?: number;
};
const pattern = /\bPROJ-[1-9]\d*\b/g;
export const advertised = /^([* ]*(?:next (?:free|product) id|nächste (?:freie id|produkt-id))[* :—–-]*)(PROJ-[1-9]\d*)/im;
export const featurePath = /^features\/(PROJ-[1-9]\d{0,8})(?:-[A-Za-z0-9][A-Za-z0-9_-]{0,127})?\/spec\.md$/;
export const featureId = (path: string) => featurePath.exec(path)?.[1];
export const unique = <T>(values: T[]) => [...new Set(values)];
export const foreign = (value: string) => /^[\w.-]+\/[\w.-]+\s*:/.test(value);
export const entries = (lines: string[]) => lines.map(s => s.replace(/^\s*[-*]\s+/, "").trim()).filter(Boolean);

export function sections(spec: string) {
  const fields = new Map<string, string[]>();
  let lines: string[] = [];
  for (const line of spec.split(/\r?\n/)) {
    const heading = /^## (.+)$/.exec(line);
    if (heading) {
      const name = heading[1].trim().toLowerCase();
      lines = fields.get(name) ?? [];
      fields.set(name, lines);
    } else if (line.trim()) lines.push(line);
  }
  return (...names: string[]) => names.flatMap(name => fields.get(name.toLowerCase()) ?? []);
}

// /init uses both chains (A → B → C) and parallel needs (C needs A,
// D needs A). Do not infer dependencies merely from the order of rows.
function buildOrder(index: string, rows: IndexRow[]) {
  const edges = new Map<string, string[]>();
  const add = (id: string, dependency: string) => edges.set(id, [...edges.get(id) ?? [], dependency]);
  for (const line of index.split(/\r?\n/)) {
    if (line.trimStart().startsWith("|")) continue;
    const chain = line.split(/→|->/).map(part => part.match(pattern)?.[0]);
    for (let i = 1; i < chain.length; i++) {
      const current = chain[i], previous = chain[i - 1];
      if (current && previous) add(current, previous);
    }
    for (const m of line.matchAll(/\b(PROJ-\d+)[^()·]{0,200}\((?:needs|requires|depends on|braucht) ([^)]+)\)/gi))
      for (const id of m[2].match(pattern) ?? []) add(m[1], id);
    const start = /(?:produkt-features ab|product features? (?:from|starting (?:at|with))) PROJ-(\d+).*?(?:sobald|once|after|when) (PROJ-\d+)/i.exec(line);
    if (start) for (const { id } of rows) if (Number(id.slice(5)) >= Number(start[1])) add(id, start[2]);
  }
  return edges;
}

export function featureIssues(source: FeatureSnapshot, id: string) {
  return source.issues.filter(issue => titleHasId(issue.title, id) &&
    (issue.labels.includes(source.label ?? "factory") || issue.labels.includes("factory:done"))).map(issue => ({
    number: issue.number, state: dependencyState({ state: issue.state, labels: issue.labels.map(name => ({ name })) }),
  }));
}

export function featureCatalogue(source: FeatureSnapshot) {
  const rows = parseIndex(source.index), graph = buildOrder(source.index, rows);
  const files = Object.keys(source.specs);
  const ids = new Set([...rows.map(r => r.id), ...files.map(featureId), ...source.issues.map(i => i.title.match(/^PROJ-\d+\b/)?.[0])]);
  const last = Math.max(0, ...[...ids].map(id => Number(id?.match(/^PROJ-(\d{1,9})$/)?.[1] ?? 0)));
  let candidate = Number(advertised.exec(source.index)?.[2].slice(5) ?? last + 1);
  if (!Number.isSafeInteger(candidate)) candidate = last + 1;
  while (ids.has("PROJ-" + candidate)) candidate++;

  const features: Feature[] = [], findings: FeatureFinding[] = [];
  const de = source.language === "de";
  const block = (feature: string, detail: string) => findings.push({ feature, detail, state: "blocked", rule: 6 });
  const seen = new Map<string, Feature>();
  for (const row of rows) {
    const { id } = row;
    if (seen.has(id)) { block(id, de ? "Doppelte ID im Verzeichnis." : "Duplicate ID in the index."); continue; }
    const matching = files.filter(f => featureId(f) === id);
    const path = row.folder || matching[0] || "";
    if (matching.length > 1 || path && featureId(path) !== id ||
        path && matching.length && !matching.includes(path))
      block(id, de ? "Prüfe die Zuordnung des Ordners." : "Check the feature folder mapping.");
    const spec = source.specs[path] ?? "", read = sections(spec);
    const uses = entries(read("Dependencies","Abhängigkeiten")).filter(s => !foreign(s));
    const deps = uses.flatMap(s => s.match(pattern) ?? []);
    const issues = featureIssues(source, id);
    const merged = issues.find(i => i.state === "done"), pending = issues.filter(i => i.state === "pending");
    if (pending.length > 1 || merged && pending.length)
      block(id, de ? "Mehrdeutige Factory-Issues." : "Ambiguous factory issues.");
    const feature: Feature = { id, path, title: row.name, status: row.status,
      inputs: entries(read("Inputs","Eingaben")), outputs: entries(read("Outputs","Ausgaben")),
      dependencies: unique([...deps, ...graph.get(id) ?? []]),
      state: merged || /^(done|deployed)$/i.test(row.status) && !issues.length ? "merged" :
        pending.length ? "waiting" : spec && specListed(row) ? "specified" : "planned",
      issue: (merged ?? pending[0])?.number };
    features.push(feature);
    seen.set(id, feature);
  }

  // Visit the candidate's own ancestors. A bad branch cannot disqualify
  // an otherwise independent feature. Preserve the origin of each failure.
  const order: string[] = [], visiting: string[] = [], done = new Set<string>();
  const invalid = new Set(findings.map(f => f.feature));
  function visit(feature: Feature) {
    const { id } = feature;
    if (done.has(id)) return;
    const cycle = visiting.indexOf(id);
    if (cycle >= 0) {
      for (const item of visiting.slice(cycle)) invalid.add(item);
      block(id, (de ? "Zyklus " : "Cycle ") + visiting.slice(cycle).concat(id).join(" → "));
      return;
    }
    visiting.push(id);
    for (const dep of feature.dependencies) {
      const need = seen.get(dep);
      if (!need) {
        invalid.add(id);
        block(id, (de ? "Unbekannte Voraussetzung " : "Unknown prerequisite ") + dep);
      } else {
        visit(need);
        if (invalid.has(dep)) invalid.add(id);
        else if (!feature.issue && feature.state !== "merged" && need.state !== "merged") {
          if (need.issue) {
            if (feature.state !== "question") feature.state = "waiting";
          } else feature.state = "question";
        }
      }
    }
    visiting.pop();
    done.add(id);
    if (invalid.has(id)) feature.state = "blocked";
    else if (feature.state !== "merged") order.push(id);
  }
  features.forEach(visit);
  return { next: "PROJ-" + candidate, features, order, findings };
}
