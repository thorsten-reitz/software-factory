// A builder may propose scoped edits. Only the host can freeze a tree,
// record verification and bind the exact local commit for #248.
import { candidateTree, matchesCandidate } from "./candidate-git.ts";
import { permittedChange, reviewedChecks, verified, verifyFrozen, type Verification } from "./candidate-verification.ts";
import { checkoutAuthority, type Authority, type CheckoutHost } from "./checkout-scope.ts";
import type { ToolReply } from "./checkout-tools.ts";
import { prepareTree } from "./checkout-tree.ts";
import type { Execution } from "./engineering-contract.ts";
import type { Lease } from "./pickup-scope.ts";
import { previousPublication, type PublicationRecord } from "./publication-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { assessmentRevision } from "./spec-assessment.ts";
import { checkoutRecord, runCheckout } from "./supervised-checkout.ts";
import { builderInput } from "./supervised-specification.ts";
import { sessionStore } from "./workbench-session-store.ts";

type Frozen = {
  execution: Execution; previous?: string; parent: string; tree: string; files: Record<string, string>;
  content: string; checked: string; worker: string; checkout: string;
};
type Candidate = {
  frozen: Frozen; verification?: Verification; changes?: Record<string, string>;
  commit?: string; bound?: Verification;
};
const journal = (a: Pick<Authority, "cfg" | "origin">, execution: Execution) => sessionStore<Candidate>(a.cfg,
  fingerprint(["engineering-candidate/v1", a.origin, execution]));
const hold = (reason: "eligibility" | "specification" | "setup" | "scope" | "test" | "secret-scan" |
    "evidence" | "changed" | "recovery") => ({
  status: "held" as const, reason,
  next: reason === "specification" ? "owner" : reason === "test" || reason === "scope" || reason === "secret-scan" ?
    "builder" : "operator",
});

function status(report: Verification) {
  if (report.results.some(r => r.observation.result === "missing")) return hold("evidence");
  return report.results[0].exit !== 0 ? hold("secret-scan") : hold("test");
}

// Reconstruct exactly the selected bytes the builder saw. Only the host
// handles the full specification. The Git tree retains it unchanged.
function materialise(a: Authority, changes: Record<string, string>, commit?: string) {
  const { repository, profile, origin } = a;
  const brief = builderInput(a);
  if (!brief || !permittedChange(changes, profile.edits)) throw Error("Unapproved change");
  const tree = prepareTree(repository, commit ?? profile.commit, profile.files.map(f => f.path));
  try {
    const contents = tree.snapshot();
    for (const { path, source } of profile.files) {
      if (commit && Object.hasOwn(changes, path)) {
        if (contents[path] !== changes[path]) throw Error("Changed commit");
      } else if (digest(contents[path]) !== source.fingerprint) throw Error("Changed source");
    }
    const path = origin.specification.path;
    if (assessmentRevision(contents[path]) !== brief.revision) throw Error("Stale check");
    tree.write(path, brief.content);
    if (!commit) for (const [file, value] of Object.entries(changes)) tree.write(file, value);
    return tree;
  } catch (error) { tree.dispose(); throw error; }
}

function current(host: CheckoutHost, lease: Lease, a: Authority, checked: string) {
  const live = checkoutAuthority(host, lease);
  return !!live && live.worker === a.worker && live.repository === a.repository && live.cfg.dataDir === a.cfg.dataDir &&
    fingerprint(live.origin) === fingerprint(a.origin) && builderInput(live)?.checked === checked;
}

// The checkout always starts from the immutable reviewed specification.
// On rework express that same full tree as a fast-forward from the last
// confirmed implementation. Even a reverted edit must be in today's scope.
function candidate(a: Authority, changes: Record<string, string>) {
  const { repository, profile } = a, { commit, edits } = profile;
  const tree = candidateTree(repository, commit, changes, edits);
  const previous = previousPublication(a);
  if (!previous) return { parent: commit, tree, delta: changes };
  const parent = previous.head;
  const source = prepareTree(repository, commit, edits);
  try {
    const before = prepareTree(repository, parent, edits);
    try {
      const files = { ...source.snapshot(), ...changes }, old = before.snapshot();
      const delta = Object.fromEntries(edits.filter(path => files[path] !== old[path]).map(path => [path, files[path]]));
      if (!permittedChange(delta, edits) || candidateTree(repository, parent, delta, edits) !== tree)
        throw Error("Unreviewed rework");
      return { parent, tree, delta };
    } finally { before.dispose(); }
  } finally { source.dispose(); }
}

