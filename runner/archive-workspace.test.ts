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

test("a file that Git only converts on checkout is neither captured nor scanned; a real change to it still is", t => {
  const root = mkdtempSync(join(tmpdir(), "sf-converted-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  mkdirSync(join(workspace, "tools"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@example.org",
    ...args], { cwd: workspace, encoding: "utf8", stdio: "pipe" }).trim();
  // Ordinary code in a pushed script, as in the Maven wrapper: the heuristic scan would take it for a credential
  const script = "@REM wrapper\r\nString password = System.getenv(\"MVNW_PASSWORD\");\r\n";
  const put = (path: string, text: string | Buffer) => writeFileSync(join(workspace, path), text);
  git("init", "-q", "-b", "factory/7");
  put(".gitattributes", "* text=auto eol=lf\n*.cmd text eol=crlf\n*.txt text working-tree-encoding=UTF-16LE eol=lf\n");
  put("mvnw.cmd", script);
  put("tools/run.cmd", "echo one\r\necho two\r\n");
  put("tools/mixed.cmd", "echo one\r\necho two\r\n");
  put("tools/note.txt", Buffer.from("note\n", "utf16le"));
  put("plain", "text\n");
  git("add", ".");
  git("commit", "-qm", "pushed");
  git("update-ref", "refs/remotes/origin/factory/7", "HEAD");
  assert.ok(!git("cat-file", "blob", "HEAD:mvnw.cmd").includes("\r"), "stored with LF");

  const capture = () => {
    const files = new Files();
    captureGit(root, files);
    const bytes = (name: string) => Buffer.from(files.entries.find(e => e.path === name)!.data, "base64");
    return { files, bytes, info: readGitInfo(bytes(GIT_INFO)) };
  };
  assert.deepEqual(capture().info.tracked, []);

  put("tools/run.cmd", "echo one\r\necho three\r\n");
  put("tools/mixed.cmd", "echo one\necho two\r\n"); // Git reports no change, but a checkout would not give these bytes
  put("plain", "text\r\n");
  const { files, bytes, info } = capture();
  assert.deepEqual(info.tracked, ["plain", "tools/mixed.cmd", "tools/run.cmd"]);
  assert.ok(!files.entries.some(e => e.path === "workspace/mvnw.cmd"));

  // Without the converted files in the archive, the restored working tree still has the same bytes
  const base = join(root, "base"), restored = join(root, "restored");
  git("clone", "-q", "--mirror", "--no-hardlinks", workspace, base);
  assert.ok(rebuildGit(restored, info, bytes(BUNDLE), base, restoreWorkingTree(restored, info, files.entries, true)));
  for (const path of ["mvnw.cmd", "tools/run.cmd", "tools/mixed.cmd", "tools/note.txt", "plain"])
    assert.deepEqual(readFileSync(join(restored, path)), readFileSync(join(workspace, path)), path);

  // The scan stays as strict as before for everything that is not on GitHub
  put("mvnw.cmd", script + "set TOKEN=" + "ghp_" + "x".repeat(36) + "\r\n");
  assert.throws(capture, /credential/);
  put("mvnw.cmd", script);
  put("plain", "text\n");
  put("tools/run.cmd", "set PASSWORD=" + "unpushed-value\r\n");
  git("commit", "-qam", "unpushed");
  assert.throws(capture, /credential/);
});
