// Real Git objects for the disposable pilot. Only provisioning writes.
// The receiver accepts one of the two exact pins, never a Git expression,
// repository path or command supplied by the caller or the model.
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { recordFossAccess } from "./foss-access.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import type { SourcePin } from "./workbench-source-policy.ts";
import type { sourceFixture } from "./workbench-sources-fixture.ts";

// Never pass the provider key, ambient Git overrides, credentials or hooks
// to a subprocess. These repositories have no working tree or remote.
export function pilotGit(dir: string, args: string[], input?: string) {
  const identity = "pilot@invalid.example";
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1", GIT_OPTIONAL_LOCKS: "0",
    GIT_AUTHOR_NAME: "Pilot", GIT_AUTHOR_EMAIL: identity, GIT_COMMITTER_NAME: "Pilot", GIT_COMMITTER_EMAIL: identity,
  };
  return execFileSync("git", ["-c", "protocol.allow=never", "-c", "core.hooksPath=" +
    (process.platform === "win32" ? "NUL" : "/dev/null"), ...args], {
    env, cwd: dir, input, timeout: 10000, maxBuffer: 65536, windowsHide: true, stdio: "pipe",
  });
}

export function inventory(dir: string): string {
  return fingerprint(readdirSync(dir).sort().map(name => {
    const path = join(dir, name), stat = lstatSync(path);
    if (!stat.isFile() && !stat.isDirectory()) throw Error("Unexpected entry");
    return [name, stat.mode, stat.isDirectory() ? inventory(path) : digest(readFileSync(path))];
  }));
}

export function provisionGuides(example: ReturnType<typeof sourceFixture>) {
  const { f, host, reviewed, bodies, grants, live } = example;
  const root = join(f.cfg.dataDir, "guides");
  mkdirSync(root, { mode: 0o700 });
  const template = join(root, "empty");
  mkdirSync(template, { mode: 0o700 });
  const pins = new Map<string, { dir: string; pin: SourcePin; grant: string }>();
  reviewed.resources = reviewed.resources.filter(pin => pin.kind === "file");
  for (const pin of reviewed.resources) {
    if (pin.kind !== "file" || !["ends", "coverage"].includes(pin.id) ||
        !/^checks\/(endpoints|coverage)\.md$/.test(pin.path)) throw Error("Unexpected guide");
    const dir = join(root, pin.id);
    mkdirSync(dir, { mode: 0o700 });
    const git = (args: string[], input?: string) => pilotGit(dir, args, input).toString().trim();
    git(["init", "--quiet", "--bare", "--object-format=sha1", "--initial-branch=main", "--template=" + template]);
    const blob = git(["hash-object", "-w", "--stdin"], bodies.get(pin.id)!);
    const checks = git(["mktree"], "100644 blob " + blob + "\t" + pin.path.slice(7) + "\n");
    const tree = git(["mktree"], "040000 tree " + checks + "\tchecks\n");
    pin.revision = git(["commit-tree", tree, "-m", "Synthetic road checks"]);
    git(["update-ref", "refs/heads/main", pin.revision]);
    pin.sourceId = blob;
    const grant = fingerprint([pin.repo, pin.revision, pin.sourceId, pin.uses, reviewed.actor, reviewed.service]);
    pins.set(pin.id, { dir, pin: structuredClone(pin), grant });
    live.set(pin.id, structuredClone(pin));
    grants.set(pin.repo, grant);
    if (pin.repo === f.repo) f.grants.revision = grant;
    recordFossAccess(f.cfg, reviewed.actor, { project: pin.project, generation: pin.generation,
      repo: pin.repo, bindingRevision: f.binding, grantRevision: grant, reference: pin.revision, result: "passed" }, f.now());
  }
  const initial = inventory(root), current = host.current;
  host.current = (id, actor, service) => {
    const entry = pins.get(id);
    if (entry && entry.grant === grants.get(entry.pin.repo) &&
        readFileSync(join(entry.dir, "refs/heads/main"), "utf8").trim() === entry.pin.revision)
      return current(id, actor, service);
  };
  host.load = pin => {
    const entry = pins.get(pin.id);
    if (!entry || pin.kind !== "file" || fingerprint(entry.pin) !== fingerprint(pin) ||
        !host.current(pin.id, reviewed.actor, reviewed.service)) throw Error("Guide unavailable");
    const object = pilotGit(entry.dir, ["ls-tree", pin.revision, "--", pin.path]).toString().trim();
    if (object !== "100644 blob " + pin.sourceId + "\t" + pin.path) throw Error("Guide changed");
    const bytes = pilotGit(entry.dir, ["cat-file", "blob", pin.sourceId]);
    if (digest(bytes) !== pin.digest) throw Error("Guide changed");
    return { kind: "file", mode: pin.mode, path: pin.path, bytes };
  };
  return { root, initial, unchanged: () => inventory(root) === initial };
}
