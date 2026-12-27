// Test and loopback data only. The two guide files live in different OFF
// projects. Their repositories and identities exist only in this fixture.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { recordFossAccess } from "./foss-access.ts";
import { assistanceFixture } from "./foss-assistance-fixture.ts";
import { fingerprint } from "./security-action-storage.ts";
import { a, b, ra, rb } from "./security-adoption-fixture.ts";
import { digest } from "./security-manifest.ts";
import type { Handling } from "./security-provenance.ts";
import { selectionPins, type SavedSelection } from "./workbench-source-selection.ts";
import type { Release, SourceHost, SourcePin, SourcePlan } from "./workbench-source-policy.ts";
import { releaseBinding, workbenchSources } from "./workbench-sources.ts";

export const endpoint = "Each road endpoint must match a neighbouring endpoint within one metre.";
export const coverage = "A local match does not establish network-wide connectivity.";
export const explanation = "Endpoint matching checks neighbouring road ends. It does not prove network-wide connectivity.";

export function sourceFixture(t?: TestContext, draft = true, recipient?: string) {
  const f = assistanceFixture(t, { adopt: false });
  const { session, binding, now, cfg } = f;
  if (recipient) session.destination = recipient;
  const { actor, service, destination, provider, model, audience, deployment, installation, expiresAt } = session;
  const item = draft ? { type: "draft" as const, project: a, generation: binding, owner: actor, id: randomUUID(),
    revision: fingerprint(["draft", 1]) } : structuredClone(f.item);
  const handling: Handling = { categories: ["public"], obligations: [], destinations: [destination], audiences: [audience] };
  const bodies = new Map([
    ["ends", "Roads — endpoint checks\n" + endpoint + "\nMore examples follow."],
    ["coverage", "Limits\n" + coverage + "\nSee also graph traversal."],
    ["road-issue", "Check the crossings at intersections."],
  ]);
  const file = (id: string, path: string, project: string, repo: string): SourcePin => ({
    kind: "file", id, project, repo, generation: binding, repoId: project === a ? "OFF" : "PORTAL",
    root: "checks", path: "checks/" + path, mode: "100644", sourceId: "blob-" + id,
    revision: (project === a ? "a" : "b").repeat(40), digest: digest(bodies.get(id)!),
    handling: structuredClone(handling), uses: ["search", "read", "model", "cite", "handover"],
  });
  const resources: SourcePin[] = [file("ends", "endpoints.md", a, ra), file("coverage", "coverage.md", b, rb), {
    id: "road-issue", kind: "issue", repo: ra, project: a, generation: binding, repoId: "OFF", sourceId: "issue-42",
    number: 42, revision: f.item.sourceRevision, digest: digest(bodies.get("road-issue")!), handling,
    uses: ["search", "read", "model", "cite"],
  }];
  const reviewed: SourcePlan = { version: 1, actor, session: draft ? randomUUID() : session.session,
    binding, service, deployment, installation, provider, model, destination, audience, expiresAt,
    item: structuredClone(item), resources, complete: true };
  const live = new Map(resources.map(r => [r.id, structuredClone(r)]));
  const grants = new Map([[ra, f.grants.revision], [rb, fingerprint(["grants", rb])]]);
  recordFossAccess(cfg, "owner", { project: b, repo: rb, generation: binding, bindingRevision: binding,
    grantRevision: grants.get(rb)!, reference: "portal-access", result: "passed" }, now());
  const selection = "What do the road network checks cover?";
  const input = { start: 0, end: selection.length, selection, instruction: "Search for 'match' and explain the limits of these checks." };
  const saved: SavedSelection = { item, kind: "saved", text: selection + "\nPRIVATE_DRAFT_SENTINEL", contributors: [] };
  const releases = new Map<string, Release>();
  function authorise() {
    const pins = selectionPins(item, saved, input);
    const selection = releaseBinding(reviewed, "selection", pins.selectionPin);
    const instruction = releaseBinding(reviewed, "instruction", pins.instructionPin);
    for (const key of [selection, instruction])
      releases.set(key, { binding: key, handling: structuredClone(handling), expiresAt });
    return { selection, instruction };
  }
  const approved = authorise();
  const host: SourceHost = {
    target: { load: () => cfg, actor, binding, project: a, resolve: () => item },
    now: t ? now : Date.now, reviewed: () => reviewed, grantRevision: repo => grants.get(repo),
    current: (id, user, caller) => user === actor && caller === service ? live.get(id) : undefined,
    load(pin) {
      const bytes = Buffer.from(bodies.get(pin.id)!);
      return pin.kind === "file" ? { kind: "file", path: pin.path, mode: pin.mode, bytes } :
        { kind: "issue", number: pin.number, bytes };
    },
    saved: () => saved, release: key => releases.get(key),
  };
  return { f, host, input, saved, live, grants, bodies, reviewed, authorise, approved, releases,
    sources: workbenchSources(host) };
}

export function sourceWalkthrough() {
  const { f, sources, input } = sourceFixture();
  try {
    const search = sources.search("match")!;
    const keys = search.matches.map(id => sources.read(id)!.key);
    const proposal = sources.propose(input, keys, search.key)!;
    if (!sources.modelInput(proposal) || keys.length !== 2) throw Error("Recording unavailable");
    const answer = sources.reply(proposal, explanation, keys)!;
    return { cleanup: f.cleanup, answer: () => sources.answer(answer), open: (token: string) => sources.open(answer, token) };
  } catch (error) { f.cleanup(); throw error; }
}
