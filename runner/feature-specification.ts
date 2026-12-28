// Browser drafts use the /write-spec layout and the same repository index
// as the board. Only a fresh default-branch read can yield a handover check.
import { scan } from "./archive-files.ts";
import { inspect } from "./export-safety.ts";
import { parseIndex } from "./feature-index.ts";
import { texts } from "./language.ts";
import {
  advertised, entries, featureCatalogue, featureId, featureIssues, foreign, sections, unique,
  type FeatureSnapshot, type FeatureState, type FeatureFinding,
} from "./feature-specification-graph.ts";
import { fingerprint } from "./security-action-storage.ts";
import { assessSpecification, type SpecEvaluator } from "./spec-assessment.ts";

export { featureCatalogue, type FeatureSnapshot, type FeatureState, type FeatureFinding };
export { featurePath } from "./feature-specification-graph.ts";
const required = ["id","title","story","scope","exclusions","criteria","edges","security","inputs","outputs","decisions"] as const;
const optional = ["dependencies","questions","prerequisites","limits","constraints","costs"] as const;
export const featureFields = [...required, ...optional] as const;
export const featureLimit = 128;
export type FeatureForm = Record<typeof required[number], string> & Partial<Record<typeof optional[number], string>>;
export type FeatureReport = {
  state: FeatureState; findings: FeatureFinding[]; disclosure: string[]; waiting: number[]; revision: string;
  dependencies: { id: string; state: "merged" | "waiting" | "question" | "blocked"; issue?: number }[];
  prerequisites: { text: string; done: boolean }[];
};
export function emptyFeature(id: string): FeatureForm {
  return Object.fromEntries(featureFields.map(field => [field, field === "id" ? id : ""])) as FeatureForm;
}

// Incomplete forms may be saved privately. Keep credentials, control bytes
// and unknown fields out of storage, even before public validation.
export function validFeatureForm(value: unknown): value is FeatureForm {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
      !required.every(k => Object.hasOwn(value, k))) return false;
  const fields = Object.entries(value);
  if (!fields.every(([k,v]) => featureFields.some(f => f === k) && typeof v === "string" &&
      v.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(v))) return false;
  const bytes = Buffer.from(fields.map(([,v]) => v).join("\n"));
  try { scan(bytes); } catch { return false; }
  return bytes.length <= 64 * 1024;
}

const lines = (s = "") => entries(s.split(/\r?\n/));
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g,"")
  .replace(/ß/g,"ss").replace(/[^a-z0-9]+/g,"-").slice(0,72).replace(/^-|-$/g,"") || "feature";
const header = /^# (PROJ-[1-9]\d{0,8}): (.+)$/;
const localId = /^PROJ-[1-9]\d{0,8}$/;

function markdown(de: boolean, form: FeatureForm, date: string) {
  const choose = (a: string, b: string) => de ? b : a;
  const none = choose("None", "Keine");
  const rows = ["# " + form.id + ": " + form.title.trim(), "", "**Status:** Planned"];
  function add(name: string, values: string[]) {
    rows.push("", "## " + name, ...(values.length ? values : [none]).map(line => "- " + line));
  }
  const human = lines(form.prerequisites);
  if (human.length) rows.push(choose("**Type:** Platform","**Typ:** Plattform"));
  rows.push(choose("**Created:** ","**Erstellt:** ") + date);
  add(choose("Dependencies","Abhängigkeiten"),lines(form.dependencies));
  if (human.length) add(choose("Prerequisites (human)","Voraussetzungen (Mensch)"),
    human.map(line => /^\[[ xX]\] /.test(line) ? line : "[ ] " + line));
  add("User Stories",lines(form.story));
  add(choose("Scope","Umfang"),lines(form.scope));
  add(choose("Out of Scope","Außerhalb des Umfangs"),lines(form.exclusions));
  const numbered = (value: string, prefix: string) => lines(value).map((line, i) => {
    const text = line.replace(/^\[[ xX]\]\s+/,"");
    return /^(?:AC|AK|EC)-\d+\s*:/.test(text) ? text : prefix + "-" + (i + 1) + ": " + text;
  });
  add(choose("Acceptance Criteria","Akzeptanzkriterien"),numbered(form.criteria,choose("AC","AK")).map(c => "[ ] " + c));
  add("Edge Cases",numbered(form.edges,"EC"));
  add(choose("Security requirements","Sicherheitsanforderungen"),lines(form.security));
  add(choose("Inputs","Eingaben"),lines(form.inputs));
  add(choose("Outputs","Ausgaben"),lines(form.outputs));
  add(choose("Load and limits","Last und Grenzen"),lines(form.limits));
  add(choose("Technical Constraints","Technische Vorgaben"),lines(form.constraints));
  add(choose("Open Questions","Offene Fragen"),lines(form.questions).map(q => "[ ] " + q));
  add("Product Decisions",lines(form.decisions));
  add(choose("Accepted cost drivers","Akzeptierte Kostentreiber"),lines(form.costs));
  return rows.join("\n") + "\n";
}