export async function buildCandidate(host: CheckoutHost, lease: Lease, driver: (reply?: ToolReply) => unknown) {
  try {
    const a = checkoutAuthority(host, lease, false);
    if (!a || lease.execution.phase !== "build") return hold("eligibility");
    const brief = builderInput(a);
    if (!brief) return hold("specification");
    if (!reviewedChecks(a)) return hold("setup");
    const source = prepareTree(a.repository, a.profile.commit, [a.origin.specification.path]);
    try {
      if (assessmentRevision(source.read(a.origin.specification.path)) !== brief.revision) return hold("specification");
    } finally { source.dispose(); }
    const checkout = await runCheckout(host, lease, driver, brief.content);
    if (checkout.status !== "finished" || !permittedChange(checkout.changes, a.profile.edits)) return hold("scope");
    const { execution, changes } = checkout;
    if (!current(host, lease, a, brief.checked)) return hold("eligibility");
    const { parent, tree, delta } = candidate(a, changes);
    const files = Object.fromEntries(Object.entries(delta).map(([path, text]) => [path, digest(text)]));
    const frozen: Frozen = { parent, tree, files, content: checkout.tree, checked: brief.checked,
      worker: a.worker, checkout: checkout.reference, execution, previous: a.prior.at(-1)?.execution.attempt };
    const store = journal(a, execution);
    if (!store.append(0, { frozen }, Date.now())) return hold("recovery");
    const isolated = materialise(a, changes);
    let verification: Verification | undefined;
    try {
      if (fingerprint(isolated.snapshot()) !== frozen.content) return hold("changed");
      verification = await verifyFrozen(a, execution, isolated, { tree }, () => current(host, lease, a, frozen.checked));
    } finally { isolated.dispose(); }
    // Never retain suspect file contents. Failed attempts keep their path,
    // content and tree identities and the verifier's original outcomes.
    if (!verification || !store.append(1, { frozen, verification, ...(verification.ok && { changes }) }, Date.now()))
      return hold("evidence");
    if (!verification.ok) return status(verification);
    if (!verified(a, verification) || !current(host, lease, a, frozen.checked)) return hold("evidence");
    return { status: "verified" as const, frozen, reference: fingerprint([frozen, verification]) };
  } catch { return hold("recovery"); }
}

// Re-open the private snapshot by the current execution. Never use a tree,
// parent, patch, test result or prior green attempt supplied by the caller.
function reopen(host: CheckoutHost, lease: Lease) {
  const a = checkoutAuthority(host, lease);
  if (!a || lease.execution.phase !== "build" || !reviewedChecks(a)) return;
  const store = journal(a, lease.execution), entry = store.read();
  const summary = checkoutRecord(host, lease);
  if (!entry || !summary || !("reference" in summary)) return;
  const { frozen, verification, changes } = entry.value;
  if (!changes || !verification || summary.reference !== frozen.checkout || summary.tree !== frozen.content ||
      frozen.checked !== builderInput(a)?.checked || frozen.worker !== a.worker ||
      !verified(a, verification) || verification.sha !== frozen.tree) return;
  const { parent, tree, delta } = candidate(a, changes);
  if (frozen.parent !== parent || frozen.tree !== tree || !current(host, lease, a, frozen.checked)) return;
  return { a, store, entry, frozen, changes, delta, verification };
}

// Scoped handoff to the local commit service. No capability to push.
export function verifiedCandidate(host: CheckoutHost, lease: Lease, expectedCommit?: string) {
  try {
    const state = reopen(host, lease);
    if (!state || state.entry.version !== 2 && (!expectedCommit || state.entry.value.commit !== expectedCommit ||
        !state.entry.value.bound?.ok)) return;
    const { frozen, verification, delta } = state;
    return { frozen, changes: delta, reference: fingerprint([frozen, verification]),
      checks: verification.results.map(r => r.observation) };
  } catch { return; }
}

