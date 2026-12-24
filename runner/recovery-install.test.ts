import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const bash = process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\bash.exe" : "bash";

// Run copies with all system paths redirected and every package, network, release and service operation stubbed.
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sf-install-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pwd = execFileSync(bash, ["-c", "pwd"], { cwd: root, encoding: "utf8" }).trim();
  const put = (path: string, data: string) => writeFileSync(join(root, path), data, { mode: 0o755 });
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  for (const d of ["bin", "deploy", "ops/admin", "ops/observability", "etc/software-factory", "etc/systemd/system",
    "usr/local/bin", "root/.bun/bin", "var/lib/software-factory/jobs"])
    mkdirSync(join(root, d), { recursive: true });
  for (const path of ["setup.sh", "ops/install-commands.sh", "ops/install-backup.sh"]) {
    const src = readFileSync(join(import.meta.dirname, "..", path), "utf8").replaceAll("\r\n", "\n");
    put(path, src.replace(/\/(?:etc|var|root|usr\/local|run)\//g, p => pwd + p));
  }
  for (const name of ["", "-admin", "-backup", "-backup.timer"])
    put("deploy/software-factory" + name + (name.endsWith(".timer") ? "" : ".service"), "unit");
  put("ops/release-lib.sh", `fetch_releases() { echo fetch >> trace; }
newest_release() { echo v1.2.3; }
checkout_release() { echo checkout >> trace; }
release_at_head() { echo v1.2.3; }
local_image() { echo fixture; }
fetch_image() { echo fetch_image >> trace; }
use_image() { :; }
write_state() { :; }
build_image() { echo build >> trace; }
`);
  put("trace", "");
  put("etc/software-factory/config.json", "{}");
  put("etc/software-factory/secrets.env", "ANTHROPIC_API_KEY=fixture\n");
  put("root/.bun/bin/bun", "#!/bin/bash\nexit 1\n");
  for (const op of ["ops/admin/admin.sh", "ops/observability/obs.sh"])
    put(op, "#!/bin/bash\necho " + op + " >> trace\n");
  for (const name of ["id", "apt-get", "install", ...(process.platform === "win32" ? ["chmod"] : []), "systemctl", "docker", "gh", "git", "jq", "curl", "flock"]) {
    put("bin/" + name, `#!/bin/bash
echo "${name} $*" >> trace
case "${name} $1" in
  "id -u") echo 0 ;;
  "systemctl list-units") echo "$UNITS" ;;
  "systemctl show") echo "\${UNIT_FILE_STATE:-disabled}" ;;
  "docker ps") echo "$CONTAINERS" ;;
  "git -C") [ "$UNSUPPORTED" != yes ] ;;
  "jq -er") echo "$PWD/var/lib/software-factory" ;;
  "jq -e") [[ "$2" != .preview* ]] ;;
  "curl "*) exit 1 ;;
esac
`);
  }
  function run(args: string[], vars = {}) {
    put("trace", "");
    const result = spawnSync(bash, ["-c", 'export PATH="$PWD/bin:/usr/bin:/bin"; exec bash "$@"', "test", ...args], {
      cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...vars } });
    return { code: result.status, log: read("trace"), err: result.stderr + result.stdout + read("trace") };
  }
  return { root, run, put, read };
}

test("#126 recovery installs disabled units and the migration CLI even with a fully provisioned config", t => {
  const { run, read, root } = fixture(t);
  for (const args of [["--recovery"], ["--main", "--recovery"], ["--recovery", "--main"]]) {
    const { code, log, err } = run(["setup.sh", ...args]);
    assert.equal(code, 0, err);
    if (args.includes("--main")) assert.doesNotMatch(log, /checkout|fetch/);
    else assert.match(log, /checkout[\s\S]*fetch_image/);
    assert.doesNotMatch(log, /systemctl (enable|start|restart)|admin.sh|obs.sh|^curl /m);
    assert.match(log, /systemctl disable software-factory.service software-factory-admin.service/);
    assert.match(log, /systemctl disable software-factory-backup.timer/);
    assert.ok(existsSync(join(root, "etc/systemd/system/software-factory-admin.service")));
  }
  // factory-backup status and factory-sessions list on the new host leave empty folders
  for (const name of ["archives", "sessions"]) mkdirSync(join(root, "var/lib/software-factory", name));
  const again = run(["setup.sh", "--recovery"]);
  assert.equal(again.code, 0, again.err);
  const cli = "usr/local/bin/factory-migrate";
  assert.match(read(cli), /FACTORY_ARCHIVE_SIGNING_KEY=/);
  assert.match(read(cli), /FACTORY_ARCHIVE_RECIPIENT=/);
  assert.doesNotMatch(read(cli), /secrets.env/);
  assert.match(run([cli, "prepare"]).log, /flock -n .*software-factory-migrate.lock .*factory-migrate.ts prepare/);
  if (process.platform !== "win32") assert.equal(statSync(join(root, cli)).mode & 0o777, 0o700);
});

test("#126 recovery refuses a running source, existing work or an old setup before starting or disabling any service", t => {
  const { run, put, root } = fixture(t);
  const refuse = (expected: RegExp, vars = {}) => {
    const { code, log, err } = run(["setup.sh", "--recovery"], vars);
    assert.notEqual(code, 0);
    assert.match(err, expected);
    assert.doesNotMatch(log, /systemctl (disable|enable|start|stop|restart)|checkout|build/);
  };
  refuse(/neuen Server/, { UNITS: "software-factory-admin.service loaded active running" });
  refuse(/neuen Server/, { UNITS: "software-factory-backup.timer loaded activating start" });
  refuse(/Factory-Jobs/, { CONTAINERS: "job" });
  refuse(/--recovery noch nicht/, { UNSUPPORTED: "yes" });
  mkdirSync(join(root, "var/lib/software-factory/sessions/old"), { recursive: true });
  refuse(/leerer dataDir/);
  rmSync(join(root, "var/lib/software-factory/sessions"), { recursive: true });
  put("var/lib/software-factory/jobs/old", "held");
  refuse(/leerer dataDir/);
});

test("#126 recovery fails closed if unit state cannot be verified as disabled", t => {
  const { run } = fixture(t);
  const { code, log, err } = run(["setup.sh", "--main", "--recovery"], { UNIT_FILE_STATE: "enabled" });
  assert.notEqual(code, 0);
  assert.match(err, /nicht deaktiviert/);
  assert.doesNotMatch(log, /systemctl (enable|start|restart)/);
});

test("#126 ordinary setup retains service startup and rollout installs the source command", t => {
  const { run, root } = fixture(t);
  const { code, log, err } = run(["setup.sh", "--main"]);
  assert.equal(code, 0, err);
  assert.match(log, /systemctl enable --now software-factory-backup.timer/);
  assert.match(log, /systemctl restart software-factory/);
  assert.match(log, /ops\/admin\/admin.sh/);
  assert.match(log, /ops\/observability\/obs.sh/);
  const cli = join(root, "usr/local/bin/factory-migrate");
  rmSync(cli);
  assert.equal(run(["ops/install-commands.sh"]).code, 0);
  assert.ok(existsSync(cli));
});
