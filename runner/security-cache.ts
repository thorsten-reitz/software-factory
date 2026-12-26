// Private release journal. Only the host refresh command writes here, under
// flock. Readers see complete files and verify the signed chain on every open.
import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { regular } from "./archive-files.ts";
import { atomic } from "./sessions.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { prepareComposition } from "./security-composition.ts";
import { relevant, type PolicyAction } from "./security-revisions.ts";
import type { Config } from "./config.ts";
import { digest, ensure, follows, verifyRelease, type PolicySource, type Verified } from "./security-manifest.ts";
import { checkPayload, type Bindings } from "./security-payload.ts";
import type { ReleaseHeader, ReleaseReader } from "./security-release.ts";

const exists = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const maxBytes = 4 * 1024 * 1024;
const maxHistory = 16 * 1024 * 1024;
export const ends = (row: Verified) =>
  Math.min(row.statement.bundle!.expiresAt, row.statement.bundle!.approval.expiresAt);

function directory(cfg: Config, name: string, create: boolean) {
  let path = cfg.dataDir;
  for (const part of ["policy-cache", digest(name)]) {
    path = join(path, part);
    if (create && !exists(path)) mkdirSync(path, { mode: 0o700 });
    const info = exists(path);
    ensure(info?.isDirectory() && (process.platform === "win32" ||
      (!(info.mode & 0o077) && info.uid === process.getuid!())));
  }
  return path;
}

function validateChain(chain: Verified[], source: PolicySource) {
  const commits = new Set<string>();
  const latest = new Map<string, string>();
  for (const [i, row] of chain.entries()) {
    if (i === 0) ensure(row.header.tag === source.anchor.tag && row.header.commit === source.anchor.commit);
    else follows(chain[i - 1], row);
    ensure(!commits.has(row.header.commit));
    commits.add(row.header.commit);
    if (row.statement.bundle?.coverage.experimentRule) latest.set("*", row.header.commit);
    for (const target of row.statement.bundle?.coverage.targets ?? [])
      latest.set(target.project, row.header.commit);
    // Requiring the latest applicable release later is valid. A new notice
    // cannot reinstate a superseded commit or another project's bundle.
    for (const n of row.statement.notices) {
      if (n.type !== "require") continue;
      if (commits.has(n.revision)) ensure(latest.get(n.project) === n.revision);
      else latest.set(n.project, n.revision); // announced before its payload
    }
  }
}

function journal(cfg: Config, name: string, now: number, create = false) {
  const source = cfg.policySources?.[name];
  ensure(source && Object.hasOwn(cfg.policySources!, name) && Number.isSafeInteger(now));
  const root = directory(cfg, name, create);
  const path = join(root, "history.json");
  const present = exists(path);
  // A missing journal beside staged payloads cannot reset the trust anchor.
  if (!present) ensure(create && !readdirSync(root).some(entry => entry.endsWith(".json")));
  const data: { headers: ReleaseHeader[]; staged: string[] } = present
    ? JSON.parse(regular(path, maxHistory, true).data.toString()) : { headers: [], staged: [] };
  ensure(Array.isArray(data.headers) && Array.isArray(data.staged) && (!present || data.headers.length));
  const chain = data.headers.map(header => verifyRelease(source, name, header, now));
  validateChain(chain, source);
  const staged = new Set(data.staged);
  const bundles = new Set(chain.filter(r => r.statement.bundle).map(r => r.header.commit));
  for (const commit of staged) ensure(bundles.has(commit));
  return { root, path, source, chain, staged };
}

// Walk signed predecessor pins back to the last accepted release (or the
// configured trust anchor on first use). Never resolve a branch or a range.
async function discover(source: PolicySource, name: string, known: Verified[], reader: ReleaseReader, now: number) {
  const head = known.at(-1);
  const pending: Verified[] = [];
  let row = verifyRelease(source, name, await reader.release(), now);
  if (head?.digest === row.digest) return known;
  while (true) {
    ensure(pending.length < 128 && !known.some(old => old.header.commit === row.header.commit));
    pending.push(row);
    const parent = row.statement.previous;
    if (!head && row.header.commit === source.anchor.commit) break;
    if (head && parent?.digest === head.digest) break;
    ensure(parent);
    const older = verifyRelease(source, name, await reader.release(parent.tag), now);
    follows(older, row);
    row = older;
  }
  const chain = [...known, ...pending.reverse()];
  validateChain(chain, source);
  return chain;
}

const file = (root: string, row: Verified) => join(root, row.header.commit + ".json");
function checked(bytes: Uint8Array, row: Verified, bindings?: Bindings, known = new Map<string, string>(), project?: string) {
  const bundle = row.statement.bundle!;
  ensure(bytes.length <= maxBytes && digest(bytes) === bundle.sha256);
  return checkPayload(bytes, bundle.coverage, bindings, known, project);
}

