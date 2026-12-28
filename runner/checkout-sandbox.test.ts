import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkoutTestImage } from "./checkout-sandbox-fixture.ts";
import { runIsolatedTest, sandboxAvailable } from "./checkout-sandbox.ts";

test("#245 no local execution fallback for an unpinned image, unknown tool, missing sandbox or revoked job", async () => {
  const command = { image: "node:24", argv: ["/usr/local/bin/node", "--test"], timeoutMs: 10000 };
  assert.ok(!sandboxAvailable(command));
  assert.deepEqual(await runIsolatedTest(tmpdir(), command, () => true), { status: "unavailable" });
  command.image = "sha256:" + "e".repeat(64);
  assert.ok(!sandboxAvailable({ ...command, argv: ["/bin/sh", "script"] }));
  assert.ok(!sandboxAvailable({ ...command, timeoutMs: 0 }));
  assert.deepEqual(await runIsolatedTest(tmpdir(), command, () => false), { status: "stopped" });
  assert.deepEqual(await runIsolatedTest(tmpdir(), command, () => { throw Error("grant lost"); }), { status: "stopped" });
});

test("#245 real Docker confines a reviewed Node test and its child to the approved tree and disposable scratch", {
  skip: process.env.FACTORY_DOCKER_TEST !== "1" && "pending Linux Docker isolation check", timeout: 180000,
}, async t => {
  const home = mkdtempSync(join(tmpdir(), "sf-sandbox-test-")), root = join(home, "tree");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(root, { mode: 0o755 });
  const hidden = join(home, "scenarios.json");
  writeFileSync(hidden, "PRIVATE_SCENARIO");
  const image = checkoutTestImage();
  let received = 0;
  const receiver = createServer(socket => socket.on("data", chunk => { received += chunk.length; }));
  await new Promise<void>((resolve, reject) => receiver.on("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { receiver.close(); });
  const address = receiver.address();
  assert.ok(address && typeof address === "object");
  const secret = process.env.SF_TEST_SYNTHETIC_CREDENTIAL;
  process.env.SF_TEST_SYNTHETIC_CREDENTIAL = "LOCAL_ONLY";
  t.after(() => {
    if (secret === undefined) delete process.env.SF_TEST_SYNTHETIC_CREDENTIAL;
    else process.env.SF_TEST_SYNTHETIC_CREDENTIAL = secret;
  });

  writeFileSync(join(root, "roads.cjs"), "module.exports = ['A', 'B'];");
  writeFileSync(join(root, "roads.test.cjs"), `
    const assert = require("node:assert/strict"), fs = require("node:fs");
    assert.deepEqual(require("./roads.cjs"), ["A", "B"]);
    assert.ok(!fs.existsSync("/tmp/cache"));
    fs.writeFileSync("/tmp/cache", "temporary");
    const child = require("node:child_process").spawnSync(process.execPath, ["child.cjs"], { timeout: 5000 });
    assert.equal(child.status, 0);
  `);
  writeFileSync(join(root, "child.cjs"), `
    const assert = require("node:assert/strict"), fs = require("node:fs");
    assert.notEqual(process.getuid(), 0);
    assert.equal(process.env.SF_TEST_SYNTHETIC_CREDENTIAL, undefined);
    assert.equal(process.env.GH_TOKEN, undefined);
    assert.equal(fs.readFileSync("/tmp/cache", "utf8"), "temporary");
    for (const path of [${JSON.stringify(hidden)}, "../scenarios.json", "/run/docker.sock", "/work/.git",
      "/bin/sh", "/usr/bin/git", "/run/secrets"]) assert.ok(!fs.existsSync(path));
    assert.throws(() => fs.writeFileSync("/work/roads.cjs", "unreviewed"));
    assert.throws(() => fs.writeFileSync("/outside", "persistent"));
    assert.ok(Object.keys(require("node:os").networkInterfaces()).every(name => name === "lo"));
    process.exitCode = 1;
    const connection = require("node:net").connect(${address.port}, "127.0.0.1");
    connection.on("connect", () => connection.end("forbidden"));
    connection.on("error", () => { process.exitCode = 0; });
  `);
  const command = { image, argv: ["/usr/local/bin/node", "--test", "roads.test.cjs"], timeoutMs: 15000 };
  assert.ok(sandboxAvailable(command));
  assert.ok(!sandboxAvailable({ ...command, argv: [...command.argv, "token=SYNTHETIC_SECRET"] }));
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await runIsolatedTest(root, command, () => true), { status: "passed" });
  }
  assert.equal(received, 0);
  assert.deepEqual(readdirSync(root).sort(), ["child.cjs", "roads.cjs", "roads.test.cjs"]);
  const failure = { ...command, argv: [command.argv[0], "-e", "console.error('PRIVATE'); process.exit(1)"] };
  assert.deepEqual(await runIsolatedTest(root, failure, () => true), { status: "failed" });
  const marker = randomUUID();
  const waiting = { ...command, argv: [command.argv[0], "-e", "setInterval(() => {}, 1000)", marker] };
  const present = (all: boolean) => execFileSync("docker", ["ps", ...(all ? ["-a"] : []), "--no-trunc",
    "--filter", "name=sf-checkout-", "--format", "{{.Command}}"], { encoding: "utf8", timeout: 5000 }).includes(marker);
  let revoked = false;
  assert.deepEqual(await runIsolatedTest(root, waiting, () => {
    if (present(false)) revoked = true;
    return !revoked;
  }), { status: "stopped" });
  assert.ok(revoked);
  assert.ok(!present(true));
  assert.deepEqual(await runIsolatedTest(root, { ...waiting, timeoutMs: 2000 }, () => true), { status: "stopped" });
  assert.ok(!present(true));
});
