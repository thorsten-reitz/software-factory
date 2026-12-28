import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobOf, blobOfFile, checkPath, copyRegular, directory, excludedPath, Files, regular, removeBelow, safe, scan,
  writeBelow, type Entry } from "./archive-files.ts";
import { requireValid } from "./archive-envelope.ts";
import { REPO_NAME } from "./config.ts";

// Recoverable Git state is only what GitHub does not already hold (#102): commits not reachable from a
// remote-tracking ref, the index (as a commit on top of HEAD) and changed or untracked working files.
// Pushed history comes back from a clone when restoring. Git never runs against a job-controlled
// directory, only against a private copy without remotes, config, hooks, alternates or credential helpers.

export const BUNDLE = "recovery/workspace.bundle", GIT_INFO = "recovery/git.json";
export type GitInfo = {
  version: 1; branch: string | null; head: string; index: string; prerequisites: string[];
  objects: string; tracked: string[]; deleted: string[];
  /** Earlier v1 captures recorded only the executable flag. The resume fingerprint includes all ordinary mode bits. */
  untrackedModes?: [string, number][];
};
const sha = /^[0-9a-f]{40}$/;
const controlFile = /^(?:HEAD|index|packed-refs|refs\/(?:heads|tags|remotes)\/.+|objects\/(?:[0-9a-f]{2}\/[0-9a-f]{38}|pack\/pack-[0-9a-f]{40}\.(?:pack|idx)))$/;
/** Disk budget for the private copy of the object database (not part of the archive) */
const maxGitCopy = 8 * 1024 * 1024 * 1024;
/** Largest single working file that is hashed to find out whether it changed */
const maxWorkingFile = 1024 * 1024 * 1024;
// Fixed identity and time: the index commit gets the same ID in both reads of a capture
const fixed = { GIT_AUTHOR_NAME: "factory", GIT_AUTHOR_EMAIL: "factory@localhost", GIT_COMMITTER_NAME: "factory",
  GIT_COMMITTER_EMAIL: "factory@localhost", GIT_AUTHOR_DATE: "1970-01-01T00:00:00Z", GIT_COMMITTER_DATE: "1970-01-01T00:00:00Z" };

type Run = (args: string[], input?: string, ok?: number[]) => Buffer;
function git(cwd: string, home: string): Run {
  return (args, input, ok = []) => {
    try {
      return execFileSync("git", ["--no-optional-locks", "--no-replace-objects", ...args], {
        cwd, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: join(home, "empty"), GIT_TERMINAL_PROMPT: "0", ...fixed },
        stdio: ["pipe", "pipe", "pipe"], timeout: 300000, maxBuffer: 192 * 1024 * 1024, input,
      });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status !== undefined && status !== null && ok.includes(status)) return Buffer.alloc(0);
      throw new Error("Invalid, incomplete or oversized Git snapshot (git " + args.find(a => !a.startsWith("-") && !a.includes("=")) + ")");
    }
  };
}
function privateDir(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(join(root, "empty"), "");
  return root;
}
const lines = (b: Buffer) => b.toString("utf8").split("\n").filter(Boolean);

/** Bundle header: prerequisite commits and refs, readable without a repository */
export function bundleHeader(data: Buffer) {
  const end = data.indexOf("\n\n");
  requireValid(end > 0 && end < 1024 * 1024, "Invalid Git bundle");
  const [first, ...rest] = data.subarray(0, end).toString("utf8").split("\n");
  requireValid(first === "# v2 git bundle" || first === "# v3 git bundle", "Unsupported Git bundle");
  const prerequisites: string[] = [], refs: Record<string, string> = {};
  for (const line of rest) {
    if (line.startsWith("@")) { requireValid(line === "@object-format=sha1", "Unsupported Git bundle"); continue; }
    const m = line.match(/^(-?)([0-9a-f]{40})(?: (.*))?$/);
    requireValid(m, "Invalid Git bundle");
    if (m[1]) prerequisites.push(m[2]); else refs[m[3] ?? ""] = m[2];
  }
  return { prerequisites: [...new Set(prerequisites)].sort(), refs };
}

// Only objects GitHub does not hold are scanned for credentials; the digest pins them in the manifest
function scanObjects(run: Run, tip: string, bases: string[]) {
  const ids = lines(run(["rev-list", "--objects", tip, ...(bases.length ? ["--not", ...bases] : [])]))
    .map(l => l.split(" ")[0]).sort();
  if (ids.length) scan(run(["cat-file", "--batch"], ids.join("\n") + "\n"));
  return createHash("sha256").update(ids.join("\n")).digest("hex");
}