export function readCache(cfg: Config, name: string, now: number) {
  const { root, chain, staged } = journal(cfg, name, now);
  function payload(row: Verified, bindings: Bindings, project?: string) {
    ensure(chain.includes(row) && row.statement.bundle && staged.has(row.header.commit));
    return checked(regular(file(root, row), maxBytes, true).data, row, bindings, undefined, project);
  }
  // The client cannot nominate a pin. A more recent pending download is
  // never a preview, but its authenticated notices still apply.
  function latestStaged(project: string, revision: string) {
    return chain.findLast(({ header, statement: { bundle } }) =>
      staged.has(header.commit) && bundle?.coverage.bindingRevision === revision &&
      bundle.coverage.targets.some(t => t.project === project));
  }
  // A future release does not pre-empt the rule in force. The signed rule
  // can stop eligibility immediately, but activation still needs staged bytes.
  function experiment(at?: number) {
    return chain.findLast(({ header, statement: { bundle } }) => bundle?.coverage.experimentRule &&
      (at === undefined ? staged.has(header.commit) : bundle.effectiveAt <= at));
  }
  // Historical comparison only. Repackaging a withdrawn project alongside
  // different peers or changing its display text cannot restore its rules.
  function ruleDigest(row: Verified, project: string, action?: PolicyAction, bindings?: Bindings) {
    ensure(chain.includes(row) && row.statement.bundle && staged.has(row.header.commit));
    const { catalogues, plan } = row.statement.bundle.coverage.experimentRule && bindings
      ? payload(row, bindings, project) : checked(regular(file(root, row), maxBytes, true).data, row);
    const compiled = prepareComposition(catalogues, plan);
    const assignment = row.statement.bundle.coverage.experimentRule ? plan.projects[0] : plan.projects.find(p => p.id === project);
    ensure(assignment);
    const items = assignment.workItems.map(i => i.id).sort();
    return digest(canonicalJSON([undefined, ...items].map(workItem => {
      const graph = compiled.project({ project: assignment.id, workItem });
      const rules = graph.measures.filter(m => !action || relevant(action, m.measure.action));
      return { workItem, rules: rules.map(({ digest, origins }) => ({ digest, origins })) };
    })));
  }
  const staging = digest(canonicalJSON([...staged].sort()));
  return { chain, payload, latestStaged, experiment, ruleDigest, staging };
}

export async function refreshSource(cfg: Config, name: string, reader: ReleaseReader,
                                    bindings: () => Bindings, clock = Date.now) {
  try {
    const cached = journal(cfg, name, clock(), true);
    const { root, source, path } = cached;
    const chain = await discover(source, name, cached.chain, reader, clock());
    function publish() {
      const json = JSON.stringify({ headers: chain.map(r => r.header), staged: [...cached.staged] });
      ensure(Buffer.byteLength(json) <= maxHistory);
      atomic(path, json);
    }
    // A verified update or withdrawal survives even a failed payload pull.
    if (chain !== cached.chain) publish();

    const history = new Map<string, string>();
    let staged = 0;
    // Verify existing pins before accepting any new definitions, even when
    // retrying a previously interrupted download from an earlier release.
    for (const row of chain) {
      if (!cached.staged.has(row.header.commit)) continue;
      // A missing historical file still pins definitions. Restore the exact
      // signed bytes before considering another revision, even after expiry.
      if (!exists(file(root, row))) {
        const bytes = await reader.payload(row.header.commit);
        checked(bytes, row, undefined, history);
        atomic(file(root, row), Buffer.from(bytes).toString("utf8"));
      } else checked(regular(file(root, row), maxBytes, true).data, row, undefined, history);
    }
    const failed: string[] = [];
    for (const row of chain) {
      if (!row.statement.bundle || cached.staged.has(row.header.commit)) continue;
      try {
        ensure(clock() < ends(row));
        // Resume safely if a prior writer died between the two renames.
        const path = file(root, row);
        const existing = exists(path);
        const bytes = existing ? regular(path, maxBytes, true).data : await reader.payload(row.header.commit);
        const current = bindings();
        checked(bytes, row, current, history);
        ensure(clock() < ends(row) && current.revision === bindings().revision);
        if (!existing) atomic(path, Buffer.from(bytes).toString("utf8"));
      } catch {
        failed.push(row.header.commit);
        continue;
      }
      cached.staged.add(row.header.commit);
      publish();
      staged++;
    }
    const latest = chain.at(-1)!;
    ensure(!failed.includes(latest.header.commit) && (!latest.statement.bundle || clock() < ends(latest)));
    return { staged, pending: failed.length, tag: latest.header.tag };
  } catch {
    throw new Error("Policy refresh failed");
  }
}
