import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config, Issue } from "./config.ts";
import { boardMarker, setState } from "./issues.ts";
import { stopDir } from "./control.ts";
import { initializeHistory, witnessPath } from "./action-history.ts";
import { reserveHandover } from "./handover-store.ts";
import { specificationOf } from "./session-work.ts";
import type { TokenPermissions } from "./github-app.ts";
import { RENEW_BEFORE_MS, TOKEN_FILE, TOKEN_MOUNT, canPush, endRunToken, maintainRunTokens, refusedCalls, runGitHub, runPermissions,
  type RunTokenDeps } from "./run-tokens.ts";
import { pendingScreenshots } from "./screenshots.ts";

const githubApps = { "app-owner": { appId: 1, installationId: 2, slug: "factory-x", keyFile: "/etc/software-factory/x.pem" } };
const posix = process.platform !== "win32";

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "sf-run-tokens-"));
  const cfg = { dataDir, githubApps, repos: ["app-owner/app", "login-owner/app"] } as unknown as Config;
  let now = Date.parse("2026-12-12T10:00:00Z"), n = 0;
  const minted: { repo: string; permissions: TokenPermissions; token: string }[] = [];
  const revoked: string[] = [];
  const failRevoke = new Set<string>();
  const states = new Map<string, "running" | "exited" | "missing">();
  const deps: RunTokenDeps = {
    mint: async (_cfg, repo, permissions) => {
      const token = `ghs_run${++n}`;
      minted.push({ repo, permissions, token });
      return { token, expires: now + 60 * 60_000, login: "factory-x[bot]", email: "9+factory-x[bot]@users.noreply.github.com", permissions };
    },
    revoke: async (token) => { if (failRevoke.has(token)) throw new Error("HTTP 502"); revoked.push(token); },
    containerState: async (name) => states.get(name) ?? "missing",
    legacy: async () => "gho_legacylogin",
    now: () => now,
    uid: () => process.getuid?.() ?? 0,
  };
  const tokenOf = (name: string) => readFileSync(join(dataDir, "run-tokens", name, "token"), "utf8");
  const meta = (name: string) => JSON.parse(readFileSync(join(dataDir, "run-tokens", `${name}.json`), "utf8"));
  return { cfg, deps, minted, revoked, failRevoke, states, tokenOf, meta, dataDir, advance: (ms: number) => { now += ms; } };
}

test("Rechte je Lauf (#76): Tabelle für Phasen, Modi, Plattform-Specs, Verbesserung und Klonen", () => {
  const ci = { checks: "read", statuses: "read" };
  for (const mode of ["new", "answer", "retry", "ci-failed", "update", "resume"] as const) {
    for (const platform of [false, true]) {
      assert.deepEqual(runPermissions({ kind: "job", phase: "check", mode, platform }),
        { contents: "read", issues: "read" });
      assert.deepEqual(runPermissions({ kind: "job", phase: "accept", mode, platform }),
        { contents: "read", pull_requests: "read", issues: "read", ...(platform ? { actions: "read", ...ci } : {}) });
    }
  }
  assert.throws(() => runPermissions({ kind: "job", phase: "unknown" } as never), /phase/);
  assert.throws(() => runPermissions({ kind: "unknown", phase: "build" } as never), /kind/);
  const build = { contents: "write", pull_requests: "write", issues: "read", actions: "read", ...ci };
  for (const mode of ["new", "answer", "rework", "change-request", "update", "reverify", "dependencies-merged"] as const) {
    assert.deepEqual(runPermissions({ kind: "job", phase: "build", mode, platform: false }), build, mode);
  }
  // Fehlgeschlagene Jobs neu starten (Playbook: CI failed, neuer Versuch)
  assert.equal(runPermissions({ kind: "job", phase: "build", mode: "ci-failed", platform: false }).actions, "write");
  assert.equal(runPermissions({ kind: "job", phase: "build", mode: "retry", platform: false }).actions, "write");
  // Workflows nur beim Bau einer Plattform-Spec, nie in Prüfung oder Abnahme
  assert.equal(runPermissions({ kind: "job", phase: "build", mode: "new", platform: false }).workflows, undefined);
  assert.equal(runPermissions({ kind: "job", phase: "build", mode: "new", platform: true }).workflows, "write");
  assert.equal(runPermissions({ kind: "job", phase: "check", mode: "new", platform: true }).workflows, undefined);
  assert.deepEqual(runPermissions({ kind: "improve" }), { contents: "write", pull_requests: "write", issues: "write" });
  assert.deepEqual(runPermissions({ kind: "clone" }), { contents: "read" });
  // Prüfung und Abnahme können nicht pushen
  assert.equal(canPush(runPermissions({ kind: "job", phase: "check", mode: "new", platform: true })), false);
  assert.equal(canPush(runPermissions({ kind: "job", phase: "accept", mode: "new", platform: true })), false);
  assert.equal(canPush(runPermissions({ kind: "job", phase: "build", mode: "new", platform: false })), true);
});

