import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPath, directory, excludedPath, Files, materialise, safe, scan, walk, type Entry } from "./archive-files.ts";
import { requireValid } from "./archive-envelope.ts";

// Never run Git against a job-controlled directory. Reconstruct a private object
// database without remotes, config, hooks, alternates, logs or credential helpers.
export const gitFile = /^(?:HEAD|index|packed-refs|refs\/(?:heads|tags|remotes)\/.+|objects\/(?:[0-9a-f]{2}\/[0-9a-f]{38}|pack\/pack-[0-9a-f]{40}\.(?:pack|idx)))$/;

function withGit<T>(entries: Entry[], inspect: (run: (args: string[], input?: string) => Buffer) => T) {
  const root = mkdtempSync(join(tmpdir(), "sf-archive-"));
  try {
    materialise(root, entries.filter(e => e.path.startsWith("workspace/.git/") || e.path.endsWith("/.gitignore")));
    const cwd = join(root, "workspace");
    mkdirSync(join(cwd, ".git", "refs"), { recursive: true, mode: 0o700 });
    const run = (args: string[], input?: string) => {
      try {
        return execFileSync("git", ["--no-optional-locks", "--no-replace-objects", "--git-dir=.git", "--work-tree=.", ...args], {
          cwd, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root,
            GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "empty"), GIT_TERMINAL_PROMPT: "0" },
          stdio: ["pipe", "pipe", "pipe"], timeout: 60000, maxBuffer: 192 * 1024 * 1024, input,
        });
      } catch (e) {
        if (args[0] === "check-ignore" && (e as { status?: number }).status === 1) return Buffer.alloc(0);
        throw new Error("Invalid, incomplete or oversized Git snapshot");
      }
    };
    requireValid(entries.some(e => e.path === "workspace/.git/index"), "Missing Git index");
    run(["rev-parse", "--verify", "HEAD^{commit}"]);
    run(["fsck", "--full", "--no-reflogs", "--no-progress", "--no-dangling"]);
    // Include staged-only and unreachable objects as well as commits in packs.
    scan(run(["cat-file", "--batch-all-objects", "--batch"]));
    return inspect(run);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export function verifyGit(entries: Entry[]) {
  withGit(entries, run => run(["ls-files", "--stage"]));
}

export function captureGit(session: string, files: Files) {
  const root = directory(join(session, "workspace"));
  const git = directory(join(root, ".git"));
  for (const name of ["index.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD", "rebase-apply", "rebase-merge", "shallow", "commondir"])
    requireValid(!existsSync(join(git, name)), "Capture deferred: unsupported or changing Git state");
  walk(git, (path, dir) => dir ? /^(?:refs|objects)(?:\/|$)/.test(path) : gitFile.test(path),
    file => files.copy(git, file, "workspace/.git/" + file));

  const paths: string[] = [];
  walk(root, path => !path.split("/").includes(".git"), path => {
    if (path.split("/").at(-1) === ".gitignore") files.copy(root, path, "workspace/" + path);
    else paths.push(path);
  });
  withGit(files.entries, run => {
    const tracked = new Set(run(["ls-files", "-z"]).toString().split("\0").filter(Boolean));
    for (const file of tracked) {
      checkPath(file);
      safe(!excludedPath(file), "Tracked file excluded by archive policy");
    }
    // Query ignore rules from the isolated copy. ls-files --cached preserves
    // the raw index, including local staged changes and staged deletions.
    const candidates = paths.filter(p => !tracked.has(p));
    const ignored = new Set<string>();
    if (candidates.length) {
      const output = run(["check-ignore", "--stdin", "-z", "--verbose", "--non-matching"], candidates.join("\0") + "\0")
        .toString().split("\0");
      for (let i = 0; i + 3 < output.length; i += 4) {
        if (output[i + 2] && !output[i + 2].startsWith("!")) ignored.add(output[i + 3]);
      }
    }
    for (const path of paths) if (!ignored.has(path)) files.copy(root, path, "workspace/" + path);
  });
}
