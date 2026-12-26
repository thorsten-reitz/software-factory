// A GitHub Release is a discovery pointer. Only this separately signed
// statement can attest the exact commit, bytes, scope and independent review.
import { createHash, createPublicKey, verify } from "node:crypto";
import { REPO_NAME } from "./config.ts";
import { canonicalJSON, parseCatalogueJSON } from "./security-catalogue.ts";
import { checkShape, type Schema } from "./security-catalogue/shape.ts";
import { policyActions, type PolicyInputs } from "./security-revisions.ts";
import type { Coverage } from "./security-payload.ts";
import type { ReleaseHeader, ReleaseSource } from "./security-release.ts";

type Pin = { tag: string; commit: string };
export type PolicySource = ReleaseSource & {
  anchor: Pin; issuer: string; audience: string; publicKey: string; projects: string[];
  /** Reviewed host exception only. Never read this list from a signed payload. */
  allowAuthorSignoff?: string[];
  /** One trusted source for reusable rules per organisation. Explicit projects take precedence. */
  experimentOrganisation?: string;
};
export type Statement = Pin & {
  format: "factory-policy-release/v1" | "factory-policy-release/v2"; issuer: string; audience: string; source: string;
  repo: string; repoId: number; issuedAt: number;
  previous?: Pin & { digest: string };
  notices: NonNullable<PolicyInputs["notices"]>;
  bundle?: {
    sha256: string; coverage: Coverage; effectiveAt: number; expiresAt: number;
    approval: { author: string; reviewer: string; projects: string[]; approvedAt: number; expiresAt: number };
  };
};
export type Verified = { statement: Statement; digest: string; header: ReleaseHeader };

export const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
export function ensure(condition: unknown): asserts condition {
  if (!condition) throw new Error("Policy verification failed");
}

const object = (properties: Record<string, Schema>, optional: string[] = []): Schema => ({
  type: "object", properties, required: Object.keys(properties).filter(k => !optional.includes(k)), additionalProperties: false,
});
const array = (items: Schema, minItems = 0, uniqueItems = false): Schema =>
  ({ type: "array", items, minItems, maxItems: 4096, uniqueItems });
const string = (pattern: string, maxLength = 128): Schema => ({ type: "string", pattern, maxLength });
const id = string("^[a-zA-Z0-9][a-zA-Z0-9._:-]*$", 100);
const project = string("^[a-z0-9][a-z0-9._-]*$");
const repo = string(REPO_NAME.source, 140);
const projects = array(project, 1, true);
const time: Schema = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const positive = { ...time, minimum: 1 };
const hash = string("^[a-f0-9]{64}$");
const release = { tag: string("^v[0-9]+[.][0-9]+[.][0-9]+$", 64), commit: string("^[a-f0-9]{40}$") };
const coverage = object({
  bindingRevision: id, compatibility: id,
  mandatoryBaseline: object({ id, revision: positive }),
  targets: array(object({ project, repositories: array(repo, 0, true), offerings: array(project, 0, true) }), 1),
}, ["mandatoryBaseline"]);
const empty: Schema = { type: "array", minItems: 0, maxItems: 0, items: project };
const experiments = object({
  compatibility: id, mandatoryBaseline: object({ id, revision: positive }), targets: empty,
  experimentRule: object({
    id, revision: positive, organisation: project,
    allowedData: array({ type: "string", enum: ["public", "synthetic", "internal"] }, 1, true),
  }),
});
const envelope = (automatic: boolean) => object({
  signature: string("^[A-Za-z0-9_-]{86}$"),
  manifest: object({
    format: { type: "string", const: automatic ? "factory-policy-release/v2" : "factory-policy-release/v1" },
    source: id, issuer: id, audience: id, repo, repoId: positive, issuedAt: time,
    ...release, previous: object({ ...release, digest: hash }),
    notices: array(object({
      type: { type: "string", enum: ["withdraw", "require"] }, revision: release.commit,
      project: automatic ? { type: "string", const: "*" } : project, repo, action: { type: "string", enum: [...policyActions] }, effectiveAt: time,
    }, ["repo", "action"])),
    bundle: object({
      sha256: hash, coverage: automatic ? experiments : coverage, effectiveAt: time, expiresAt: positive,
      approval: object({ author: id, reviewer: id, projects: automatic ? empty : projects, approvedAt: time, expiresAt: positive }),
    }),
  }, ["bundle", "previous"]),
});

export function verifyRelease(source: PolicySource, name: string, header: ReleaseHeader, now: number): Verified {
  ensure(typeof header.body === "string" && Buffer.byteLength(header.body) <= 128 * 1024);
  const parsed = parseCatalogueJSON(Buffer.from(header.body));
  const automatic = (parsed as { manifest?: Statement })?.manifest?.format === "factory-policy-release/v2";
  checkShape(envelope(automatic), parsed, "release");
  const { signature, manifest: m } = parsed as { signature: string; manifest: Statement };
  const key = createPublicKey(source.publicKey);
  const message = canonicalJSON(m);
  const bytes = Buffer.from(signature, "base64url");
  ensure(key.asymmetricKeyType === "ed25519" && bytes.toString("base64url") === signature &&
    verify(null, Buffer.from(message), key, bytes));
  ensure(m.source === name && m.issuer === source.issuer && m.audience === source.audience &&
    m.repo.toLowerCase() === source.repo.toLowerCase() && m.repoId === source.repoId &&
    m.tag === header.tag && m.commit === header.commit && m.issuedAt <= now);
  ensure(m.bundle || m.notices.length);
  if (automatic) {
    ensure(source.experimentOrganisation && (!m.bundle ||
      m.bundle.coverage.experimentRule?.organisation === source.experimentOrganisation));
  } else for (const notice of m.notices) ensure(source.projects.includes(notice.project));
  if (m.bundle) {
    const { approval, coverage, effectiveAt, expiresAt } = m.bundle;
    const ids = coverage.targets.map(t => t.project);
    ensure(approval.author.toLowerCase() !== approval.reviewer.toLowerCase() &&
      approval.approvedAt <= m.issuedAt && approval.expiresAt > Math.max(effectiveAt, m.issuedAt) &&
      expiresAt > Math.max(effectiveAt, m.issuedAt) && new Set(ids).size === ids.length &&
      ids.every(p => source.projects.includes(p)) && ids.sort().join("/") === [...approval.projects].sort().join("/"));
  }
  return { header, statement: m, digest: digest(message) };
}

export function follows(older: Verified, newer: Verified) {
  const { previous, issuedAt, tag } = newer.statement;
  ensure(previous?.digest === older.digest && previous.commit === older.header.commit &&
    previous.tag === older.header.tag && issuedAt >= older.statement.issuedAt);
  const from = previous.tag.slice(1).split(".").map(BigInt);
  const to = tag.slice(1).split(".").map(BigInt);
  const changed = to.findIndex((v, i) => v !== from[i]);
  ensure(changed !== -1 && to[changed] > from[changed]);
}