test("workflow writes come only from the current handover spec on the default branch (#99)", async () => {
  const { cfg } = setup();
  cfg.allowedUsers = ["owner"];
  const repo = "app-owner/app";
  const comment = (login: string, body: string) => ({ author: { login }, body, createdAt: new Date().toISOString() });
  const issue: Issue = {
    number: 7, title: "Feature", url: "https://github.com/app-owner/app/issues/7", labels: [],
    body: "Spec: features/product/spec.md", comments: [
      comment("factory-x[bot]", "<!-- software-factory:approved:check -->\nSpec: features/platform/spec.md"),
      comment("untrusted", "Spec: features/platform/spec.md"),
    ],
  };
  setState(cfg, repo, issue.number, { platform: true });
  const paths: string[] = [];
  const read = async (args: string[]) => {
    paths.push(args.at(-1)!);
    return args.at(-1)!.includes("/platform/") ? "**Typ:** Plattform" : "**Type:** Product";
  };
  const current = await specificationOf(cfg, repo, issue, read);
  assert.equal(current.platform, false);
  assert.deepEqual(paths, ["repos/app-owner/app/contents/features/product/spec.md"]);
  issue.comments.push(comment("factory-x", boardMarker("owner", "0123456789abcdef") + "\nSpec: features/platform/spec.md"));
  const corrected = await specificationOf(cfg, repo, issue, read);
  assert.equal(corrected.platform, true);
  assert.notEqual(corrected.revision, current.revision);
  assert.equal(paths[1], "repos/app-owner/app/contents/features/platform/spec.md");
  await assert.rejects(specificationOf(cfg, repo, issue, async () => { throw new Error("HTTP 503"); }), /503/);
  issue.comments.push(comment("owner", "Spec: features/x?ref=branch/spec.md"));
  await assert.rejects(specificationOf(cfg, repo, issue, read), /Unsafe spec/);
  issue.comments = [];
  issue.body = "**Type:** Platform";
  assert.equal((await specificationOf(cfg, repo, issue, read)).platform, false);
  assert.equal(paths.length, 2);
});

