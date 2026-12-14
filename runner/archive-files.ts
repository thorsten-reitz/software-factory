import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  readSync, readdirSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { requireValid } from "./archive-envelope.ts";

export type Entry = { path: string; data: string; executable: boolean };
export class UnsafeSnapshot extends Error {}
export function safe(ok: unknown, message = "Unsafe snapshot input"): asserts ok {
  if (!ok) throw new UnsafeSnapshot(message);
}
export function checkPath(path: string) {
  safe(typeof path === "string" && Buffer.byteLength(path) <= 2048 && !/[\\:\x00-\x1f\x7f]/.test(path) &&
    path.split("/").every(p => p && p !== "." && p !== ".." && Buffer.byteLength(p) <= 255 && !/[. ]$/.test(p)),
    "Unsafe archive path");
}

const excluded = /^(?:secrets\.env|\.env(?:\..*)?|\.git-credentials|\.netrc|\.npmrc|\.pypirc|\.ssh|\.gnupg|\.aws|\.docker|\.kube|\.config|\.local|\.claude|\.credentials(?:\.json)?|credentials(?:\.json)?|auth\.json|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx)|\.cache|node_modules|\.venv|__pycache__|\.gradle|\.m2|vendor|browser[-_]?(?:data|profile|sessions?)|playwright-report|\.playwright|\.auth|cookies(?:\.txt)?|storageState\.json)$/i;
export function excludedPath(path: string) {
  return path.split("/").some(p => excluded.test(p));
}

// Fail closed instead of silently changing files needed for recovery.
export function scan(buf: Buffer) {
  const text = buf.toString("latin1");
  safe(!/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-ant-)[\w-]{16,}|\bAKIA[A-Z0-9]{16}|\bBearer\s+[\w.\-+/=]{12,}|https?:\/\/[^\s/:]+:[^\s/@]+@/i.test(text)
    && !/\b(?:[\w-]*[_-])?(?:password|token|api[_-]?key|client[_-]?secret|access[_-]?key|secret)["']?\s*[:=]\s*["']?(?!\[|\$|<|null\b|false\b|true\b|redacted\b)[a-z0-9_+./=-]{8,}/i.test(text),
    "Possible credential in snapshot");
}

export function regular(path: string, max: number, privateKey = false) {
  const before = lstatSync(path);
  safe(before.isFile() && before.nlink === 1, "Expected an unlinked regular file");
  if (privateKey && process.platform !== "win32") safe(!(before.mode & 0o077), "Private key permissions must be 0600 or stricter");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    safe(st.isFile() && st.nlink === 1 && st.ino === before.ino && st.dev === before.dev);
    requireValid(st.size <= max, "Snapshot exceeds size limit");
    const data = readFileSync(fd);
    requireValid(data.length === st.size && fstatSync(fd).mtimeMs === st.mtimeMs, "Capture deferred: file changed");
    return { data, executable: !!(st.mode & 0o111) };
  } finally { closeSync(fd); }
}

// Read a regular file in blocks without following links. Bytes appended after the first stat are ignored.
function blocks(path: string, max: number, each: (chunk: Buffer) => void) {
  const before = lstatSync(path);
  safe(before.isFile() && before.nlink === 1, "Expected an unlinked regular file");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    safe(st.isFile() && st.nlink === 1 && st.ino === before.ino && st.dev === before.dev);
    requireValid(st.size <= max, "Snapshot exceeds size limit");
    const buf = Buffer.alloc(1024 * 1024);
    let done = 0;
    while (done < st.size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, st.size - done), done);
      requireValid(n > 0, "Capture deferred: file changed");
      each(buf.subarray(0, n));
      done += n;
    }
    return st;
  } finally { closeSync(fd); }
}

/** Copy into a private location the caller created. Never follows links. */
export function copyRegular(from: string, to: string, max: number) {
  const out = openSync(to, "wx", 0o600);
  try { return blocks(from, max, chunk => { writeSync(out, chunk); }).size; }
  finally { closeSync(out); }
}

/** Git blob ID (SHA-1) of a file, streamed, and its executable bit */
export function blobOfFile(path: string, max: number) {
  const size = lstatSync(path).size;
  const hash = createHash("sha1").update(`blob ${size}\0`);
  const st = blocks(path, max, chunk => { hash.update(chunk); });
  requireValid(st.size === size, "Capture deferred: file changed");
  return { id: hash.digest("hex"), executable: !!(st.mode & 0o111) };
}
export const blobOf = (data: Buffer) => createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");

