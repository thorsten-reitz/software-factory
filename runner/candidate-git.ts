// The host computes a full Git tree without checking out unrelated paths
// or using source refs, hooks, config or filters. Writes stay private until
// the separately authorised publication step installs a pack.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { directory, safe } from "./archive-files.ts";
import { prepareTree } from "./checkout-tree.ts";

const posix = process.platform !== "win32";
const oid = (s: string) => typeof s === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
type Git = (args: string[], input?: string) => Buffer;
type Install = (commit: string, guard: () => boolean) => void;

function objectStore(repository: string) {
  safe(typeof repository === "string" && (posix ? /^\/[^/]/ : /^[a-z]:[\\/]/i).test(repository));
  const meta = join(directory(repository), ".git");
  const store = directory(join(lstatSync(meta, { throwIfNoEntry: false }) ? directory(meta) : repository, "objects"));
  safe(!store.includes(delimiter));
  const info = join(store, "info");
  if (lstatSync(info, { throwIfNoEntry: false })) {
    directory(info);
    for (const name of ["alternates", "http-alternates"]) safe(!lstatSync(join(info, name), { throwIfNoEntry: false }));
  }
  return store;
}

export function withCandidateGit<T>(repository: string, parent: string, work: (git: Git, install: Install) => T) {
  safe(oid(parent));
  const store = objectStore(repository);
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), "sf-candidate-"));
  try {
    mkdirSync(join(home, "objects"));
    mkdirSync(join(home, "refs"));
    writeFileSync(join(home, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(home, "config"), "[core]\nbare = true\n" +
      (parent.length === 64 ? "repositoryFormatVersion = 1\n[extensions]\nobjectFormat = sha256\n" : ""));
    const options = ["--literal-pathspecs", "-c", "protocol.allow=never"];
    const run = (args: string[], input?: string, install = false) => execFileSync("git", [...options, ...args], {
      cwd: home, stdio: "pipe", input, timeout: 10000, windowsHide: true, maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_DIR: home,
        GIT_OBJECT_DIRECTORY: install ? store : join(home, "objects"),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: install ? join(home, "objects") : store,
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: posix ? "/dev/null" : "NUL",
        GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    });
    const git: Git = (args, input) => run(args, input);
    safe(git(["cat-file", "-t", parent]).toString().trim() === "commit");
    // Git creates its temporary pack in the primary object directory. Keep
    // that on the destination volume for atomic installation across devices.
    return work(git, (commit, guard) => {
      safe(oid(commit) && commit.length === parent.length && guard() === true);
      safe(objectStore(repository) === store);
      const pack = join(directory(join(store, "pack")), "pack");
      run(["-c", "core.fsync=all", "pack-objects", "--quiet", "--no-reuse-object", "--revs", pack],
        commit + "\n^" + parent + "\n", true);
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export function candidateTree(repository: string, parent: string, changes: Record<string, string>, allowed: readonly string[]) {
  return withCandidateTree(repository, parent, changes, allowed, tree => tree);
}

export function withCandidateTree<T>(repository: string, parent: string, changes: Record<string, string>,
    allowed: readonly string[], use: (tree: string, git: Git, install: Install) => T) {
  try {
    safe(Object.getPrototypeOf(changes) === Object.prototype && Array.isArray(allowed));
    const entries = Object.entries(changes), paths = entries.map(([path]) => path);
    safe(paths.length > 0 && paths.every(path => allowed.includes(path)));
    // Reuse the checkout limits and checks on both the parent and replacements.
    const selected = prepareTree(repository, parent, paths);
    try {
      const before = selected.snapshot();
      for (const [path, value] of entries) {
        safe(value !== before[path]);
        selected.write(path, value);
      }
      const files = selected.snapshot();
      return withCandidateGit(repository, parent, (git, install) => {
        git(["read-tree", parent]);
        const rows = git(["ls-files", "--stage", "-z", "--", ...paths]).toString().split("\0");
        safe(rows.pop() === "" && rows.length === paths.length);
        const index = rows.map(row => {
          const match = /^(100644|100755) ([a-f0-9]+) 0\t(.+)$/.exec(row);
          safe(match && Object.hasOwn(files, match[3]));
          const blob = git(["hash-object", "-w", "--stdin", "--no-filters"], files[match[3]]).toString().trim();
          safe(oid(blob) && blob !== match[2]);
          return match[1] + " " + blob + "\t" + match[3] + "\0";
        });
        git(["update-index", "-z", "--index-info"], index.join(""));
        const tree = git(["write-tree"]).toString().trim();
        safe(oid(tree) && tree.length === parent.length);
        return use(tree, git, install);
      });
    } finally { selected.dispose(); }
  } catch { throw Error("Candidate tree unavailable"); }
}

// Inspect the exact local object before publication. A ref, tag, replacement
// object or merge that happens to have the same visible files is insufficient.
export function matchesCandidate(repository: string, parent: string, tree: string, commit: string): boolean {
  try {
    if (!oid(commit) || !oid(tree) || commit.length !== parent.length || tree.length !== parent.length) return false;
    return withCandidateGit(repository, parent, git => {
      const bytes = git(["cat-file", "commit", commit]);
      const id = createHash(commit.length === 40 ? "sha1" : "sha256")
        .update("commit " + bytes.length + "\0").update(bytes).digest("hex");
      const headers = bytes.toString("latin1").split("\n\n", 1)[0].split("\n");
      return id === commit && headers[0] === "tree " + tree && headers[1] === "parent " + parent &&
        !headers.slice(2).some(h => /^(tree|parent) /.test(h)) && git(["cat-file", "-t", tree]).toString().trim() === "tree";
    });
  } catch { return false; }
}
