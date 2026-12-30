// Recorded observations only. No scanner output, log payloads or arbitrary
// links belong in the review contract.
import { excludedPath } from "./archive-files.ts";
import { clean, fields, list, wording } from "./review-observation.ts";

const areas = [
  "interface","trust","privilege","secret","dependency","collection","transfer","logging","retention","deletion",
  "compatibility","coupling","failure","migration","rollback",
] as const;
export type Effect = {
  area:typeof areas[number]; component:string; file?:string; change:string; question?:string;
};
export type Advisory = {
  id:string; dependency:string; affected:string; reference?:string; applicability:"applies"|"uncertain"; reason:string;
};
export type Scan = {
  source:string; database:string; dependencies:{ name:string; version:string }[]; advisories:Advisory[];
};
type Comparison = {
  id:string; dependency:string; beforeVersion?:string; afterVersion?:string; before?:Advisory; after?:Advisory;
  status:"new"|"existing"|"resolved"|"uncompared";
};

function file(path:string) {
  return wording(path) && path.normalize("NFKC") === path && !excludedPath(path) && !/[:*?"|#%]/.test(path) &&
    path.split("/").every(part => !!part && part.trim() === part && !part.endsWith(".") && !/^\.git$/i.test(part));
}

export function validEffects(value:unknown):value is Effect[] {
  return list(value as Effect[],64,e => fields(e,"area component change","file question") &&
    areas.includes(e.area) && wording(e.component) && wording(e.change) &&
    (!Object.hasOwn(e,"question") || wording(e.question!)) && (!Object.hasOwn(e,"file") || file(e.file!)));
}

const token = (s:string) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/.test(s) && clean(s);
const key = (a:Advisory) => a.dependency + "\0" + a.id;
// Version ranges can contain inequalities. Keep these narrowly distinct
// from general summary wording and never interpret them as scanner rules.
function range(s:string) {
  return typeof s === "string" && s.length <= 128 && s.trim() === s && /[a-zA-Z0-9*]/.test(s) &&
    /^[a-zA-Z0-9._+!~^*|,() [\]=<>-]+$/.test(s) && !/[<>](?![= ]*v?\d)/.test(s) && clean(s);
}

export function validScan(value:unknown):value is Scan {
  const scan = value as Scan;
  if (!fields(scan,"source database dependencies advisories") || !wording(scan.source) || !wording(scan.database)) return false;
  const dependencies = new Set<string>(), findings = new Set<string>();
  if (!list(scan.dependencies,256,d => {
    if (!fields(d,"name version") || !wording(d.name) || d.name.length > 160 || !token(d.version) ||
        !/^@?[a-zA-Z0-9][a-zA-Z0-9._+/-]*$/.test(d.name) || d.name.split("/").some(p => !p || p === "." || p === "..") ||
        dependencies.has(d.name)) return false;
    dependencies.add(d.name);
    return true;
  })) return false;
  return list(scan.advisories,256,a => {
    if (!fields(a,"id dependency affected applicability reason","reference") ||
        !token(a.id) || !dependencies.has(a.dependency) || !range(a.affected) ||
        (Object.hasOwn(a,"reference") && !token(a.reference!)) || !["applies","uncertain"].includes(a.applicability) ||
        !wording(a.reason) || findings.has(key(a))) return false;
    findings.add(key(a));
    return true;
  });
}

export function compareScans(before:Scan | undefined,after:Scan | undefined,
                             baselineState:string,proposedState:string):Comparison[] {
  // Never expose a withheld side, even if the caller still holds its old
  // bytes. A missing dependency is not evidence that an advisory was fixed.
  const prior = baselineState === "available" && validScan(before) ? before : undefined;
  const next = proposedState === "available" && validScan(after) ? after : undefined;
  const comparable = prior && next && prior.source === next.source && prior.database === next.database;
  const versions = (s?:Scan) => new Map(s?.dependencies.map(d => [d.name,d.version]));
  const oldVersions = versions(prior), newVersions = versions(next);
  const rows = new Map<string,Comparison>();
  for (const [side,scan] of [["before",prior],["after",next]] as const) {
    for (const a of scan?.advisories ?? []) {
      const { id,dependency } = a;
      const row:Comparison = rows.get(key(a)) ?? { id,dependency,status:"uncompared" };
      row[side] = { ...a };
      rows.set(key(a),row);
    }
  }
  for (const row of rows.values()) {
    const old = oldVersions.get(row.dependency), current = newVersions.get(row.dependency);
    if (old) row.beforeVersion = old;
    if (current) row.afterVersion = current;
    if (!comparable || !old || !current ||
        row.before?.reference && row.after?.reference && row.before.reference !== row.after.reference) continue;
    row.status = row.before ? row.after ? "existing" : "resolved" : "new";
  }
  return [...rows.values()];
}