type IndexEntry = { mode: string; id: string };
function readIndex(run: Run) {
  const index = new Map<string, IndexEntry>();
  for (const item of run(["ls-files", "--stage", "-z"]).toString("utf8").split("\0").filter(Boolean)) {
    const m = item.match(/^(\d{6}) ([0-9a-f]{40}) (\d)\t([\s\S]+)$/);
    requireValid(m && m[3] === "0", "Capture deferred: unmerged index");
    index.set(m[4], { mode: m[1], id: m[2] });
  }
  return index;
}

type Modified = { path: string; indexed: string; id: string; size: number };
/**
 * Modified files whose bytes are exactly what a checkout of the index gives: Git only converted them (line endings,
 * encoding). Restoring runs the same command on the same index, so the archive does not need them, and their stored
 * content is on GitHub or among the scanned objects. Uses the private copy: attributes come from the index, no filters run.
 */
function converted(run: Run, home: string, modified: Modified[]) {
  // A conversion at checkout normally adds bytes. A larger stored file counts as changed, which also bounds the disk use here.
  const sizes = modified.length ? lines(run(["cat-file", "--batch-check=%(objectsize)"], modified.map(m => m.indexed).join("\n") + "\n")) : [];
  const same = modified.filter((m, i) => Number(sizes[i]) <= m.size);
  if (!same.length) return new Set<string>();
  run(["checkout-index", "-z", "--stdin", "--prefix=../checkout/"], same.map(m => m.path).join("\0") + "\0");
  return new Set(same.filter(m => blobOfFile(join(home, "checkout", m.path), maxWorkingFile).id === m.id).map(m => m.path));
}