test("Token je Lauf (#76): Datei statt Umgebung, nur dieses Repo; im Login-Modus GH_TOKEN wie bisher", async () => {
  const { cfg, deps, minted, tokenOf, meta, dataDir } = setup();
  const run = await runGitHub(cfg, "sf-app-owner-app-7", "app-owner/app", { kind: "job", phase: "accept", mode: "new", platform: false }, deps);
  assert.deepEqual(minted.map((m) => m.repo), ["app-owner/app"]);
  assert.deepEqual(run.env, {});
  assert.ok(run.args.includes(`${join(dataDir, "run-tokens", "sf-app-owner-app-7")}:${TOKEN_MOUNT}:ro`));
  assert.ok(run.args.includes(`FACTORY_GITHUB_TOKEN_FILE=${TOKEN_FILE}`) && run.args.includes("FACTORY_GIT_NAME=factory-x[bot]"));
  assert.ok(!run.args.some((a) => a.includes("ghs_") || /^(GH_TOKEN|GITHUB_TOKEN)(=|$)/.test(a)), run.args.join(" "));
  assert.equal(tokenOf("sf-app-owner-app-7"), minted[0].token);
  assert.deepEqual(meta("sf-app-owner-app-7").permissions, run.permissions);
  if (posix) {
    assert.equal(statSync(join(dataDir, "run-tokens", "sf-app-owner-app-7", "token")).mode & 0o777, 0o400);
    assert.equal(statSync(join(dataDir, "run-tokens", "sf-app-owner-app-7.json")).mode & 0o777, 0o600);
  }
  // Login-Modus: unverändert
  const legacy = await runGitHub(cfg, "sf-login-owner-app-1", "login-owner/app", { kind: "clone" }, deps);
  assert.deepEqual(legacy, { args: ["-e", "GH_TOKEN"], env: { GH_TOKEN: "gho_legacylogin" }, app: false });
  assert.ok(!existsSync(join(dataDir, "run-tokens", "sf-login-owner-app-1.json")));
});

test("Token je Lauf (#76): vor dem Ablauf erneuert, am Ende alle widerrufen, verwaiste aufgeräumt", async () => {
  const { cfg, deps, minted, revoked, failRevoke, states, tokenOf, meta, dataDir, advance } = setup();
  const name = "sf-app-owner-app-9";
  await runGitHub(cfg, name, "app-owner/app", { kind: "job", phase: "build", mode: "new", platform: true }, deps);
  states.set(name, "running");
  await maintainRunTokens(cfg, deps);
  assert.equal(minted.length, 1, "noch lange gültig: nicht erneuert");
  // Ein Lauf über eine Stunde: rechtzeitig ein neues Token mit denselben Rechten, ohne Neustart (dieselbe Datei)
  advance(60 * 60_000 - RENEW_BEFORE_MS + 60_000);
  await maintainRunTokens(cfg, deps);
  assert.equal(minted.length, 2);
  assert.deepEqual(minted[1].permissions, minted[0].permissions);
  assert.equal(minted[1].repo, "app-owner/app");
  assert.equal(tokenOf(name), minted[1].token);
  advance(40 * 60_000);
  await maintainRunTokens(cfg, deps);
  assert.equal(tokenOf(name), minted[2].token, "auch nach 100 Minuten gültig");
  assert.deepEqual(meta(name).tokens, minted.map((m) => m.token));
  // Lauf beendet: alle Tokens dieses Laufs widerrufen, keine Datei bleibt
  states.set(name, "exited");
  await maintainRunTokens(cfg, deps);
  assert.deepEqual(revoked, minted.map((m) => m.token));
  assert.deepEqual(readdirSync(join(dataDir, "run-tokens")), []);

  // Gerade ausgegeben, Container noch nicht da: bleibt; danach gilt es als verwaist
  const clone = "sf-preview-app-owner-app-3-clone";
  await runGitHub(cfg, clone, "app-owner/app", { kind: "clone" }, deps);
  await maintainRunTokens(cfg, deps);
  assert.ok(existsSync(join(dataDir, "run-tokens", `${clone}.json`)));
  advance(10 * 60_000);
  await maintainRunTokens(cfg, deps);
  assert.ok(!existsSync(join(dataDir, "run-tokens", `${clone}.json`)));

  // Widerruf scheitert (GitHub nicht erreichbar): Token bleibt vermerkt und wird beim nächsten Durchlauf widerrufen
  await runGitHub(cfg, name, "app-owner/app", { kind: "job", phase: "check", mode: "new", platform: false }, deps);
  const last = minted.at(-1)!.token;
  failRevoke.add(last);
  await endRunToken(cfg, name, deps);
  assert.ok(!existsSync(join(dataDir, "run-tokens", name)), "Datei für den Container ist trotzdem weg");
  assert.deepEqual(meta(name).tokens, [last]);
  failRevoke.clear();
  await maintainRunTokens(cfg, deps);
  assert.ok(revoked.includes(last));
  assert.ok(!existsSync(join(dataDir, "run-tokens", `${name}.json`)));
});