// Preserve unrelated rows, headings, extra columns and line endings.
// Never replace a row by ID alone. Revision requires the exact prior path.
function indexChange(source: FeatureSnapshot, form: FeatureForm, path: string, existing: boolean) {
  const de = source.language === "de", eol = source.index.includes("\r\n") ? "\r\n" : "\n";
  const hint = de ? "Nächste freie ID: " : "Next free ID: ";
  const index = source.index || "# Features\n\n" + hint + form.id + "\n\n" +
    (de ? "| ID | Feature | Status | Ordner |" : "| ID | Feature | Status | Folder |") + "\n| --- | --- | --- | --- |\n";
  const rows = index.split(/\r?\n/);
  for (let start = 0; start < rows.length - 1; start++) {
    if (!rows[start].trim().startsWith("|") || !/^\s*\|\s*:?-{3}/.test(rows[start + 1])) continue;
    const cells = (s: string) => s.trim().split(/(?<!\\)\|/);
    const cols = cells(rows[start]).map(s => s.trim().toLowerCase());
    const name = cols.indexOf("feature"), folder = cols.findIndex(c => ["folder","ordner"].includes(c));
    if (cols[1] !== "id" || name < 2 || folder < 2 || !cols.includes("status")) continue;
    let end = start + 2;
    while (end < rows.length && rows[end].trimStart().startsWith("|")) end++;
    if (existing) {
      const row = rows.findIndex((line,i) => i >= start + 2 && i < end &&
        cells(line)[1]?.trim().replace(/^\[([^\]]+)\]\([^)]*\)$/,"$1").replaceAll("\x60","") === form.id);
      if (row < 0) continue;
      const parts = cells(rows[row]);
      if (parts[name].trim() !== form.title.trim()) {
        parts[name] = " " + form.title.trim() + " ";
        rows[row] = parts.join("|");
      }
      return rows.join(eol);
    }
    const values = cols.slice(1).map(c => {
      switch (c) {
        case "id": return form.id;
        case "feature": return form.title.trim();
        case "typ": case "type": return form.prerequisites?.trim() ? (de ? "Plattform" : "Platform") : (de ? "Produkt" : "Product");
        case "folder": case "ordner": return path.slice(0, -"spec.md".length);
        case "status": return "Planned";
        default: return "";
      }
    });
    if (cols.at(-1) === "") values.pop();
    rows.splice(end, 0, "| " + values.join(" | ") + " |");
    const updated = rows.join(eol), next = featureCatalogue({ ...source, index: updated }).next;
    return advertised.test(updated) ? updated.replace(advertised, (_, label) => label + next)
      : updated.trimEnd() + eol + eol + hint + next + eol;
  }
  return source.index;
}