/** Each line of an append-only file, read in blocks up to its size at the start */
export function eachLine(path: string, max: number, visit: (line: string) => void) {
  let rest = Buffer.alloc(0);
  blocks(path, max, chunk => {
    let data = Buffer.concat([rest, chunk]), at: number;
    while ((at = data.indexOf(10)) >= 0) {
      if (at > 0) visit(data.subarray(0, at).toString("utf8"));
      data = data.subarray(at + 1);
    }
    rest = Buffer.from(data);
  });
  if (rest.length) visit(rest.toString("utf8"));
}

/**
 * Write below `root` without passing through a link, even one a checkout created. Parents are created as private
 * directories. `replace` removes an existing file or link at the target first.
 */
export function writeBelow(root: string, path: string, data: Buffer, executable: boolean, replace = false) {
  checkPath(path);
  let dir = root;
  for (const part of path.split("/").slice(0, -1)) {
    dir = join(dir, part);
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st) mkdirSync(dir, { mode: 0o700 });
    else safe(st.isDirectory(), "Unsafe directory or symlink");
  }
  const target = join(root, path), st = lstatSync(target, { throwIfNoEntry: false });
  if (st) {
    safe(replace && !st.isDirectory(), "Unexpected existing file");
    unlinkSync(target);
  }
  writeFileSync(target, data, { flag: "wx", mode: executable ? 0o700 : 0o600 });
}
export function removeBelow(root: string, path: string) {
  checkPath(path);
  let dir = root;
  for (const part of path.split("/").slice(0, -1)) {
    dir = join(dir, part);
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st) return;
    safe(st.isDirectory(), "Unsafe directory or symlink");
  }
  const st = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (st && !st.isDirectory()) unlinkSync(join(root, path));
}

export function directory(path: string) {
  safe(lstatSync(path).isDirectory(), "Unsafe directory or symlink");
  return path;
}
export function walk(root: string, accept: (path: string, dir: boolean) => boolean,
  visit: (path: string) => void, prefix = "") {
  const folder = directory(join(root, prefix));
  for (const name of readdirSync(folder).sort()) {
    const path = prefix + name;
    if (excludedPath(path)) continue;
    checkPath(path);
    const st = lstatSync(join(root, path));
    if (!accept(path, st.isDirectory())) continue;
    if (st.isDirectory()) walk(root, accept, visit, path + "/");
    else { safe(st.isFile()); visit(path); }
  }
}

// Flat regular-file entries only. There is no link, device or owner encoding.
export class Files {
  entries: Entry[] = [];
  remaining = 80 * 1024 * 1024;
  names = new Set<string>();
  /** Tracked workspace files: their content is already on GitHub, so the exclusion list does not apply */
  tracked = new Set<string>();

  add(path: string, data: Buffer, executable = false) {
    checkPath(path);
    safe(!this.names.has(path) && (this.tracked.has(path) || !excludedPath(path)), "Duplicate or excluded file");
    requireValid(data.length <= this.remaining && this.entries.length < 50000, "Snapshot exceeds size limit");
    this.remaining -= data.length;
    this.names.add(path);
    // The bundle is compressed; its decoded objects are scanned by archive-git
    if (path !== "recovery/workspace.bundle") scan(data);
    scan(Buffer.from(path));
    this.entries.push({ path, data: data.toString("base64"), executable });
  }

  copy(root: string, file: string, path = file) {
    checkPath(file);
    let parent = root;
    for (const part of file.split("/").slice(0, -1)) parent = directory(join(parent, part));
    const value = regular(join(root, file), this.remaining);
    this.add(path, value.data, value.executable);
  }

  json(path: string, value: unknown) {
    this.add(path, Buffer.from(JSON.stringify(value, null, 2) + "\n"));
  }
}

// Only called under a newly created, private directory.
export function materialise(root: string, entries: Entry[]) {
  for (const entry of entries) {
    checkPath(entry.path);
    const path = join(root, entry.path);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, Buffer.from(entry.data, "base64"), { flag: "wx", mode: entry.executable ? 0o700 : 0o600 });
  }
}
