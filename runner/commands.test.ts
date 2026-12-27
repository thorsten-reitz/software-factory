// Tests für ops/install-commands.sh: Jeder Rollout erneuert die Befehle factory-*, auch einer mit dem ersten factory-rollout.
// Läuft in einer Kopie der Skripte, ohne root, Docker oder systemd.
// Ausführen: node --test runner/commands.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const COMMANDS = ["factory-admin", "factory-improve", "factory-migrate", "factory-obs", "factory-rollout", "factory-sessions", "factory-stats"];
/** Pfad für bash, auch unter Windows */
const sh = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

/** Factory-Ordner mit den echten Skripten, statt root, Docker, systemd und Backup-Dienst Attrappen, die mitschreiben */
function factory() {
  const dir = mkdtempSync(join(tmpdir(), "sf-commands-"));
  const at = (...p: string[]) => join(dir, ...p);
  for (const d of ["factory/ops/admin", "factory/deploy", "bin", "fake", "units", "conf"]) mkdirSync(at(d), { recursive: true });
  for (const f of ["ops/install-commands.sh", "ops/admin/admin.sh", "deploy/software-factory.service"]) cpSync(join(ROOT, f), at("factory", f));
  const script = (path: string, body: string) => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };
  const log = sh(at("log"));
  writeFileSync(at("log"), "");
  script(at("factory/ops/install-backup.sh"), `echo install-backup >> "${log}"`);
  script(at("fake/id"), "echo 0");
  for (const c of ["git", "docker", "systemctl"]) script(at("fake", c), `echo "${c} $*" >> "${log}"`);
  const run = (cmd: string, ...args: string[]) => spawnSync("bash", ["-c", `PATH="${sh(at("fake"))}:$PATH"; exec "$@"`, "bash", cmd, ...args], {
    encoding: "utf8", env: { ...process.env, FACTORY_BIN_DIR: sh(at("bin")), FACTORY_CONF_DIR: sh(at("conf")) },
  });
  return { at, run, script, dir: sh(at("factory")), log: () => readFileSync(at("log"), "utf8"), command: (n: string) => readFileSync(at("bin", n), "utf8") };
}

test("Rollout erneuert alle Befehle, auch ohne Admin-Seite", () => {
  const f = factory();
  const r = f.run(`${f.dir}/ops/admin/admin.sh`, "refresh");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(f.at("bin")).sort(), COMMANDS); // keine Temporärdateien übrig
  assert.equal(f.command("factory-sessions"), `#!/bin/sh\nexec /root/.bun/bin/bun ${f.dir}/scripts/factory-sessions.ts "$@"\n`);
  assert.equal(f.command("factory-rollout"), `#!/bin/sh\nexec ${f.dir}/ops/rollout.sh "$@"\n`);
  assert.match(f.command("factory-improve"), /^#!\/bin\/sh\n[^]*touch \/var\/lib\/software-factory\/improve-requested && echo "[^"]+"\n$/);
  assert.match(f.log(), /^install-backup$/m);
  // Jeder Befehl zeigt auf ein Skript, das es im Repo gibt
  for (const c of COMMANDS.filter((c) => c !== "factory-improve")) {
    const target = f.command(c).match(/(?:scripts|ops)\/[^"\s]+/)?.[0];
    assert.ok(target && existsSync(join(ROOT, target)), `${c}: ${target}`);
  }
  if (process.platform !== "win32") {
    // Sitzungen und Umzug nur für root, der Rest für alle ausführbar
    for (const c of COMMANDS) assert.equal(statSync(f.at("bin", c)).mode & 0o777, ["factory-sessions", "factory-migrate"].includes(c) ? 0o700 : 0o755, c);
  }
});

test("Das erste factory-rollout ersetzt sich beim nächsten Lauf und läuft dabei zu Ende", () => {
  const f = factory();
  // Fassung von vor den Veröffentlichungen (setup.sh vor #69), nur der Ordner der Units ist ein anderer
  f.script(f.at("bin/factory-rollout"), `set -e
cd "${f.dir}"
git pull --ff-only
docker build -q -t software-factory-job:latest -f image/Dockerfile . >/dev/null
sed "s#/opt/software-factory#${f.dir}#g" deploy/software-factory.service > "${sh(f.at("units"))}/software-factory.service"
systemctl daemon-reload
systemctl restart software-factory
"${f.dir}/ops/admin/admin.sh" refresh || echo "Admin-Seite nicht aktualisiert, Details oben (factory-admin install)"
echo "Factory aktualisiert: $(git log -1 --format='%h %s')"`);
  const r = f.run(sh(f.at("bin/factory-rollout")));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Factory aktualisiert/);
  assert.doesNotMatch(r.stdout, /Admin-Seite nicht aktualisiert/);
  assert.match(f.log(), /git pull --ff-only/);
  assert.deepEqual(readdirSync(f.at("bin")).sort(), COMMANDS);
  assert.equal(f.command("factory-rollout"), `#!/bin/sh\nexec ${f.dir}/ops/rollout.sh "$@"\n`);
});

test("Der Weg zurück wartet auf aktive Läufe, der Weg nach vorn übernimmt sie", () => {
  const f = factory();
  // Nur die Funktionen, ohne den Aufruf am Ende: Sperre, Registry und systemd gibt es hier nicht
  const text = readFileSync(join(ROOT, "ops/rollout.sh"), "utf8").replace(/\r\n/g, "\n");
  cpSync(join(ROOT, "ops/release-lib.sh"), f.at("factory/ops/release-lib.sh"));
  writeFileSync(f.at("factory/ops/functions.sh"), text.replace(/\nmain "\$@"[^]*$/, '\ncheck_active_runs "$1" "$2" "${3:-}"\necho weiter\n'), { mode: 0o755 });
  const check = (running: string[], from: string, to: string, force = "") => {
    f.script(f.at("fake/docker"), `case "$*" in *software-factory=1*) printf '%s\\n' ${running.join(" ")} ;; esac`);
    return f.run(sh(f.at("factory/ops/functions.sh")), from, to, force);
  };
  const jobs = ["sf-a-b-7", "sf-a-b-9"];
  for (const [from, to] of [["v0.5.0", "v0.4.0"], ["v0.10.0", "v0.9.0"], ["a922893", "v0.5.0"]]) {
    const r = check(jobs, from, to);
    assert.equal(r.status, 1, from + r.stdout);
    assert.match(r.stderr, /sf-a-b-7 sf-a-b-9.*Nichts geändert/);
    assert.match(check(jobs, from, to, "1").stdout, /weiter/);
    assert.match(check([], from, to).stdout, /weiter/);
  }
  for (const [from, to] of [["v0.4.0", "v0.5.0"], ["v0.9.0", "v0.10.0"], ["v0.5.0", "v0.5.0"]]) {
    const r = check(jobs, from, to);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /gehen beim Neustart weiter: sf-a-b-7 sf-a-b-9/);
  }
  f.script(f.at("fake/docker"), "exit 1");
  assert.equal(f.run(sh(f.at("factory/ops/functions.sh")), "v0.4.0", "v0.5.0", "").status, 1);
});