// Re-run every requirement against the actual commit. This also covers
// checks whose applicability cannot be settled until a commit exists.
export async function bindCandidate(host: CheckoutHost, lease: Lease, commit: string) {
  try {
    const state = reopen(host, lease);
    if (!state) return hold("evidence");
    const { a, store, frozen, changes, entry } = state;
    const matches = () => matchesCandidate(a.repository, frozen.parent, frozen.tree, commit);
    if (!matches()) return hold("changed");
    if (entry.value.commit) {
      if (entry.value.commit !== commit || !entry.value.bound) return hold("recovery");
      return entry.value.bound.ok && verified(a, entry.value.bound) && current(host, lease, a, frozen.checked) ?
        { status: "bound" as const, reference: fingerprint(entry.value) } : hold("evidence");
    }
    const pending = { ...entry.value, commit };
    if (!store.append(2, pending, Date.now())) return hold("recovery");
    const isolated = materialise(a, changes, commit);
    let bound: Verification | undefined;
    try {
      if (fingerprint(isolated.snapshot()) !== frozen.content) return hold("changed");
      bound = await verifyFrozen(a, frozen.execution, isolated, { tree: frozen.tree, commit },
        () => current(host, lease, a, frozen.checked));
    } finally { isolated.dispose(); }
    if (!bound || !matches() || !current(host, lease, a, frozen.checked)) return hold("changed");
    const value = { ...pending, bound };
    if (!store.append(3, value, Date.now())) return hold("recovery");
    if (!bound.ok) return status(bound);
    if (!verified(a, bound)) return hold("evidence");
    return { status: "bound" as const, reference: fingerprint(value) };
  } catch { return hold("recovery"); }
}

// #248 must additionally check metadata, policy and the live destination.
// Even a matched recording cannot be treated as a publication decision.
export function boundCandidate(host: CheckoutHost, lease: Lease, commit: string) {
  try {
    const state = reopen(host, lease);
    if (!state) return;
    const { a, entry, frozen } = state, { bound } = entry.value;
    if (!bound || entry.value.commit !== commit || bound.sha !== commit || !verified(a, bound) ||
        !matchesCandidate(a.repository, frozen.parent, frozen.tree, commit) || !current(host, lease, a, frozen.checked)) return;
    return { frozen, commit, reference: fingerprint(entry.value), checks: bound.results.map(r => r.observation) };
  } catch { return; }
}

// Private, read-only attempt history. Earlier evidence does not attest to a
// replacement tree. The review UI uses the existing scoped #243 projection.
export function candidateHistory(host: CheckoutHost, lease: Lease) {
  try {
    const a = checkoutAuthority(host, lease, false);
    if (!a || lease.execution.phase !== "build") return [];
    return [...a.prior.map(p => p.execution), lease.execution].flatMap(e => {
      if (e.phase !== "build") return [];
      const row = journal(a, e).read()?.value;
      if (!row) return [];
      const { frozen, verification, bound } = row;
      return [{ frozen, verification, bound }];
    });
  } catch { return []; }
}

// The full changed paths against the original base, including rework.
// The deltas against an intermediate commit may omit unchanged edits.
export function publishedPaths(a: Pick<Authority,"cfg"|"origin">, p: PublicationRecord) {
  const value = journal(a,p.execution).read()?.value;
  if (!value?.changes || value.commit !== p.head || value.frozen.tree !== p.tree ||
      p.reference !== fingerprint([p.binding,fingerprint(value),p.rows,p.pull])) return;
  return Object.keys(value.changes).sort();
}

// Resolve only the commit-specific originals behind the exact #248
// publication reference. Never return edits or the private checkout.
export function publishedChecks(a: Pick<Authority, "cfg" | "origin">, p: PublicationRecord) {
  const value = journal(a, p.execution).read()?.value;
  if (!value?.bound?.ok || value.commit !== p.head || value.bound.sha !== p.head ||
      value.frozen.checked !== p.checked || value.frozen.parent !== p.parent || value.frozen.tree !== p.tree ||
      p.reference !== fingerprint([p.binding, fingerprint(value), p.rows, p.pull])) return;
  return value.bound.results.map(r => r.observation);
}
