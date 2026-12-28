// Pinned human reads for #135, including old revisions even after they
// leave the short comparison list. The seal proves observation, never access.
import { activeWorkspace, projectGenerations } from "../admin/workspace-store.ts";
import { membershipsFor } from "../admin/workspace-map.ts";
import { currentConfig, type Config } from "./config.ts";
import { watchPath, type WatchReader } from "./context-watch.ts";
import { boundWatch, matchesSignature, stillCurrent, watchScope, watchSignature } from "./context-watch-access.ts";
import { watchStore } from "./context-watch-store.ts";
import { fingerprint } from "./security-action-storage.ts";
import { sourceContent, underRoot } from "./workbench-source-content.ts";
import type { SourcePin } from "./workbench-source-policy.ts";

export type WatchPin = {
  id: string; binding: string; commit: string; path: string;
  start?: number; end?: number;
};
export type PassageRef = WatchPin & { digest: string; seal: string };
type Destination = { project: string; generation: string; revision: string };

export function watchFileId(binding: string, path: string) {
  return fingerprint(["context-file/v1", binding, path]);
}

// Shared by exact reads and the bounded notebook scan. Seal only the
// canonical fields of an inspected file, never additional caller input.
export function passageReference(secret: string, pin: WatchPin, digest: string): PassageRef {
  const { id, binding, commit, path, start, end } = pin;
  const fields = { id, binding, commit, path, start, end, digest };
  return { ...fields, seal: watchSignature(secret, "passage", fields) };
}

// A cached #228 search or citation still needs a live binding at every
// policy check, in addition to the provider's own current ACL and evidence.
export function currentWatchFile(cfg: Config, actor: string, pin: SourcePin) {
  if (pin.kind !== "file" || !pin.watch?.id.startsWith("context:")) return false;
  const id = pin.watch.id.slice("context:".length);
  const scope = watchScope(cfg, id, actor);
  if (!scope?.read || scope.shared || scope.source.offering !== pin.watch.offering ||
      scope.source.repo !== pin.repo || String(scope.source.repoId) !== pin.repoId) return false;
  const state = watchStore(cfg, id).read();
  return !!state && boundWatch(scope, state) && state.commit === pin.revision &&
    ["current", "updated"].includes(state.health) && state.target.root === pin.root &&
    underRoot(pin.path, pin.root) && /\.(md|markdown)$/i.test(pin.path) && pin.sourceId === watchFileId(state.binding, pin.path);
}

// A host preparing a briefing for another project must supply the current
// destination. It receives no permission to publish or to invoke a model.
export async function watchedPassage(cfg: Config, reader: WatchReader, secret: string,
    actor: string, pin: WatchPin | PassageRef, destination?: Destination) {
  const { id, binding, commit, path, start, end } = pin;
  const scope = watchScope(cfg, id, actor), isRef = "seal" in pin;
  if (!scope?.read || !watchPath(path) || !/\.(md|markdown)$/i.test(path) ||
      typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit) || destination && !isRef) return;
  const store = watchStore(cfg, id);
  const state = store.read();
  if (!state || !boundWatch(scope, state) || state.binding !== binding ||
      !["current", "updated"].includes(state.health)) return;
  const full = state.target.root ? state.target.root + "/" + path : path;
  if (!underRoot(full, state.target.root)) return;
  if (isRef) {
    if (!matchesSignature(pin.seal, passageReference(secret, pin, pin.digest).seal)) return;
  } else if (commit !== state.commit && !state.history.includes(commit)) return;

  function current() {
    const live = currentConfig(cfg);
    if (!stillCurrent(live, id, scope!, actor) || store.read()?.version !== state!.version) return false;
    if (!destination) return true;
    const { revision, map } = activeWorkspace(live);
    return revision === destination.revision &&
      projectGenerations(live, revision).get(destination.project) === destination.generation &&
      membershipsFor(map, actor).some(p => p.id === destination.project && p.role !== "auditor" &&
        (!scope!.source.offering || p.offerings.some(o => o.id === scope!.source.offering)));
  }
  async function permitted() {
    const permission = await reader.permission(scope!.source, actor);
    return (permission === "read" || permission === "write") && current();
  }
  if (!current() || !await permitted()) return;
  const bytes = await reader.document(scope.source, state.target, commit, path);
  if (bytes === undefined || !await permitted()) return;
  const doc = sourceContent({ kind: "file", path: full, mode: "100644", bytes: Buffer.from(bytes) });
  const { digest } = doc;
  if (isRef && digest !== pin.digest) return;
  const text = start === undefined && end === undefined ? doc.text : doc.read(start, end);
  const reference = passageReference(secret, pin, digest);
  return { text, path, commit, reference,
    // The reviewed #228 host must resolve the exact tree entry, principal
    // and service grants, handling, uses and #133 evidence independently.
    source: !scope.source.offering || scope.shared ? undefined :
      { watch: { id: "context:" + id, offering: scope.source.offering }, repo: scope.source.repo,
      repoId: String(scope.source.repoId), sourceId: watchFileId(binding, full),
      root: state.target.root, path: full, revision: commit, digest } };
}
