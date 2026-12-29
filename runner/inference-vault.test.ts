import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { inferenceVault, sharedSecretName, type InferenceOwner } from "./inference-vault.ts";

const alice = { kind: "personal", id: "alice" } as const;
const bob = { kind: "personal", id: "bob" } as const;
const key = (id: string) => "sk-ant-api03-" + id.repeat(32);
const subscription = "sk-ant-oat01-" + "PRIVATE_SUBSCRIPTION_MARKER";
const add = (k = key("A")) => ({ action: "add", expected: "new", key: k, requestId: randomUUID() });
const rotate = (expected: string) => ({ action: "rotate", expected, key: key("B"), requestId: randomUUID() });
type Secret = { id: string; version: number; secretValue: string; secretComment: string };

// In-memory v4 double. Only this fixture knows the bootstrap and can inspect remote values.
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "inference-vault-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "state"), credentials = join(root, "bootstrap");
  for (const dir of [directory, credentials]) mkdirSync(dir, { mode: 0o700 });
  const file = join(credentials, "inference-infisical");
  const login = { clientId: "service", clientSecret: "PRIVATE_BOOTSTRAP_MARKER" };
  writeFileSync(file, JSON.stringify(login), { mode: 0o600 });
  const infisical = { url: "https://vault.invalid", projectId: "inference", environment: "production" };
  const calls: string[] = [], writes: string[] = [], visible: string[] = [];
  const secrets = new Map<string, Secret>();
  const fault = {
    offline: false, lost: false, reject: false, approval: false, corrupt: {} as Record<string, unknown>,
    onValue: async () => {},
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push(url.href);
    assert.equal(url.origin, infisical.url);
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal);
    if (fault.offline) throw new Error("PRIVATE_TRANSPORT_MARKER");
    const body = init.body && JSON.parse(String(init.body));
    if (url.pathname === "/api/v1/auth/universal-auth/login") {
      assert.deepEqual(body, login);
      return Response.json({ accessToken: "PRIVATE_SESSION_MARKER" });
    }
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer PRIVATE_SESSION_MARKER");
    assert.match(url.pathname, /^\/api\/v4\/secrets\/(PERSONAL|ORGANISATION|PROJECT)_[A-F0-9]{64}$/);
    const name = url.pathname.split("/").at(-1)!;
    const path = name.startsWith("PERSONAL_") ? "/personal" : "/shared";
    const location = { projectId: infisical.projectId, environment: infisical.environment, secretPath: path, type: "shared" };
    const prev = secrets.get(name);
    if (!init.method || init.method === "GET") {
      const value = url.searchParams.get("viewSecretValue") === "true";
      assert.deepEqual(Object.fromEntries(url.searchParams), { ...location, includeImports: "false",
        expandSecretReferences: "false", viewSecretValue: String(value) });
      if (!prev) return new Response(null, { status: 404 });
      if (value) { visible.push(name); await fault.onValue(); }
      return Response.json({ secret: { ...location, ...prev, workspace: location.projectId, secretKey: name,
        secretValueHidden: !value, secretValue: value ? prev.secretValue : "", ...fault.corrupt } });
    }
    writes.push(init.method);
    assert.equal(path, "/personal");
    if (fault.reject) return new Response("PRIVATE_DENIAL_MARKER", { status: 403 });
    if (fault.approval) return Response.json({ approval: { result: "PRIVATE_APPROVAL_MARKER" } });
    if (init.method === "DELETE") {
      assert.deepEqual(body, location);
      assert.ok(secrets.delete(name));
    } else {
      const { secretComment, secretValue, ...scope } = body;
      assert.deepEqual(scope, location);
      assert.match(secretComment, /^[a-f0-9]{64}$/);
      assert.equal(init.method, prev ? "PATCH" : "POST");
      secrets.set(name, { id: prev?.id ?? randomUUID(), version: (prev?.version ?? 0) + 1, secretComment, secretValue });
    }
    if (fault.lost) { fault.offline = true; throw new Error("PRIVATE_LOST_MARKER"); }
    return Response.json({ secret: { secretValue: prev?.secretValue ?? body.secretValue } });
  };
  const audit = () => readdirSync(directory).flatMap(dir => readdirSync(join(directory, dir))
    .map(file => readFileSync(join(directory, dir, file), "utf8"))).join("\n");
  const restart = () => inferenceVault({ directory, credentials, infisical, fetcher });
  return { vault: restart(), restart, directory, calls, visible, writes, fault, secrets, audit, file, infisical };
}

