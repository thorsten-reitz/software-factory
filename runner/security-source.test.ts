import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { attachableFrom, attachableRepos, resetRepoCaches } from "../admin/repos.ts";
import { loadConfig } from "./config.ts";
import type { PolicySource } from "./security-manifest.ts";

const keys = generateKeyPairSync("ed25519");
const source: PolicySource = {
  repo: "sample/secure", repoId: 123, projects: ["alpha", "beta"],
  issuer: "publisher", audience: "factory", anchor: { tag: "v1.0.0", commit: "a".repeat(40) },
  app: { appId: 13, installationId: 14, slug: "reader", keyRef: "policy" },
  publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
};

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "factory-policy-source-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  const load = (candidate: unknown, extra = {}) => {
    writeFileSync(path, JSON.stringify({ repos: ["sample/work"], policySources: { channel: candidate }, ...extra }));
    return loadConfig(path);
  };
  return { load, path };
}

test("#165 accept host-owned trust pins and references, refuse secret material and malformed settings", t => {
  const { load } = fixture(t);
  assert.deepEqual(load(source).policySources, { channel: source });
  assert.deepEqual(load({ ...source, allowAuthorSignoff: ["alpha"] }).policySources?.channel.allowAuthorSignoff, ["alpha"]);
  const file = { ...source.app, keyFile: "/etc/software-factory/reader.pem", keyRef: undefined };
  assert(load({ ...source, app: file }).policySources);
  const invalid = { message: "Invalid policySources configuration" };
  for (const change of [
    { allowAuthorSignoff: true }, { allowAuthorSignoff: "alpha" }, { allowAuthorSignoff: ["*"] },
    { allowAuthorSignoff: ["alpha", "alpha"] }, { allowAuthorSignoff: ["unbound"] },
    { repo: "bad" }, { repoId: 0 }, { issuer: "bad name" }, { audience: "" },
    { anchor: { ...source.anchor, tag: "main" } }, { anchor: { ...source.anchor, commit: "HEAD" } },
    { projects: [] }, { projects: ["A"] }, { projects: ["alpha", "alpha"] },
    { app: { ...file, keyFile: "/etc/software-factory/../outside" } },
    { app: { ...file, keyRef: "extra" } }, { app: { ...source.app, legacyLogin: "human" } },
    { app: { ...source.app, token: randomUUID() } }, { privateKey: randomUUID() },
    { publicKey: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString() },
    { publicKey: source.publicKey + randomUUID() }, { publicKey: "-----BEGIN PUBLIC KEY-----\ninvalid" },
  ]) assert.throws(() => load({ ...source, ...change }), invalid);
  for (const policySources of [null, [], { "bad/name": source }, { channel: null }])
    assert.throws(() => load(source, { policySources }), invalid);
});

test("#165 distribution sources cannot overlap projects, watched repos, factory, pipelines or job credentials", t => {
  const { load } = fixture(t);
  const repo = source.repo.toUpperCase();
  for (const field of [{ repos: [repo] }, { factoryRepo: repo }, { pipelinesRepo: repo }])
    assert.throws(() => load(source, field), /Invalid policySources/);
  for (const overlap of [{ appId: 13 }, { installationId: 14 }, { keyRef: "policy" }]) {
    const app = { appId: 44, installationId: 55, slug: "job", keyRef: "worker", ...overlap };
    assert.throws(() => load(source, { githubApps: { sample: app } }), /Invalid policySources/);
  }
  const other = { ...source, repoId: 456, repo: "sample/other", projects: ["gamma"],
    app: { appId: 44, installationId: 55, slug: "other", keyRef: "other" } };
  const pair = (second: PolicySource) => load(source, { policySources: { first: source, second } });
  assert(pair(other).policySources);
  assert.throws(() => pair({ ...other, projects: ["alpha"] }), /Invalid policySources/);
  assert.throws(() => pair({ ...other, repo }), /Invalid policySources/);
});

test("#165 re-filter a warm attachment list without returning private cache keys", async t => {
  const { load } = fixture(t);
  const cfg = load(source);
  const listed = ["sample/SECURE", "sample/tool", "sample/secure-more"].map(nameWithOwner => ({ nameWithOwner }));
  assert.deepEqual(attachableFrom(cfg, ["sample"], listed).map(item => item.repo), ["sample/secure-more", "sample/tool"]);
  const before = Object.getOwnPropertyDescriptor(globalThis, "Bun");
  t.after(() => {
    resetRepoCaches();
    if (before) Object.defineProperty(globalThis, "Bun", before);
    else Reflect.deleteProperty(globalThis, "Bun");
  });
  const spawn = () => ({ stdout: JSON.stringify(listed), stderr: "", exited: Promise.resolve(0) });
  Object.defineProperty(globalThis, "Bun", { configurable: true, value: { spawn } });
  assert.equal((await attachableRepos({ ...cfg, policySources: undefined }, null, 1)).repos.length, 3);
  const result = await attachableRepos(cfg, null, 2);
  assert.equal(result.repos.length, 2);
  assert(!("key" in result));
  assert.deepEqual(await attachableRepos(cfg, null, 3), result);
});

test("#165 shell enrolment refuses policy repositories before contacting GitHub", {
  skip: process.platform === "win32" || spawnSync("jq", ["--version"]).status !== 0,
}, t => {
  const { load, path } = fixture(t);
  load(source);
  const script = join(import.meta.dirname, "../scripts/add-repo.sh");
  const check = (...args: string[]) => spawnSync("bash", ["-c",
    'gh() { exit 73; }; bun() { exit 73; }; source "$0" "$@"', script, ...args],
    { env: { PATH: process.env.PATH, FACTORY_CONFIG: path }, encoding: "utf8" });
  for (const args of [[], ["--environments-only"], ["--new-board"]]) {
    const r = check("SAMPLE/secure", ...args);
    assert.equal(r.status, 2);
    assert(!r.stderr.toLowerCase().includes(source.repo));
  }
  assert.equal(check("sample/tool").status, 73);
});

test("#174 one reviewed source per organisation can distribute a baseline before project registration", t => {
  const { load } = fixture(t);
  const channel = { ...source, projects: [], experimentOrganisation: "example" };
  assert.deepEqual(load(channel).policySources?.channel, channel);
  for (const value of [true, "", "*", "other/org", "EXAMPLE"])
    assert.throws(() => load({ ...channel, experimentOrganisation: value }), /Invalid policySources/);
  const other = { ...channel, repoId: 456, repo: "sample/other",
    app: { appId: 44, installationId: 55, slug: "other", keyRef: "other" } };
  assert.throws(() => load(source, { policySources: { channel, other } }), /Invalid policySources/);
});
