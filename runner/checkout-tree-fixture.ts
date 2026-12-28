// Host-provisioned local objects for the OFF rehearsal. No GitHub remote,
// checkout filters or inherited credentials.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { pilotGit } from "./workbench-release-sources.ts";

export function checkoutRepository(t: TestContext, files: Record<string, string>) {
  // Git for Windows needs to lock refs in a writable checkout directory.
  const repository = mkdtempSync(join(process.platform === "win32" ? process.cwd() : tmpdir(), "sf-source-"));
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  const git = (args: string[], input?: string) => pilotGit(repository, args, input).toString().trim();
  git(["init", "--quiet", "--bare", "--object-format=sha1", "--initial-branch=main", "--template="]);
  for (const [path, body] of Object.entries(files)) {
    const blob = git(["hash-object", "-w", "--stdin"], body);
    git(["update-index", "--add", "--cacheinfo", "100644", blob, path]);
  }
  const commit = git(["commit-tree", git(["write-tree"]), "-m", "Synthetic OFF checkout"]);
  git(["update-ref", "refs/heads/main", commit]);
  return { repository, commit };
}
