// Host-only test adapter. Only the reviewed tree is mounted. The whole pinned
// tool image (including what a child can run) is part of the approval.
import { execFile, execFileSync } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { promisify } from "node:util";
import { scan } from "./archive-files.ts";
import { digest } from "./security-manifest.ts";

export type TestCommand = { image: string; argv: string[]; timeoutMs: number };
type TestResult = { status: "passed" | "failed" | "unavailable" | "stopped"; output?: string };
type Capture = { input: Buffer; inspect(stdout: Buffer, exit: number): TestResult };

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

// Only the host verifier consumes the bounded Node TAP stream. Neither log
// messages nor assertion details leave this process, even on failure.
export function testReport(stdout: Buffer, exit: number): TestResult {
  const unavailable: TestResult = { status: "unavailable" };
  if (!Number.isSafeInteger(exit) || exit < 0 || exit > 255 || stdout.length > options.maxBuffer || !isUtf8(stdout))
    return unavailable;
  const lines = stdout.toString().replace(/\r\n/g, "\n").split("\n");
  const footer = /^1\.\.(\d+)\n# tests (\d+)\n# suites (\d+)\n# pass (\d+)\n# fail (\d+)\n# cancelled (\d+)\n# skipped (\d+)\n# todo (\d+)\n# duration_ms \d+(?:\.\d+)?\n$/.exec(lines.splice(-10).join("\n"));
  if (!footer || lines.shift() !== "TAP version 13" || lines.some(s => /^(?:TAP version |1\.\.|Bail out!)/.test(s)))
    return unavailable;
  const counts = footer.slice(1).map(Number);
  const [plan, tests, suites, pass, fail, cancelled, skipped, todo] = counts;
  const top = lines.filter(s => /^(?:not )?ok \d+ - /.test(s));
  if (!counts.every(Number.isSafeInteger) || !plan || !tests || top.length !== plan ||
      tests !== pass + fail + cancelled + skipped + todo ||
      lines.filter(s => /^ *(?:not )?ok \d+ - /.test(s)).length !== tests + suites) return unavailable;
  const ok = exit === 0 && pass === tests && top.every((s, i) => s.startsWith("ok " + (i + 1) + " - ")) &&
    !lines.some(s => /^ *not ok |^ *ok \d+ - .* # (SKIP|TODO)\b/.test(s));
  return { status: ok ? "passed" : "failed", output: digest(stdout) };
}

async function verifiedTest(id: string, signal: AbortSignal, timeoutMs: number, capture?: Capture): Promise<TestResult> {
  let stdout: Buffer, code = 0;
  try {
    const start = exec("docker", ["start", "--attach", ...(capture ? ["--interactive"] : []), id],
      { ...options, encoding: "buffer", signal, timeout: timeoutMs + 1000 });
    // The independent verifier sends private input directly to the process.
    // Its one-use response must match even if the container exits early.
    let interrupted = false;
    if (capture) start.child.stdin!.on("error", () => { interrupted = true; }).end(capture.input);
    ({ stdout } = await start);
    if (interrupted) return { status: "unavailable" };
  } catch (error) {
    // An attached client may return the failed test's exit code. Never
    // treat an aborted or truncated capture as a complete observation.
    const e = error as { code: number; killed?: boolean; signal?: string; stdout: Buffer };
    if (!Number.isInteger(e.code) || e.killed || e.signal || !Buffer.isBuffer(e.stdout)) throw Error();
    stdout = e.stdout;
    code = e.code;
  }
  const [container] = JSON.parse(await docker(["container", "inspect", id], signal));
  const state = container.State;
  if (container.Id !== id || state.Status !== "exited" || state.Running || state.OOMKilled || state.Error ||
      (code !== 0 && state.ExitCode !== code)) return { status: "unavailable" };
  return capture ? capture.inspect(stdout, state.ExitCode) : testReport(stdout, state.ExitCode);
}

export async function runIsolatedTest(root: string, command: TestCommand, current: () => boolean,
                                      requireReport: boolean | Capture = false): Promise<TestResult> {
  const name = "sf-checkout-" + randomUUID();
  let created = false;
  let status: TestResult["status"] = "unavailable";
  let output: string | undefined;
  const authorised = () => {
    try { return current() === true; } catch { return false; }
  };
  try {
    if (!authorised()) return { status: "stopped" };
    const plan = structuredClone(command);
    if (!sandboxAvailable(plan) || root === "/" || /[,\r\n"]/.test(root) ||
        root !== realpathSync(root) || !statSync(root).isDirectory()) return { status };
    const { image, argv, timeoutMs } = plan;
    const capture = typeof requireReport === "object" ? requireReport : undefined;
    if (capture && (!Buffer.isBuffer(capture.input) || capture.input.length > options.maxBuffer)) return { status };
    if (requireReport === true && (argv.length !== 4 || argv[1] !== "--test" || argv[2] !== "--test-reporter=tap" ||
        !argv[3].split("/").every(part => /^[a-z0-9_][a-z0-9._-]*$/i.test(part)))) return { status };
    const user = (process.getuid!() || 65534) + ":" + (process.getgid!() || 65534);
    if (!authorised()) return { status: "stopped" };
    created = true; // Also clean up when the daemon loses the create acknowledgement.
    const id = await docker(["create", "--pull=never", "--name", name, "--user", user, ...(capture ? ["--interactive"] : []),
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

    // Ordinary worker calls remain detached and receive only the exit status.
    if (!authorised()) status = "stopped";
    else {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), timeoutMs);
      const monitor = setInterval(() => { if (!authorised()) stop.abort(); }, 250);
      try {
        if (requireReport) ({ status, output } = await verifiedTest(id, stop.signal, timeoutMs, capture));
        else {
          await docker(["start", id], stop.signal);
          const code = await docker(["wait", id], stop.signal, timeoutMs + 1000);
          status = code === "0" ? "passed" : "failed";
        }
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
  return output && (status === "passed" || status === "failed") ? { status, output } : { status };
}