function validate(source: FeatureSnapshot, path: string, initial: FeatureFinding[], merged: boolean,
                  evaluate?: SpecEvaluator) {
  const de = source.language === "de", choose = (en: string, german: string) => de ? german : en;
  const spec = source.specs[path] ?? "", id = featureId(path) ?? "", title = header.exec(spec.split(/\r?\n/,1)[0]);
  const graph = featureCatalogue(source), feature = graph.features.find(f => f.id === id);
  const fields = sections(spec), findings = [...initial], waiting: number[] = [], disclosure: string[] = [];
  function add(state: FeatureState, rule: number, detail: string, feature = id) {
    findings.push({ feature, state, rule, detail });
  }
  if (!id || title?.[1] !== id || !feature || feature.path !== path || !feature.status ||
      feature.status.toLowerCase() === "roadmap" || feature.title !== title?.[2] ||
      !parseIndex(source.index).some(r => r.id === id && r.folder === path))
    add("blocked", 3, choose("Check the ID, title and folder in the feature index.","Prüfe ID, Titel und Ordner im Feature-Verzeichnis."));
  if (feature?.state === "merged" || featureIssues(source,id).length)
    add("blocked", 6, choose("Already handed over or merged.","Bereits übergeben oder übernommen."));
  if (merged && !/^[0-9a-f]{40}$/.test(source.head))
    add("blocked", 3, choose("Cannot verify the default branch.","Standard-Branch nicht bestätigt."));

  // Check structural requirements independently of the semantic evaluator.
  const requiredSections = [ ["User Stories"], ["Scope","Umfang"], ["Out of Scope","Außerhalb des Umfangs"],
    ["Security requirements","Sicherheitsanforderungen"], ["Inputs","Eingaben"], ["Outputs","Ausgaben"], ["Product Decisions"] ];
  for (const section of requiredSections) {
    const body = entries(fields(...section));
    if (!body.length || body.every(s => /^(?:none|keine|tbd|todo|\?)$/i.test(s)))
      add("question", section[0] === "Inputs" || section[0] === "Outputs" ? 4 : 1,
        choose("Complete ", "Ergänze ") + (de ? section.at(-1) : section[0]) + ".");
  }
  for (const q of entries(fields("Open Questions","Offene Fragen")))
    if (!/^(?:\[[xX]\]|(?:\[ \] )?_?(?:none|keine)_?$)/i.test(q)) add("question", 2, q);
  const prerequisites = entries(fields("Prerequisites (human)","Voraussetzungen (Mensch)")).map(item =>
    ({ text: item.replace(/^\[[ xX]\]\s+/,""), done: /^\[[xX]\] .+/.test(item) }));
  for (const item of prerequisites) if (!item.done) add("human", 8, item.text);

  const criteria = entries(fields("Acceptance Criteria","Akzeptanzkriterien"));
  const edges = entries(fields("Edge Cases","Randfälle","Grenzfälle"));
  const prefix = choose("AC","AK"), seen = new Set<string>();
  if (!criteria.length || !edges.length) add("blocked", 1, choose(
    "Include acceptance criteria and edge cases.","Ergänze Akzeptanzkriterien und Grenzfälle."));
  for (const [group, type] of [[criteria,prefix],[edges,"EC"]] as const) {
    for (const line of group) {
      const m = /^(?:\[[ xX]\] )?((AC|AK|EC)-[1-9]\d*):\s*(.+)$/.exec(line);
      if (!m || m[2] !== type || seen.has(m[1])) {
        add("blocked", 1, choose("Check the numbering of ","Prüfe die Nummerierung von ") + type + ".");
        continue;
      }
      seen.add(m[1]);
      const value = m[3].toLowerCase();
      const words = de ? ["angenommen ","wenn ","dann "] : ["given ","when ","then "];
      const action = value.indexOf(words[1]), result = value.indexOf(words[2],action + words[1].length);
      if (!value.startsWith(words[0]) || action <= words[0].length ||
          result <= action + words[1].length || !value.slice(result + words[2].length).trim())
        add("question", 1, m[1] + choose(" needs a starting point, action and expected result.",
          " braucht Ausgangslage, Handlung und erwartetes Ergebnis."));
    }
  }

  const linked = new Set<string>();
  function visit(key: string) {
    if (linked.has(key)) return;
    linked.add(key);
    graph.features.find(f => f.id === key)?.dependencies.forEach(visit);
  }
  visit(id);
  findings.push(...graph.findings.filter(f => linked.has(f.feature)));
  const dependencies: FeatureReport["dependencies"] = [];
  for (const dep of feature?.dependencies ?? []) {
    const required = graph.features.find(f => f.id === dep);
    dependencies.push({ id:dep, issue:required?.issue,
      state: !required || required.state === "blocked" ? "blocked" :
        required.state === "merged" ? "merged" : required.issue ? "waiting" : "question" });
    if (!required || required.state === "merged" || required.state === "blocked") continue;
    if (required.issue) {
      waiting.push(required.issue);
      add("waiting", 6, dep + " · #" + required.issue);
    } else add("question", 6, choose("Hand over first or verify its merge: ","Zuerst übergeben oder Merge prüfen: ") + dep);
  }
  for (const dep of entries(fields("Dependencies","Abhängigkeiten")))
    if (!foreign(dep) && !/^(?:none|keine|_none_|_keine_)$/i.test(dep) && !dep.match(/\bPROJ-[1-9]\d*\b/))
      add("question", 6, choose("Name the required feature ID.","Gib die benötigte Feature-ID an."));

  const problem = choose("Remove possible credentials or private annotations before disclosure.",
    "Entferne mögliche Zugangsdaten oder private Anmerkungen vor der Weitergabe.");
  try {
    inspect(spec.replaceAll("\r\n","\n"),"feature specification");
    if (/<!--|<img\b|!\[[^\]]*\]\(|(?:^|\s)(?:\[private\]|\[restricted\]|Spec:\s*[\x60]?features\/)/im.test(spec))
      disclosure.push(problem);
  } catch { disclosure.push(problem); }
  if (disclosure.length) add("blocked",7,problem);

  // Structural checks cannot make claims about the stack, existing code,
  // decision records or examples. The host supplies the checking role for
  // this exact snapshot; no implicit approval if it fails or is missing.
  const review = merged && evaluate && !findings.some(f => f.state === "blocked")
    ? assessSpecification(spec,evaluate) : undefined;
  if (merged && !review && !findings.some(f => f.state === "blocked"))
    add("blocked", 3, choose("Obtain a complete check at the default branch revision.",
      "Vollständige Prüfung am Stand des Standard-Branches erforderlich."));
  if (review) {
    for (const finding of review.findings) add(finding.outcome === "rejected" ? "blocked" : "question",
      finding.rule,finding.detail);
    for (const d of review.dependencies) {
      if (d.state === "missing") add("question", 6, choose("Verify dependency ","Prüfe Abhängigkeit ") + "#" + d.issue);
      if (d.state === "open" && !waiting.includes(d.issue)) {
        const row = graph.features.find(f => f.issue === d.issue && f.id !== id);
        if (row?.state === "waiting") {
          dependencies.push({ id:row.id, state:"waiting", issue:d.issue });
          waiting.push(d.issue);
          add("waiting", 6, row.id + " · #" + d.issue);
        } else add("question", 6, choose("Verify open factory issue ","Prüfe offenes Factory-Issue ") + "#" + d.issue);
      }
    }
  }
  const states: FeatureState[] = ["blocked","human","question","waiting"];
  const state = states.find(s => findings.some(f => f.state === s)) ?? "ready";
  const report: FeatureReport = { state, findings, dependencies, prerequisites, disclosure, waiting: unique(waiting),
    revision: fingerprint(["feature-check/v1", source.repo, source.repoId, source.head, source.branch,
      source.index, spec, path, source.language, source.label, graph.features, findings, waiting, review]) };
  const needs = report.waiting.map(n => "#" + n + " (" + graph.features.find(f => f.issue === n)!.id + ")");
  const copy = texts(source.language).handover;
  const issue = {
    title: title ? title[1] + ": " + title[2] : "",
    body: ["Spec: " + path, "", entries(fields("User Stories"))[0] ?? "", "",
      "**" + copy.criteria + ":**",
      ...criteria.map(line => "- " + line.replace(/^\[[ xX]\]\s+/,"")),
      ...needs.length ? ["",choose("**Depends on:** ","**Abhängig von:** ") + needs.join(", ")] : [],
      "",copy.contract].join("\n"),
  };
  return { report, issue: disclosure.length ? { title: "", body: "" } : issue };
}