test("#300 self-service isolates principals, validates without provider calls and never echoes secrets", async t => {
  const { vault, visible, writes, secrets, audit, calls } = fixture(t);
  const request = add();
  assert.deepEqual(await vault.status("Alice"), { status: "empty" });
  const a = await vault.manage("Alice", request);
  assert.equal(a.result?.status, "added");
  assert.match(a.version!, /^[a-f0-9]{64}$/);
  assert.deepEqual(await vault.status("bob", request.requestId), { status: "empty" });
  const b = await vault.manage("bob", { ...request, key: key("C") });
  assert.notEqual(a.version, b.version);
  assert.equal(secrets.size, 2);
  assert.equal(await vault.resolve(bob, a.version!), undefined);
  assert.equal(await vault.resolve(alice, b.version!), undefined);
  assert.deepEqual(visible, []);
  const validation = await vault.manage("alice", { action: "validate", expected: a.version, requestId: randomUUID() });
  assert.equal(validation.result?.status, "validated");
  assert.equal(await vault.resolve(alice, a.version!), key("A"));
  assert.equal(await vault.resolve(bob, b.version!), key("C"));
  const stale = await vault.manage("bob", rotate(a.version!));
  assert.equal(stale.result?.status, "stale");
  const rotated = await vault.manage("alice", rotate(a.version!));
  assert.equal(rotated.result?.status, "rotated");
  assert.notEqual(rotated.version, a.version);
  assert.equal(await vault.resolve(alice, a.version!), undefined);
  assert.equal(await vault.resolve(alice, rotated.version!), key("B"));
  assert.deepEqual(writes, ["POST", "POST", "PATCH"]);
  assert.doesNotMatch(JSON.stringify([a, b, validation, stale, rotated, calls, audit()]), /sk-ant-|PRIVATE_|secretValue/);
  assert.match(audit(), /"status":"rotated"/);
});

test("#300 loss of access while reading vault metadata prevents a subsequent write", async t => {
  const { vault, calls, writes } = fixture(t);
  const granted = () => !calls.some(url => url.includes("/api/v4/secrets/"));
  assert.equal((await vault.manage("alice", add(), granted)).status, "unavailable");
  assert.equal(granted(), false);
  assert.deepEqual(writes, []);
});

test("#300 local withdrawal survives a vault outage or rejected deletion until confirmed", async t => {
  const { vault, fault, restart, visible, secrets } = fixture(t);
  const { version } = await vault.manage("alice", add());
  const revoke = () => ({ action: "revoke", requestId: randomUUID(), expected: version! });
  fault.offline = true;
  assert.equal((await vault.manage("alice", revoke())).status, "unavailable");
  fault.offline = false;
  assert.equal((await restart().status("alice")).status, "withdrawn");
  assert.equal(await restart().resolve(alice, version!), undefined);
  fault.reject = true;
  assert.equal((await restart().manage("alice", revoke())).status, "withdrawn");
  assert.equal(await restart().resolve(alice, version!), undefined);
  assert.equal(secrets.size, 1);
  assert.deepEqual(visible, []);
  fault.reject = false;
  assert.equal((await restart().manage("alice", revoke())).status, "revoked");
  assert.equal(secrets.size, 0);
});

test("#300 lost replies survive restart and retries never repeat a write or revive revoked versions", async t => {
  const { restart, fault, audit, writes, secrets } = fixture(t);
  const lost = async (request: { action: string; requestId: string }, outcome: string) => {
    fault.lost = true;
    assert.equal((await restart().manage("alice", request)).status, "unavailable");
    fault.offline = fault.lost = false;
    const view = await restart().status("alice", request.requestId);
    assert.equal(view.result?.status, outcome);
    assert.deepEqual(await restart().manage("alice", request), view);
    return view.version!;
  };
  const first = add();
  const a = await lost(first, "added");
  const b = await lost(rotate(a), "rotated");
  const revoked = await lost({ action: "revoke", requestId: randomUUID(), expected: b }, "revoked");
  assert.equal(secrets.size, 0);
  assert.equal((await restart().manage("alice", first)).status, "revoked");
  assert.equal((await restart().manage("alice", add())).result?.status, "stale");
  const newer = await restart().manage("alice", { ...add(), expected: revoked });
  assert.equal(newer.status, "active");
  assert.notEqual(newer.version, a);
  assert.equal(await restart().resolve(alice, a), undefined);
  assert.equal(await restart().resolve(alice, b), undefined);
  assert.deepEqual(writes, ["POST", "PATCH", "DELETE", "POST"]);
  assert.doesNotMatch(audit(), /sk-ant-|PRIVATE_/);
});

test("#300 conflicting writes claim one sequence number, and in-flight reads observe new holds", async t => {
  const { vault, restart, fault, writes } = fixture(t);
  await Promise.all([vault.manage("alice", add()), restart().manage("alice", add(key("C")))]);
  const { version } = await vault.status("alice");
  assert.deepEqual(writes, ["POST"]);
  assert.ok(version);
  fault.onValue = async () => restart().exhaust(alice, version);
  assert.equal(await vault.resolve(alice, version), undefined);
  assert.equal((await restart().status("alice")).status, "exhausted");
  fault.onValue = async () => {};
  assert.equal(await restart().resolve(alice, version), undefined);
  const next = await restart().manage("alice", rotate(version));
  await restart().exhaust(alice, version);
  assert.equal(await restart().resolve(alice, next.version!), key("B"));
  fault.onValue = async () => {
    await restart().manage("alice", { action: "revoke", expected: next.version, requestId: randomUUID() });
  };
  assert.equal(await vault.resolve(alice, next.version!), undefined);
});

