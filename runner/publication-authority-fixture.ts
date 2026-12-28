// Synthetic exact reviews only. All check results come from the #246
// verifier in the integration exercise, never from this policy provider.
import { checkoutAuthority, type CheckoutHost } from "./checkout-scope.ts";
import type { Lease } from "./pickup-scope.ts";
import type { PublicationPolicy } from "./publication-authority.ts";
import type { PublicationEffect } from "./publication-effects.ts";
import { fingerprint } from "./security-action-storage.ts";
import { canonicalJSON } from "./security-catalogue.ts";
import { derivativeRecord, sourceRecord, sourceRef, type Handling } from "./security-provenance.ts";
import { policyWorkItem } from "./security-work-item.ts";

export function publicationPolicyFixture(host: CheckoutHost, lease: Lease) {
  const a = checkoutAuthority(host, lease, false);
  if (!a) throw Error("Fixture checkout unavailable");
  const { origin, profile, revision } = a;
  const { issue: { repo, number }, projects } = origin;
  const at = Date.now(), expiresAt = at + 3600000;
  const controls = { disclosure: true, source: true, audience: "public", restricted: false, expired: false,
    allow: true, stale: false, evidence: true, enforced: true, blocked: undefined as PublicationEffect["kind"] | undefined };
  const reviewed = new Map<string, string>();
  const policy: PublicationPolicy = {
    decide(effect, { operation, scope, policy, evidence, facts }) {
      const allow = controls.allow && effect.kind !== controls.blocked;
      return { format: "factory-engineering-decision/v1", issuedAt: at, expiresAt, operation, scope, policy,
        evidence: controls.evidence ? evidence : fingerprint("stale proof"),
        coverage: controls.enforced ? "enforced" : "observation-only", outcome: allow ? "allow" : "hold",
        rules: facts.map(({ control }) => ({ control, required: true })),
        reasons: allow ? [] : ["policy"], actions: allow ? [] : ["review"] };
    },
    current: row => ({ ...row, access: controls.source,
      ...(controls.restricted && { flags: { categories: ["customer"] } }) }),
    review(effect) {
      const { key, kind, destination, changes, metadata, title, body } = effect;
      const sourceRevision = kind === "commit" ? effect.tree : effect.head;
      const scope = { repo, issue: number, projects };
      const handling: Handling = { categories: ["synthetic"], obligations: [],
        audiences: [controls.audience], destinations: [destination] };
      const common = { scope, handling, authority: "off-recorder", revision: sourceRevision };
      const details = sourceRecord({ ...common, id: fingerprint(["details", key]),
        content: canonicalJSON({ metadata, title, body }) });
      const originals = Object.keys(changes ?? {}).map(path => profile.files.find(f => f.path === path)!.source);
      const files = Object.values(changes ?? {}).map((content, i) => derivativeRecord({ ...common,
        kind: "branch", id: originals[i].id, content, inputs: [sourceRef(originals[i])] }));
      if (kind === "create" || kind === "update") {
        files.push(profile.files.find(f => f.path === origin.specification.path)!.source);
      }
      const root = derivativeRecord({ ...common, kind: "summary", id: fingerprint(["publication", key]),
        content: canonicalJSON(effect), inputs: [details, ...files].map(sourceRef) });
      if (!reviewed.has(key)) reviewed.set(key, root.fingerprint);
      const payloadDigest = controls.stale ? fingerprint("older payload") : reviewed.get(key)!;
      return { sources: [root, details, ...files, ...originals],
        disclosure: !controls.disclosure ? [] : projects.map(project => ({
          bindingRevision: revision, project, projectRevision: "FOSS:1", repo,
          workItem: policyWorkItem(repo, "issue", number), measure: { id: "FOSS-DISCLOSURE", revision: 1 },
          at, expiresAt: controls.expired ? at : expiresAt, reviewer: "author", source: "disclosure-review",
          kind: "manual-review", result: "passed",
          inputs: { operation: kind, sourceRevision, destination, audience: controls.audience, payloadDigest },
        })) };
    },
  };
  return { policy, controls };
}
