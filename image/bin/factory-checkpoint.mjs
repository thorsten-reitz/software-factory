// Run only in the job container. No Git commands against job files on the host.
import { lstatSync, readlinkSync, closeSync, constants, fstatSync, openSync, readSync, renameSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";

const work = process.env.FACTORY_WORK || "/work", attempt = process.env.ATTEMPT;
function snapshot() {
  const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], {
    cwd: join(work, "repo"), encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"],
  });
  try {
    const head = git("rev-parse", "HEAD").trim();
    // The remote branch as this checkout last pushed or fetched it, only when it is part of the session's own history.
    // Not part of the fingerprint: a fetch does not change the work.
    let pushed;
    try {
      const ref = "refs/remotes/origin/" + process.env.BRANCH;
      git("merge-base", "--is-ancestor", ref, "HEAD");
      pushed = git("rev-parse", "--verify", ref).trim();
    } catch { /* Nothing pushed, or rebased since. */ }
    const status = git("status", "--porcelain=v1", "--untracked-files=all");
    // Include the index independently of the worktree, plus the actual
    // contents of untracked files. Never follow an untracked symlink.
    if (git("ls-files", "-u")) return null;
    const digest = createHash("sha256").update(head).update(status)
      .update(git("ls-files", "--stage", "-z"))
      .update(git("diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD"));
    // Content up to the budget; beyond it, name, mode, size and modification time (e.g. large build output)
    let budget = Number(process.env.FACTORY_CHECKPOINT_BUDGET) || 128 * 1024 * 1024;
    const buf = Buffer.alloc(65536);
    for (const name of git("ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean)) {
      const path = join(work, "repo", name);
      const st = lstatSync(path);
      digest.update(JSON.stringify([name, st.mode, st.size]));
      if (st.isSymbolicLink()) { digest.update(readlinkSync(path)); continue; }
      if (!st.isFile()) return null;
      if ((budget -= st.size) < 0) { digest.update(JSON.stringify([st.mtimeMs])); continue; }
      const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      try {
        for (let remaining = st.size; remaining > 0;) {
          const n = readSync(fd, buf, 0, Math.min(buf.length, remaining), null);
          if (!n) return null;
          digest.update(buf.subarray(0, n));
          remaining -= n;
        }
      } finally { closeSync(fd); }
    }
    const fingerprint = digest.digest("hex");
    return { head, pushed, dirty: !!status, fingerprint };
  } catch { return null; }
}

function handover(file) {
  // Only a filename in the current directory. Never follow links or read a FIFO.
  if (!/^[\w-][\w.-]*\.md$/.test(file)) throw Error("Use a local Markdown filename");
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > 65536) throw Error("Unsafe or oversized handover");
    const data = Buffer.alloc(65537);
    const n = readSync(fd, data, 0, data.length, 0);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, n));
    if (n !== st.size || !text.trim() || text.includes("\0") || text.includes("PRIVATE KEY-----"))
      throw Error("Invalid handover");
    return text.replace(/(?:[\w]*(?:TOKEN|PASSWORD|SECRET|API_KEY)=\S+|sk-ant-[\w-]+|gh[pousr]_[\w-]+|github_pat_[\w-]+)/gi, "[redacted]");
  } finally { closeSync(fd); }
}

try {
  if (!/^[\w-][\w.-]{0,199}$/.test(attempt || "")) throw Error("Invalid attempt");
  const [mode, file, ...rest] = process.argv.slice(2);
  if (mode === "--verify") {
    const expected = process.env.RESUME_WORKSPACE;
    if (!/^[a-f0-9]{64}$/.test(expected || "") || snapshot()?.fingerprint !== expected)
      throw Error("Workspace changed or unverifiable. Explicit retry required.");
    process.exit(0);
  }
  const observe = mode === "--observe";
  if (rest.length || (observe ? file : mode !== "--file" || !file)) throw Error("Expected --file handover.md");
  const text = observe ? undefined : handover(file);
  // A killed container never reaches the entrypoint's EXIT trap. Save the
  // native ID with a live checkpoint too, using only the CLI init record.
  if (!observe && process.env.FACTORY_SESSION) {
    const fd = openSync(join(work, "claude.jsonl"), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      if (!fstatSync(fd).isFile()) throw Error("Invalid CLI output");
      const buf = Buffer.alloc(256 * 1024);
      const rows = buf.subarray(0, readSync(fd, buf)).toString().split("\n");
      for (const row of rows) {
        let item;
        try { item = JSON.parse(row); } catch { continue; }
        if (item.type !== "system" || item.subtype !== "init" || !/^[a-zA-Z0-9-]{1,100}$/.test(item.session_id ?? "")) continue;
        for (const path of ["native-id", "claude-sessions/.factory-current"]) {
          const dest = join(work, path), tmp = dest + "." + randomUUID();
          writeFileSync(tmp, item.session_id + "\n", { flag: "wx", mode: 0o600, flush: true });
          renameSync(tmp, dest);
        }
        break;
      }
    } finally { closeSync(fd); }
  }
  const record = { attempt, at: new Date().toISOString(), git: snapshot(), text };
  const tmp = join(work, "." + randomUUID());
  writeFileSync(tmp, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
  renameSync(tmp, join(work, observe ? "workspace.json" : "checkpoint.json"));
} catch (e) {
  console.error("Checkpoint failed:", e.message);
  process.exitCode = 2;
}