test("Abgelehnte Aufrufe (#76): je Aufruf einmal, ohne Zugangsdaten, fremde Zeilen ignoriert", () => {
  const lines = [
    JSON.stringify({ call: "git push", reason: "refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission" }),
    JSON.stringify({ call: "git push", reason: "again" }),
    JSON.stringify({ call: "gh api repos/a/b/contents/x", reason: "HTTP 403: Resource not accessible by integration ghs_abcdefghijklmnopqrstuvwxyz0123" }),
    "kein json",
    JSON.stringify({ call: "rm -rf /", reason: "x" }),
    ...Array.from({ length: 20 }, (_, i) => JSON.stringify({ call: `gh api repos/a/b/issues/${i}`, reason: "HTTP 403" })),
  ].join("\n");
  const calls = refusedCalls(lines);
  assert.equal(calls.length, 10);
  assert.deepEqual(calls[0], { call: "git push", reason: "refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission" });
  assert.ok(!JSON.stringify(calls).includes("ghs_abc"));
  assert.ok(!calls.some((c) => c.call.startsWith("rm")));
  assert.deepEqual(refusedCalls(null), []);
});

test("Screenshots einer Abnahme (#76): nur abgelegte PNGs mit erwartetem Namen, keinen Verweisen folgen", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-shots-"));
  const upload = join(dir, "screenshots", "upload");
  mkdirSync(upload, { recursive: true });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("data")]);
  writeFileSync(join(upload, "1765533600-login-form.png"), png);
  writeFileSync(join(upload, "1765533601-not-png.png"), "PEM");
  writeFileSync(join(upload, "../../escape.png"), png);
  writeFileSync(join(upload, "Name.png"), png);
  const secret = join(dir, "secret.png");
  writeFileSync(secret, png);
  try { symlinkSync(secret, join(upload, "1765533602-link.png")); } catch {}
  assert.deepEqual(pendingScreenshots(dir).map((f) => f.name), ["1765533600-login-form.png"]);
});

test("Token je Lauf (#76): fehlt der App Actions schreibend, startet ein CI-failed-Lauf mit Actions lesend", async () => {
  const { cfg, deps, minted } = setup();
  const mint = deps.mint;
  deps.mint = async (c, repo, permissions) => {
    if (permissions.actions === "write") throw new Error("GitHub App: HTTP 422");
    return mint(c, repo, permissions);
  };
  const run = await runGitHub(cfg, "sf-app-owner-app-4", "app-owner/app", { kind: "job", phase: "build", mode: "ci-failed", platform: false }, deps);
  assert.equal(run.permissions?.actions, "read");
  assert.equal(minted.length, 1);
  // Andere fehlende Rechte: kein stilles Herabsetzen
  deps.mint = async () => { throw new Error("GitHub App: HTTP 422"); };
  await assert.rejects(runGitHub(cfg, "sf-app-owner-app-5", "app-owner/app", { kind: "job", phase: "build", mode: "new", platform: true }, deps), /422/);
});

test("#180 no credential on hold, including the legacy login and a policy change during mint", async () => {
  const f = setup();
  const repo = "app-owner/app", name = "sf-check-7";
  const run = { kind: "job", phase: "check", mode: "new", platform: false } as const;
  f.cfg.securityProfiles = { mode: "managed" };
  f.deps.legacy = async () => assert.fail("legacy credential contacted");
  await assert.rejects(runGitHub(f.cfg, name, repo, run, f.deps), /held/);
  await assert.rejects(runGitHub(f.cfg, name, "login-owner/app", run, f.deps), /held/);
  assert.equal(f.minted.length, 0);
  f.cfg.securityProfiles = { mode: "off" };
  const mint = f.deps.mint;
  f.deps.mint = async (...args) => {
    const result = await mint(...args);
    f.cfg.securityProfiles = { mode: "off", requiredSources: { "app-owner": "private" } };
    return result;
  };
  await assert.rejects(runGitHub(f.cfg, name, repo, run, f.deps), /held/);
  assert.deepEqual(f.revoked, [f.minted[0].token]);
  assert.throws(() => f.tokenOf(name), /ENOENT/);
});