export function captureGit(session: string, files: Files) {
  const root = directory(join(session, "workspace"));
  const control = directory(join(root, ".git"));
  for (const name of ["index.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge",
    "shallow", "commondir", "sharedindex", "objects/info/alternates"])
    requireValid(!existsSync(join(control, name)), "Capture deferred: unsupported or changing Git state");
  const home = privateDir("sf-archive-");
  try {
    const work = join(home, "work"), copy = join(work, ".git");
    mkdirSync(join(copy, "refs"), { recursive: true, mode: 0o700 });
    let budget = maxGitCopy;
    const copyTree = (prefix: string) => {
      for (const name of readdirSync(directory(join(control, prefix))).sort()) {
        const path = prefix + name, st = lstatSync(join(control, path));
        if (st.isDirectory()) {
          if (!/^(?:refs|objects)(?:\/|$)/.test(path)) continue;
          mkdirSync(join(copy, path), { recursive: true, mode: 0o700 });
          copyTree(path + "/");
        } else if (controlFile.test(path)) {
          budget -= copyRegular(join(control, path), join(copy, path), budget);
        }
      }
    };
    copyTree("");
    const run = git(work, home);
    const head = run(["rev-parse", "--verify", "HEAD^{commit}"]).toString().trim();
    const branch = run(["symbolic-ref", "-q", "HEAD"], undefined, [1]).toString().trim() || null;
    run(["fsck", "--connectivity-only", "--no-dangling", "--no-progress"]);
    const index = readIndex(run);

    // Working tree: changed tracked files, deletions, and untracked files that are neither ignored nor excluded.
    // The exclusion list applies to untracked files only: tracked content is already on GitHub.
    const dirs = new Set<string>();
    for (const path of index.keys()) {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
    }
    const seen = new Set<string>(), changed: string[] = [], modified: Modified[] = [], candidates = new Map<string, number>();
    const ignores: [string, Buffer][] = [];
    const visit = (prefix: string) => {
      for (const name of readdirSync(directory(join(root, prefix))).sort()) {
        const path = prefix + name;
        if (path === ".git") continue;
        const st = lstatSync(join(root, path)), entry = index.get(path);
        if (st.isDirectory()) {
          if (entry?.mode === "160000" || existsSync(join(root, path, ".git"))) continue; // submodule or nested repository
          if (excludedPath(path) && !dirs.has(path)) continue;
          visit(path + "/");
          continue;
        }
        if (!entry && excludedPath(path)) continue;
        seen.add(path);
        if (st.isSymbolicLink()) {
          requireValid(entry?.mode === "120000" && blobOf(readlinkSync(join(root, path), { encoding: "buffer" })) === entry.id,
            "Recovery capture unsupported: new or changed symbolic link " + path);
          continue;
        }
        safe(st.isFile(), "Unsafe snapshot input");
        if (name === ".gitignore") ignores.push([path, regular(join(root, path), 1024 * 1024).data]);
        if (!entry) { candidates.set(path, st.mode & 0o777); continue; }
        const now = blobOfFile(join(root, path), maxWorkingFile);
        const modeChanged = process.platform !== "win32" && now.executable !== (entry.mode === "100755");
        if (modeChanged || entry.mode === "120000") changed.push(path);
        else if (now.id !== entry.id) modified.push({ path, indexed: entry.id, id: now.id, size: st.size });
      }
    };
    visit("");
    const unchanged = converted(run, home, modified);
    for (const { path } of modified) if (!unchanged.has(path)) changed.push(path);
    const deleted = [...index].filter(([p, e]) => e.mode !== "160000" && !seen.has(p)).map(([p]) => p).sort();

    for (const [path, data] of ignores) writeBelow(work, path, data, false);
    const ignored = new Set<string>();
    if (candidates.size) {
      const out = run(["check-ignore", "--stdin", "-z", "--verbose", "--non-matching"], [...candidates.keys()].join("\0") + "\0", [1])
        .toString().split("\0");
      for (let i = 0; i + 3 < out.length; i += 4) if (out[i + 2] && !out[i + 2].startsWith("!")) ignored.add(out[i + 3]);
    }
    for (const path of changed.sort()) {
      files.tracked.add("workspace/" + path);
      files.copy(root, path, "workspace/" + path);
    }
    const untrackedModes: [string, number][] = [];
    for (const [path, mode] of candidates) if (!ignored.has(path)) {
      files.copy(root, path, "workspace/" + path);
      untrackedModes.push([path, mode]);
    }

    // Unpushed commits and the staged state in one bundle against the remote-tracking refs
    const tree = run(["write-tree"]).toString().trim();
    const indexCommit = run(["commit-tree", tree, "-p", head, "-m", "factory: staged state"]).toString().trim();
    run(["update-ref", "refs/factory/index", indexCommit]);
    const bases = [...new Set(lines(run(["for-each-ref", "--format=%(objectname)", "refs/remotes"])))]
      .filter(id => run(["cat-file", "-t", id]).toString().trim() === "commit").sort();
    const objects = scanObjects(run, "refs/factory/index", bases);
    const bundle = join(home, "workspace.bundle");
    run(["bundle", "create", "-q", bundle, "refs/factory/index", ...(bases.length ? ["--not", ...bases] : [])]);
    const data = regular(bundle, files.remaining).data;
    const header = bundleHeader(data);
    requireValid(header.refs["refs/factory/index"] === indexCommit, "Invalid Git bundle");
    const info: GitInfo = { version: 1, branch, head, index: indexCommit, prerequisites: header.prerequisites,
      objects, tracked: changed, deleted, ...(untrackedModes.length ? { untrackedModes } : {}) };
    files.add(BUNDLE, data);
    files.json(GIT_INFO, info);
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export function readGitInfo(data: Buffer): GitInfo {
  const v = JSON.parse(data.toString("utf8"));
  requireValid(v && v.version === 1 && Object.keys(v).filter(k => k !== "untrackedModes").sort().join(",") === "branch,deleted,head,index,objects,prerequisites,tracked,version" &&
    (v.branch === null || (typeof v.branch === "string" && /^refs\/heads\/[\w./-]{1,240}$/.test(v.branch) && !v.branch.includes(".."))) &&
    sha.test(v.head) && sha.test(v.index) && /^[0-9a-f]{64}$/.test(v.objects) &&
    [v.prerequisites, v.tracked, v.deleted].every(Array.isArray) && v.prerequisites.every((p: unknown) => typeof p === "string" && sha.test(p)),
    "Invalid recovery Git manifest");
  for (const p of [...v.tracked, ...v.deleted]) { requireValid(typeof p === "string", "Invalid recovery Git manifest"); checkPath(p); }
  if (v.untrackedModes !== undefined) {
    requireValid(Array.isArray(v.untrackedModes) && v.untrackedModes.length <= 50000, "Invalid untracked file modes");
    const seen = new Set(v.tracked);
    for (const pair of v.untrackedModes) {
      requireValid(Array.isArray(pair) && pair.length === 2 && !seen.has(pair[0]) &&
        Number.isInteger(pair[1]) && pair[1] >= 0 && pair[1] <= 0o777, "Invalid untracked file mode");
      checkPath(pair[0]);
      seen.add(pair[0]);
    }
  }
  return v;
}

/**
 * Rebuild the repository in `dir`: pushed history from `baseRepo`, the rest from the bundle. Without prerequisites no
 * base is needed. Returns false when a base is needed but none was given: then only the bundle header was checked.
 */
export function rebuildGit(dir: string, info: GitInfo, bundle: Buffer, baseRepo?: string, checkout?: (run: Run) => void) {
  const header = bundleHeader(bundle);
  requireValid(header.refs["refs/factory/index"] === info.index && header.prerequisites.join() === info.prerequisites.join(),
    "Recovery Git manifest does not match the bundle");
  if (info.prerequisites.length && !baseRepo) return false;
  const home = privateDir("sf-restore-");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const run = git(dir, home);
    run(["init", "-q"]);
    const file = join(home, "workspace.bundle");
    writeFileSync(file, bundle, { mode: 0o600 });
    if (info.prerequisites.length) {
      run(["-c", "safe.directory=*", "fetch", "-q", "--no-tags", directory(baseRepo!), "+refs/*:refs/factory-base/*"]);
      for (const id of info.prerequisites) {
        requireValid(run(["cat-file", "-t", id], undefined, [1, 128]).toString().trim() === "commit",
          "The base repository lacks commit " + id + ". Fetch the factory branch and the default branch into it first.");
      }
    }
    run(["fetch", "-q", "--no-tags", file, "+refs/factory/index:refs/factory/index"]);
    requireValid(run(["rev-parse", "refs/factory/index"]).toString().trim() === info.index &&
      run(["rev-parse", "refs/factory/index^"]).toString().trim() === info.head, "Recovery Git manifest does not match the bundle");
    run(["fsck", "--connectivity-only", "--no-dangling", "--no-progress"]);
    requireValid(scanObjects(run, "refs/factory/index", info.prerequisites) === info.objects,
      "Recovery Git objects do not match the manifest");
    if (info.branch) {
      run(["update-ref", info.branch, info.head]);
      run(["symbolic-ref", "HEAD", info.branch]);
    } else run(["update-ref", "--no-deref", "HEAD", info.head]);
    run(["read-tree", "refs/factory/index^{tree}"]);
    checkout?.(run);
    run(["update-ref", "-d", "refs/factory/index"]);
    for (const ref of lines(run(["for-each-ref", "--format=%(refname)", "refs/factory-base"]))) run(["update-ref", "-d", ref]);
    return true;
  } finally { rmSync(home, { recursive: true, force: true }); }
}

/** Write the archived working tree over the restored index: staged files, then deletions, changed and untracked files */
export function restoreWorkingTree(dir: string, info: GitInfo, entries: Entry[], activate = false) {
  return (run: Run) => {
    run(["checkout-index", "-a", "-f", "-u"]);
    for (const path of info.deleted) removeBelow(dir, path);
    const tracked = new Set(info.tracked);
    const modes = new Map(info.untrackedModes);
    for (const e of entries) {
      if (!e.path.startsWith("workspace/")) continue;
      const path = e.path.slice("workspace/".length);
      writeBelow(dir, path, Buffer.from(e.data, "base64"), e.executable, tracked.has(path));
      // Apply only to the regular file just created inside the new, private checkout, never to an arbitrary manifest path.
      const mode = modes.get(path);
      if (mode !== undefined) {
        safe(!tracked.has(path) && !!(mode & 0o111) === e.executable, "Inconsistent untracked file mode");
        if (activate && process.platform !== "win32") chmodSync(join(dir, path), mode & 0o777);
        modes.delete(path);
      }
    }
    safe(!modes.size, "Missing untracked file");
  };
}

/** Activation only, in the private checkout freshly created by rebuildGit, before ownership passes to the job. */
export function configureOrigin(workspace: string, repo: string, prerequisites: string[]) {
  requireValid(typeof repo === "string" && REPO_NAME.test(repo), "Invalid recovery repository");
  directory(workspace);
  directory(join(workspace, ".git"));
  const home = privateDir("sf-origin-");
  try {
    const run = git(workspace, home);
    requireValid(!run(["remote"]).length, "Expected a fresh recovery checkout without remotes");
    run(["remote", "add", "origin", "https://github.com/" + repo + ".git"]);
    // The backup worker can run before the next fetch. Keep the signed, verified boundary of pushed history
    // without claiming to know where any actual branch points today.
    for (const id of prerequisites) {
      requireValid(sha.test(id), "Invalid recovery prerequisite");
      run(["update-ref", "refs/remotes/factory-base/" + id, id]);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
}