test("#300 an unconfirmed change holds old work and cannot be replayed by changing the request", async t => {
  const { vault, restart, fault, writes, visible, audit } = fixture(t);
  const { version } = await vault.manage("alice", add());
  assert.ok(version);
  fault.approval = true;
  const change = rotate(version);
  const pending = await vault.manage("alice", change);
  assert.deepEqual(pending, { status: "held", result: { requestId: change.requestId, status: "pending" } });
  fault.approval = false;
  assert.deepEqual(await restart().manage("alice", change), pending);
  const altered = await restart().manage("alice", { action: "revoke", expected: version, requestId: change.requestId });
  assert.equal(altered.result?.status, "stale");
  assert.equal((await restart().manage("alice", rotate(version))).result?.status, "stale");
  assert.equal(await restart().resolve(alice, version), undefined);
  assert.deepEqual(writes, ["POST", "PATCH"]);
  assert.deepEqual(visible, []);
  assert.doesNotMatch(JSON.stringify([pending, altered, audit()]), /PRIVATE_|sk-ant-/);
});

test("#300 external changes, removal and a missing audit record do not silently re-enrol a key", async t => {
  const { vault, restart, secrets, directory, writes, visible } = fixture(t);
  const { version } = await vault.manage("alice", add());
  assert.ok(version);
  const [[name, remote]] = [...secrets];
  remote.version++;
  assert.equal(await restart().resolve(alice, version), undefined);
  assert.equal((await restart().status("alice")).status, "held");
  secrets.delete(name);
  assert.equal((await restart().manage("alice", add())).result?.status, "stale");
  remote.version--;
  secrets.set(name, remote);
  unlinkSync(join(directory, name, "0000000001.json"));
  assert.equal((await restart().status("alice")).status, "unavailable");
  assert.equal(await restart().resolve(alice, version), undefined);
  assert.deepEqual(writes, ["POST"]);
  assert.deepEqual(visible, []);
});

test("#300 no client locations, subscription tokens, arbitrary credentials, fallback or raw failure bodies", async t => {
  const { vault, fault, calls, file, writes, infisical, audit } = fixture(t);
  for (const body of [{ ...add(), owner: "bob" }, { ...add(), secretPath: "/shared" },
    { ...add(), requestId: subscription }, add(subscription), add("arbitrary"), add(key("A") + "\n")]) {
    const result = await vault.manage("alice", body);
    assert.equal(result.status, "held");
    assert.doesNotMatch(JSON.stringify(result), /sk-ant-/);
  }
  assert.equal((await vault.manage("../alice", add())).status, "unavailable");
  assert.deepEqual(calls, []);
  fault.reject = true;
  const result = await vault.manage("alice", add());
  assert.equal(result.result?.status, "unavailable");
  fault.reject = false;
  const { version } = await vault.manage("alice", add());
  assert.ok(version);
  fault.offline = true;
  assert.equal(await vault.resolve(alice, version), undefined);
  assert.deepEqual(await vault.status("alice"), { status: "unavailable" });
  fault.offline = false;
  for (const corrupt of [{ secretPath: "/shared" }, { workspace: "other" }, { id: "" }, { version: "1" },
    { type: "personal" }, { secretKey: "OTHER" }, { secretValue: subscription }, { secretValueHidden: true }]) {
    fault.corrupt = corrupt;
    assert.equal(await vault.resolve(alice, version), undefined);
  }
  fault.corrupt = {};
  const count = calls.length;
  infisical.url = "http://vault.invalid";
  assert.equal(await vault.resolve(alice, version), undefined);
  infisical.url = "https://vault.invalid";
  unlinkSync(file);
  assert.equal(await vault.resolve(alice, version), undefined);
  assert.equal(calls.length, count);
  assert.deepEqual(writes, ["POST", "POST"]);
  assert.doesNotMatch(JSON.stringify([result, audit()]), /PRIVATE_|sk-ant-/);
});

test("#300 operator-provisioned organisation and project accounts are distinct and strictly versioned", async t => {
  const { vault, restart, secrets, writes } = fixture(t);
  assert.throws(() => sharedSecretName(alice));
  const owners: InferenceOwner[] = [{ kind: "organisation", id: "billing" }, { kind: "project", id: "billing" }];
  for (const owner of owners) {
    const name = sharedSecretName(owner);
    const remote = { id: randomUUID(), version: 1, secretValue: key("D"), secretComment: "" };
    secrets.set(name, remote);
    const { version } = await vault.metadata(owner);
    assert.ok(version);
    assert.equal(await vault.resolve(owner, version), key("D"));
    await vault.exhaust(owner, version);
    assert.equal(await restart().resolve(owner, version), undefined);
    remote.version++;
    assert.equal(await vault.resolve(owner, version), undefined);
    const next = await vault.metadata(owner);
    assert.equal(next.status, "active");
    remote.id = randomUUID();
    assert.equal(await vault.resolve(owner, next.version!), undefined);
    remote.secretValue = subscription;
    assert.equal(await vault.resolve(owner, (await vault.metadata(owner)).version!), undefined);
  }
  assert.equal(secrets.size, 2);
  assert.deepEqual(writes, []);
});