test("#182 cancellation during mint revokes the token before mount and a failed revocation cannot renew", async () => {
  const f = setup(), name = "sf-app-owner-app-7", repo = "app-owner/app";
  const mint = f.deps.mint;
  f.deps.mint = async (...args) => {
    const auth = await mint(...args);
    mkdirSync(stopDir(f.cfg), { recursive: true });
    writeFileSync(join(stopDir(f.cfg), name + ".json"), JSON.stringify({ login: "operator" }));
    f.failRevoke.add(auth!.token);
    return auth;
  };
  await assert.rejects(runGitHub(f.cfg, name, repo, { kind: "job", phase: "check", mode: "new", platform: false }, f.deps), /stopped/);
  assert.throws(() => f.tokenOf(name), /ENOENT/);
  f.failRevoke.clear();
  f.states.set(name, "running");
  f.advance(35 * 60_000);
  await maintainRunTokens(f.cfg, f.deps);
  assert.equal(f.minted.length, 1);
  assert.deepEqual(f.revoked, [f.minted[0].token]);
});

test("#182 renewal rechecks operator access and reservation ownership, even during mint", async () => {
  for (const fault of ["operator", "stop", "attempt", "in-flight"]) {
    const f = setup(), name = "sf-app-owner-app-7", repo = "app-owner/app";
    f.cfg.admin = { users: ["operator"], domain: "admin.test", oauthClientId: "client" };
    f.cfg.allowedUsers = ["operator"];
    const reservation = { issue: 7, attempt: "original", operator: "operator" };
    await runGitHub(f.cfg, name, repo, { kind: "job", phase: "accept", mode: "new", platform: false, session: "one", reservation }, f.deps);
    const active = { sessionId: "one", attempt: fault === "attempt" ? "changed" : "original", revision: "spec", stop: fault === "stop" };
    setState(f.cfg, repo, 7, { active });
    f.states.set(name, "running");
    f.advance(35 * 60_000);
    if (fault === "operator") f.cfg.allowedUsers = [];
    if (fault === "in-flight") {
      const mint = f.deps.mint;
      f.deps.mint = async (...args) => {
        const auth = await mint(...args);
        setState(f.cfg, repo, 7, { active: { ...active, stop: true } });
        return auth;
      };
    }
    await maintainRunTokens(f.cfg, f.deps);
    assert.equal(f.minted.length, fault === "in-flight" ? 2 : 1, fault);
    assert.deepEqual(f.revoked, f.minted.map(m => m.token), fault);
    assert.throws(() => f.tokenOf(name), /ENOENT/);
  }
});

test("#244 an older container without session metadata cannot renew credentials for a newly reserved issue", async t => {
  const f = setup(), name = "sf-app-owner-app-7", repo = "app-owner/app";
  t.after(() => {
    rmSync(witnessPath(f.cfg), { recursive: true, force: true });
    rmSync(f.dataDir, { recursive: true, force: true });
  });
  initializeHistory(f.cfg);
  await runGitHub(f.cfg, name, repo, { kind: "job", phase: "build", mode: "new", platform: false }, f.deps);
  const { run, identity, ...earlier } = f.meta(name);
  writeFileSync(join(f.dataDir, "run-tokens", name + ".json"), JSON.stringify(earlier));
  f.states.set(name, "running");
  f.advance(35 * 60_000);
  assert.ok(reserveHandover(f.cfg, { repo, request: "7".repeat(64), pin: "8".repeat(64),
    path: "features/PROJ-57/spec.md", existing: [6] }));
  await maintainRunTokens(f.cfg, f.deps);
  assert.equal(f.minted.length, 1);
  assert.deepEqual(f.revoked, [f.minted[0].token]);
});

