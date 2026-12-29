// Private, read-only call from the installed assistant, never an HTTP route.
// The admin already has the repository reader. Return just the comparison,
// using the same identity and completion checks as the signed-in editor.
import { createServer } from "node:net";
import { issueSocket, type IssueCheck } from "../runner/workbench-bridge.ts";
import type { Config } from "../runner/config.ts";
import { GITHUB_LOGIN } from "../runner/issues.ts";
import { fingerprint } from "../runner/security-action-storage.ts";
import { checkedEffects } from "../runner/shell.ts";
import { assistanceStatus } from "../runner/workbench-routing.ts";
import { validItem } from "../runner/workbench-source-selection.ts";
import { workspacePrincipal } from "./workspace-access.ts";
import { documentSources } from "./workspace-document-api.ts";
import { projectGenerations } from "./workspace-store.ts";

export async function issueCurrent(load: () => Config, { actor, item, binding }: IssueCheck, read = documentSources) {
  if (typeof actor !== "string" || !GITHUB_LOGIN.test(actor) || item?.type !== "issue" || Object.hasOwn(item, "revision") ||
      !validItem({ ...item, revision: fingerprint(item) })) return false;
  function access(cfg: Config) {
    const member = workspacePrincipal(cfg, actor);
    return member?.revision === binding && projectGenerations(cfg, binding).get(item.project) === item.generation &&
      member.repositories.some(r => r.repo === item.repo && r.answer && r.projects.includes(item.project)) &&
      assistanceStatus(cfg, undefined, { member, project: item.project }).reason === "provider";
  }
  const cfg = load();
  if (!access(cfg)) return false;
  const { sources, incomplete } = await checkedEffects(() => {
    if (!access(load())) throw Error("Issue access unavailable");
  }, () => read(cfg, item.repo, [item.number]));
  const [row] = sources;
  return !incomplete && sources.length === 1 && row.type === "issue" && !row.terminal && row.repo === item.repo &&
    row.number === item.number && row.sourceId === item.sourceId && row.repoId === item.repoId &&
    row.sourceRevision === item.sourceRevision && access(load());
}

export function serveIssueChecks(load: () => Config, path = issueSocket, read = documentSources) {
  const server = createServer(socket => {
    let line = "";
    socket.setEncoding("utf8");
    socket.on("error", () => socket.destroy());
    socket.setTimeout(12000, () => socket.destroy());
    socket.on("data", async chunk => {
      line += chunk;
      if (line.length > 4096) return socket.destroy();
      if (!line.endsWith("\n")) return;
      socket.removeAllListeners("data");
      try {
        const ok = await issueCurrent(load, JSON.parse(line), read);
        socket.end(JSON.stringify(ok) + "\n");
      } catch { socket.destroy(); }
    });
  });
  return new Promise<typeof server>((resolve, reject) => {
    server.on("error", reject);
    server.listen({ path, exclusive: true }, () => resolve(server));
  });
}