export function featurePreview(source: FeatureSnapshot, form: FeatureForm,
                               date = new Date().toISOString().slice(0,10), existingPath?: string) {
  if (!validFeatureForm(form) || !/^\d{4}-\d\d-\d\d$/.test(date)) throw Error("Invalid feature draft");
  const de = source.language === "de", id = form.id;
  const initial: FeatureFinding[] = [];
  const hold = (en: string, german: string) => initial.push({ state: "blocked", feature: id, rule: 3, detail: de ? german : en });
  const path = existingPath ?? "features/" + id + "-" + slug(form.title) + "/spec.md";
  const indexRows = parseIndex(source.index).filter(r => r.id === id);
  const files = Object.keys(source.specs).filter(p => featureId(p) === id);
  if (!localId.test(id) || /[\r\n|\\]/.test(form.title) || !form.title.trim() || form.title.length > 180)
    hold("Check the PROJ number and single-line title.","Prüfe die PROJ-Nummer und den einzeiligen Titel.");
  if (!existingPath && Object.keys(source.specs).length >= featureLimit)
    hold("Specification limit reached.","Maximale Anzahl an Spezifikationen erreicht.");
  if (existingPath !== undefined) {
    if (files.length !== 1 || files[0] !== path || indexRows.length !== 1 || indexRows[0].folder !== path ||
        !source.specs[path]) hold("Check the prior specification path and ID.","Prüfe bisherigen Spec-Pfad und ID.");
  } else if (files.length || indexRows.length) hold("This feature ID is already in use.","Diese Feature-ID ist bereits vergeben.");
  const spec = markdown(de,form,date);
  const index = initial.length ? source.index : indexChange(source,form,path,!!existingPath);
  const candidate = { ...source, index, specs: { ...source.specs, [path]: spec } };
  return { path, spec, index, ...validate(candidate,path,initial,false) };
}

export function checkFeature(source: FeatureSnapshot, path: string, evaluate?: SpecEvaluator) {
  return validate(source,path,[],true,evaluate);
}
