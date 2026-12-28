// Only the host resolves the approved source repository. Read its local
// objects through a private Git directory, never its refs, config, index,
// attributes, checkout filters, credential helpers or working files.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPath, directory, excludedPath, regular, safe, scan, writeBelow } from "./archive-files.ts";

const fileLimit = 1024 * 1024, treeLimit = 8 * fileLimit;
const posix = process.platform !== "win32";
const refused = () => Error("Isolated checkout unavailable");

function approved(paths: readonly string[]) {
  safe(Array.isArray(paths) && paths.length > 0 && paths.length <= 128);
  const files = new Set<string>(), dirs = new Set([""]), spelling = new Map<string, string>();
  for (const path of paths) {
    checkPath(path);
    safe(path.length <= 240 && !excludedPath(path) && !files.has(path));
    scan(Buffer.from(path));
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      safe(/^[a-z0-9_][a-z0-9._-]*$/i.test(part) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
      const prefix = parts.slice(0, i + 1).join("/"), key = prefix.toLowerCase();
      safe(!spelling.has(key) || spelling.get(key) === prefix);
      spelling.set(key, prefix);
      if (i < parts.length - 1) dirs.add(prefix);
    }
    files.add(path);
  }
  return { files, dirs };
}

function text(bytes: Buffer) {
  const value = bytes.toString("utf8");
  safe(bytes.length <= fileLimit && !bytes.includes(0) && Buffer.from(value).equals(bytes));
  scan(bytes);
  return value;
}

function objects(repository: string, commit: string, home: string, files: Set<string>) {
  safe(typeof repository === "string" && (posix ? /^\/[^/]/ : /^[a-z]:[\\/]/i).test(repository));
  safe(typeof commit === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit));
  const meta = join(directory(repository), ".git");
  const store = directory(join(lstatSync(meta, { throwIfNoEntry: false }) ? directory(meta) : repository, "objects"));
  const info = join(store, "info");
  if (lstatSync(info, { throwIfNoEntry: false })) {
    directory(info);
    for (const name of ["alternates", "http-alternates"]) safe(!lstatSync(join(info, name), { throwIfNoEntry: false }));
  }
  const format = commit.length === 40 ? "sha1" : "sha256";
  mkdirSync(join(home, "refs"));
  writeFileSync(join(home, "HEAD"), "ref: refs/heads/main\n");
  if (format === "sha256")
    writeFileSync(join(home, "config"), "[core]\nrepositoryFormatVersion = 1\n[extensions]\nobjectFormat = sha256\n");
  const git = (...args: string[]) => execFileSync("git", ["--literal-pathspecs", "-c", "protocol.allow=never", ...args], {
    cwd: home, stdio: "pipe", timeout: 10000, windowsHide: true, maxBuffer: fileLimit,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_DIR: home, GIT_OBJECT_DIRECTORY: store,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: posix ? "/dev/null" : "NUL", GIT_NO_REPLACE_OBJECTS: "1",
      GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
  });
  safe(git("cat-file", "-t", commit).toString().trim() === "commit");
  const rows = git("ls-tree", "-z", commit, "--", ...files).toString().split("\0");
  safe(rows.pop() === "" && rows.length === files.size);
  const entries = new Map<string, { value: string; executable: boolean }>();
  let total = 0;
  for (const row of rows) {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/.exec(row);
    safe(match && match[2].length === commit.length && files.has(match[3]) && !entries.has(match[3]));
    const bytes = git("cat-file", "blob", match[2]);
    safe((total += bytes.length) <= treeLimit);
    safe(createHash(format).update("blob " + bytes.length + "\0").update(bytes).digest("hex") === match[2]);
    entries.set(match[3], { value: text(bytes), executable: match[1] === "100755" });
  }
  return entries;
}

// The verifier reads this single control file from the parent. It is never
// mounted in the worker, executed as a script or replaced by an edit.
export function verificationSetup(repository: string, commit: string) {
  const path = ".factory/setup.json";
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), "sf-setup-"));
  try { return objects(repository, commit, home, new Set([path])).get(path)!.value; }
  finally { rmSync(home, { recursive: true, force: true }); }
}

export function prepareTree(repository: string, commit: string, paths: readonly string[]) {
  let home: string;
  try { home = mkdtempSync(join(realpathSync.native(tmpdir()), "sf-checkout-")); }
  catch { throw refused(); }
  const root = join(home, "work");
  let closed = false;
  function dispose() {
    if (closed) return;
    try {
      rmSync(home, { recursive: true, force: true });
      closed = true;
    } catch { throw refused(); }
  }

  try {
    const { files, dirs } = approved(paths);
    const entries = objects(repository, commit, home, files);
    mkdirSync(root);
    // Only the work directory is exposed read-only to an unprivileged
    // container. Its enclosing directory remains private to the host.
    function put(path: string, value: string, executable: boolean, replace = false) {
      writeBelow(root, path, Buffer.from(value), executable, replace);
      if (posix) chmodSync(join(root, path), executable ? 0o755 : 0o644);
    }
    for (const [path, entry] of entries) put(path, entry.value, entry.executable);
    if (posix) for (const dir of dirs) chmodSync(join(root, dir), 0o755);

    function snapshot(): Record<string, string> {
      try {
        safe(!closed);
        directory(home);
        safe(!posix || !(lstatSync(home).mode & 0o077));
        for (const dir of dirs) {
          const path = directory(join(root, dir));
          safe(!posix || (lstatSync(path).mode & 0o7777) === 0o755);
          for (const name of readdirSync(path)) {
            const key = dir ? dir + "/" + name : name;
            safe(dirs.has(key) || entries.has(key));
          }
        }
        return Object.fromEntries([...entries].map(([path, entry]) => {
          const file = join(root, path);
          safe(!posix || (lstatSync(file).mode & 0o7777) === (entry.executable ? 0o755 : 0o644));
          safe(regular(file, fileLimit).data.equals(Buffer.from(entry.value)));
          return [path, entry.value];
        }));
      } catch { throw refused(); }
    }

    function read(path: string) {
      if (!entries.has(path)) throw refused();
      return snapshot()[path];
    }
    function write(path: string, value: string) {
      try {
        const entry = entries.get(path);
        safe(entry && typeof value === "string" && value.length <= fileLimit && text(Buffer.from(value)) === value);
        const next = snapshot();
        next[path] = value;
        safe(Object.values(next).reduce((n, v) => n + Buffer.byteLength(v), 0) <= treeLimit);
        put(path, value, entry.executable, true);
        entry.value = value;
      } catch { throw refused(); }
    }
    snapshot();
    return Object.freeze({ root, read, write, snapshot, dispose });
  } catch {
    dispose();
    throw refused();
  }
}
