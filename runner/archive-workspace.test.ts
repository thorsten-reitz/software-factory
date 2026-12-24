import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Files } from "./archive-files.ts";
import { BUNDLE, GIT_INFO, captureGit, configureOrigin, readGitInfo, rebuildGit, restoreWorkingTree } from "./archive-git.ts";

test("#103 a rebuilt private checkout passes the container's resume check before any new work", t => {
  const root = mkdtempSync(join(tmpdir(), "sf-activation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const original = join(root, "workspace"), restored = join(root, "restored");
  mkdirSync(original);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@example.org",
    ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  git(original, "init", "-q", "-b", "factory/7");
  git(original, "remote", "add", "origin", "https://wrong.example/old.git");
  writeFileSync(join(original, "tracked"), "local commit");
  git(original, "add", "tracked");
  git(original, "commit", "-qm", "local");
  writeFileSync(join(original, "tracked"), "staged");
  git(original, "add", "tracked");
  writeFileSync(join(original, "tracked"), "unstaged");
  writeFileSync(join(original, "new file"), "untracked");
  if (process.platform !== "win32") chmodSync(join(original, "new file"), 0o644);

  const cli = join(import.meta.dirname, "../image/bin/factory-checkpoint.mjs");
  const invoke = (work: string, mode: string, expected = "") => execFileSync(process.execPath, [cli, mode], {
    env: { ...process.env, FACTORY_WORK: work, ATTEMPT: "one", BRANCH: "factory/7", RESUME_WORKSPACE: expected }, stdio: "pipe",
  });
  const mount = (workspace: string) => {
    const dir = mkdtempSync(join(root, "work-"));
    symlinkSync(workspace, join(dir, "repo"), "junction");
    return dir;
  };
  const before = mount(original);
  invoke(before, "--observe");
  const fingerprint = JSON.parse(readFileSync(join(before, "workspace.json"), "utf8")).git.fingerprint;
  const files = new Files();
  captureGit(root, files);
  const bytes = (name: string) => Buffer.from(files.entries.find(e => e.path === name)!.data, "base64");
  const info = readGitInfo(bytes(GIT_INFO));
  const parseModes = (untrackedModes: unknown) => readGitInfo(Buffer.from(JSON.stringify({ ...info, untrackedModes })));
  assert.equal(parseModes(undefined).untrackedModes, undefined); // earlier v1
  for (const bad of [[["../outside", 0o644]], [["new file", 0o4644]], [["tracked", 0o600]], [["f", 1], ["f", 1]]])
    assert.throws(() => parseModes(bad));

  assert.ok(rebuildGit(restored, info, bytes(BUNDLE), undefined, restoreWorkingTree(restored, info, files.entries, true)));
  assert.equal(git(restored, "remote"), "");
  assert.throws(() => configureOrigin(restored, "foo/../bar", info.prerequisites));
  configureOrigin(restored, "one/example", info.prerequisites);
  assert.equal(git(restored, "remote", "get-url", "origin"), "https://github.com/one/example.git");
  assert.throws(() => configureOrigin(restored, "other/repo", info.prerequisites));
  assert.equal(git(restored, "show", "HEAD:tracked"), "local commit");
  assert.equal(git(restored, "show", ":tracked"), "staged");
  assert.equal(readFileSync(join(restored, "tracked"), "utf8"), "unstaged");
  if (process.platform !== "win32") assert.equal(statSync(join(restored, "new file")).mode & 0o777, 0o644);
  const after = mount(restored);
  invoke(after, "--verify", fingerprint);
  writeFileSync(join(restored, "new file"), "modified");
  assert.throws(() => invoke(after, "--verify", fingerprint));
});
