// Synthetic OFF document registry. All text stays inside the fixture. The
// recording receiver sees only permitted payloads. A UI selection picks a
// prebuilt immutable root, never a list of inputs from which to infer lineage.
import { a, ra } from "./security-adoption-fixture.ts";
import {
  derivativeRecord, sourceRecord, sourceRef, type Handling, type CurrentSource,
  type ProvenanceRecord, type SourceKind, type SourceScope,
} from "./security-provenance.ts";

export const scenarios = ["guide", "combined", "branch", "export", "unknown"];
export const itemScope = { repo: ra, issue: 42, projects: [a] };
export const guide = "OFF road-network guide. Check connectivity at the end of each road segment.";
const team: Handling = {
  categories: ["internal"], obligations: ["team-only"], audiences: ["engine-team"], destinations: ["example-review-space"],
};
const restricted: Handling = {
  categories: ["customer", "sensitive"], obligations: ["customer-terms", "no-sharing"],
  audiences: ["engine-team"], destinations: ["private-room"],
};

export function sourceFixture() {
  const registry = new Map<string, ProvenanceRecord>();
  const live = new Map<string, CurrentSource>();
  const samples = new Map<string, { root: ReturnType<typeof sourceRef>; payload: Uint8Array }>();

  function remember(row: ProvenanceRecord, content: string, sample?: string) {
    registry.set(row.id, row);
    const { authority, revision, fingerprint, handling } = row;
    live.set(row.id, structuredClone({ authority, revision, fingerprint, handling, access: true }));
    const root = sourceRef(row);
    if (sample) samples.set(sample, { root, payload: Buffer.from(content) });
    return root;
  }
  function attach(id: string, content: string, handling: Handling, sample?: string, scope: SourceScope = itemScope) {
    return remember(sourceRecord({ id, content, handling, scope, authority: "library", revision: "1" }), content, sample);
  }
  const first = attach("road-guide", guide, team, "guide");
  const excerpt = "OFF_CUSTOMER_SENTINEL — retain the access restriction";
  const prefix = "Fictional annex. § 1\n";
  const parentContent = prefix + excerpt + "\nOther terms";
  const parent = attach("annex", parentContent, restricted);
  const common = { authority: "workspace", revision: "1", scope: itemScope };
  const fragment = remember(derivativeRecord({
    ...common, id: "fragment", kind: "excerpt", content: excerpt, parentContent, inputs: [parent],
    selection: { start: Buffer.byteLength(prefix), end: Buffer.byteLength(prefix + excerpt) }, handling: restricted,
  }), excerpt);
  const connected = [first, fragment];
  function derive(kind: Exclude<SourceKind, "source" | "excerpt">, content: string,
                  inputs: typeof connected, sample?: string) {
    return remember(derivativeRecord({ ...common, id: kind, kind, content, inputs, handling: team }), content, sample);
  }
  const prompt = derive("prompt", guide + "\n" + excerpt, connected, "combined");
  const summary = derive("summary", "Check local road access.", [prompt]);
  const copy = derive("copy", "Road access checks", [summary]);
  const branch = derive("branch", "Branch with no visible attachment", [copy], "branch");
  derive("export", "Road access, proposed publication", [branch], "export");
  attach("pending", "Unclassified note", { ...team, categories: [] }, "unknown");
  return { live, registry, samples, attach, connected };
}