test("an upgrade keeps the token of a container the previous version started, and renews it with the same rights", async () => {
  // 0.4.0 recorded neither the phase nor the App, and its containers comment and label themselves.
  const earlier = { contents: "write", pull_requests: "write", issues: "write", actions: "read", checks: "read", statuses: "read" };
  for (const fault of ["", "detached", "policy", "stopped", "wider", "half", "ended"]) {
    const f = setup(), name = "sf-app-owner-app-7", repo = "app-owner/app";
    await runGitHub(f.cfg, name, repo, { kind: "job", phase: "build", mode: "new", platform: false }, f.deps);
    const { run, identity, ...rest } = f.meta(name);
    writeFileSync(join(f.dataDir, "run-tokens", name + ".json"), JSON.stringify({ ...rest,
      permissions: fault === "wider" ? { ...earlier, administration: "write" } : earlier, ...(fault === "half" ? { identity } : {}) }));
    f.states.set(name, "running");
    await maintainRunTokens(f.cfg, f.deps);
    if (!fault) assert.equal(f.tokenOf(name), f.minted[0].token);
    f.advance(35 * 60_000);
    if (fault === "detached") f.cfg.repos = [];
    if (fault === "policy") f.cfg.securityProfiles = { mode: "managed" };
    if (fault === "stopped") { mkdirSync(stopDir(f.cfg), { recursive: true }); writeFileSync(join(stopDir(f.cfg), name + ".json"), '{"login":"owner"}'); }
    if (fault === "ended") f.states.set(name, "exited");
    await maintainRunTokens(f.cfg, f.deps);
    if (fault) {
      assert.equal(f.minted.length, 1, fault);
      assert.deepEqual(f.revoked, [f.minted[0].token], fault);
      continue;
    }
    assert.deepEqual(f.minted[1].permissions, earlier);
    assert.equal(f.tokenOf(name), f.minted[1].token);
    assert.deepEqual(f.revoked, []);
  }
});

test("a setting that cannot be read right now revokes no token of a running container", async () => {
  const f = setup(), name = "sf-app-owner-app-7", repo = "app-owner/app";
  await runGitHub(f.cfg, name, repo, { kind: "job", phase: "build", mode: "new", platform: false }, f.deps);
  f.states.set(name, "running");
  f.advance(35 * 60_000);
  mkdirSync(join(f.dataDir, "workspace-map"));
  writeFileSync(join(f.dataDir, "workspace-map", "active.json"), "{");
  await maintainRunTokens(f.cfg, f.deps);
  assert.deepEqual([f.minted.length, f.revoked.length], [1, 0]);
  writeFileSync(join(f.dataDir, "workspace-map", "active.json"), "");
  f.states.set(name, "exited");
  await maintainRunTokens(f.cfg, f.deps);
  assert.equal(f.revoked.length, 1);
});

test("#180 recheck the repository, issuer, phase bounds and policy before and after renewal", async () => {
  for (const fault of ["detached", "issuer", "role", "policy", "in-flight"]) {
    const f = setup(), name = "sf-reader-7", repo = "app-owner/app";
    await runGitHub(f.cfg, name, repo, { kind: "job", phase: "accept", mode: "new", platform: false }, f.deps);
    f.states.set(name, "running");
    f.advance(35 * 60_000);
    if (fault === "detached") f.cfg.repos = [];
    if (fault === "issuer") f.cfg.githubApps = {};
    if (fault === "role") {
      const meta = f.meta(name);
      meta.permissions.issues = "write";
      writeFileSync(join(f.dataDir, "run-tokens", name + ".json"), JSON.stringify(meta));
    }
    if (fault === "policy") f.cfg.securityProfiles = { mode: "managed" };
    if (fault === "in-flight") {
      const mint = f.deps.mint;
      f.deps.mint = async (...args) => {
        const result = await mint(...args);
        f.cfg.securityProfiles = { mode: "managed" };
        return result;
      };
    }
    await maintainRunTokens(f.cfg, f.deps);
    assert.equal(f.minted.length, fault === "in-flight" ? 2 : 1, fault);
    assert.deepEqual(f.revoked, f.minted.map(m => m.token), fault);
    assert.throws(() => f.tokenOf(name), /ENOENT/);
  }
});
