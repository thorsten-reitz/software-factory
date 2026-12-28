// Host-only test adapter. Only the reviewed tree is mounted. The whole pinned
// tool image (including what a child can run) is part of the approval.
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { promisify } from "node:util";
import { scan } from "./archive-files.ts";

export type TestCommand = { image: string; argv: string[]; timeoutMs: number };
type TestResult = { status: "passed" | "failed" | "unavailable" | "stopped" };

// No inherited daemon context, credential helpers, proxies or client settings.
// A remote daemon must never interpret a path from the controller.
const env = { PATH: "/usr/bin:/usr/local/bin:/bin", DOCKER_HOST: "unix:///var/run/docker.sock",
  DOCKER_CONFIG: "/nonexistent/" + randomUUID() };
const options = { env, timeout: 10000, maxBuffer: 65536, encoding: "utf8" as const };
const exec = promisify(execFile);
async function docker(args: string[], signal?: AbortSignal, timeout = options.timeout) {
  const result = await exec("docker", args, { ...options, timeout, signal });
  return result.stdout.trim();
}

export function sandboxAvailable(command: TestCommand): boolean {
  try {
    const { image, argv, timeoutMs } = command;
    if (process.platform !== "linux" || typeof image !== "string" || !/^sha256:[a-f0-9]{64}$/.test(image) ||
        !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120000 ||
        !Array.isArray(argv) || argv.length < 2 || argv.length > 64 || argv[0] !== "/usr/local/bin/node" ||
        ![...argv].every(arg => typeof arg === "string" && arg.length <= 4096 && !/[\0\r\n]/.test(arg))) return false;
    scan(Buffer.from(argv.join(" ")));
    const [local] = JSON.parse(execFileSync("docker", ["image", "inspect", image], { ...options, stdio: "pipe" }));
    return local.Id === image && local.Os === "linux" && !local.Config.Volumes && !local.Config.Healthcheck &&
      (local.Config.Env ?? []).every((entry: string) => entry.startsWith("PATH="));
  } catch { return false; }
}

export async function runIsolatedTest(root: string, command: TestCommand, current: () => boolean): Promise<TestResult> {
  const name = "sf-checkout-" + randomUUID();
  let created = false;
  let status: TestResult["status"] = "unavailable";
  const authorised = () => {
    try { return current() === true; } catch { return false; }
  };
  try {
    if (!authorised()) return { status: "stopped" };
    const plan = structuredClone(command);
    if (!sandboxAvailable(plan) || root === "/" || /[,\r\n"]/.test(root) ||
        root !== realpathSync(root) || !statSync(root).isDirectory()) return { status };
    const { image, argv, timeoutMs } = plan;
    const user = (process.getuid!() || 65534) + ":" + (process.getgid!() || 65534);
    if (!authorised()) return { status: "stopped" };
    created = true; // Also clean up when the daemon loses the create acknowledgement.
    const id = await docker(["create", "--pull=never", "--name", name, "--user", user,
      "--network=none", "--ipc=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
      "--log-driver=none", "--no-healthcheck", "--cpus=1", "--pids-limit=64", "--memory=384m",
      "--memory-swap=384m", "--ulimit", "core=0:0", "--ulimit", "nofile=256:256",
      "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777",
      "--mount", `type=bind,source=${root},target=/work,readonly,bind-recursive=disabled`,
      "--workdir", "/work", "--entrypoint", argv[0], image, ...argv.slice(1)]);
    if (!/^[0-9a-f]{64}$/.test(id)) throw Error();
    const [container] = JSON.parse(await docker(["container", "inspect", id]));
    const host = container.HostConfig, mounts = container.Mounts.filter((m: { Type: string }) => m.Type !== "tmpfs");
    if (container.Image !== image || container.Config.User !== user || host.Privileged || !host.ReadonlyRootfs ||
        host.NetworkMode !== "none" || host.LogConfig.Type !== "none" || mounts.length !== 1 ||
        mounts[0].Type !== "bind" || mounts[0].Source !== root || mounts[0].Destination !== "/work" || mounts[0].RW)
      throw Error();

    // Start detached. Only docker wait's exit code crosses the boundary.
    // No test output, Docker log or host shell is available to the worker.
    if (!authorised()) status = "stopped";
    else {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), timeoutMs);
      const monitor = setInterval(() => { if (!authorised()) stop.abort(); }, 250);
      try {
        await docker(["start", id], stop.signal);
        const code = await docker(["wait", id], stop.signal, timeoutMs + 1000);
        status = code === "0" ? "passed" : "failed";
      } finally {
        clearTimeout(timer);
        clearInterval(monitor);
        if (stop.signal.aborted || !authorised()) status = "stopped";
      }
    }
  } catch { /* No infrastructure errors or tool inputs in the result. */ }
  if (created) {
    try {
      await docker(["rm", "--force", "--volumes", name]);
      if (await docker(["ps", "-aq", "--filter", "name=^/" + name + "$"])) return { status: "unavailable" };
    } catch { return { status: "unavailable" }; }
  }
  return { status };
}
