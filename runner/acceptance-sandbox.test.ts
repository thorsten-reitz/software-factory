import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acceptanceCommand, probeResult, runAcceptanceProbe } from "./acceptance-sandbox.ts";
import { checkoutTestImage } from "./checkout-sandbox-fixture.ts";
import { digest } from "./security-manifest.ts";

const probe = { path: "roads.cjs", image: "sha256:" + "a".repeat(64), timeoutMs: 15000,
  edges: [[1, 2], [2, 3], [3, 1], [4, 5], [5, 6], [6, 4]], expected: 2 };
const held = { status: "unavailable" };

test("#249 the verifier sends private input outside the fixed command and refuses invalid probes", async () => {
  const command = acceptanceCommand(probe)!;
  assert.ok(command);
  assert.deepEqual(command, acceptanceCommand({ ...probe, edges: [[11, 29]], expected: 1, path: "src/other.cjs" }));
  for (const change of [{ path: "../outside.cjs" }, { path: "/roads.cjs" }, { path: "node:fs" }, { path: "a.js" },
    { edges: [] }, { edges: [[1, 2, 3]] }, { edges: [[NaN, 1]] }, { edges: Array(129).fill([1, 2]) },
    { expected: -1 }, { expected: 1.5 }]) {
    assert.equal(acceptanceCommand({ ...probe, ...change }), undefined);
  }
  assert.deepEqual(await runAcceptanceProbe(tmpdir(), probe, () => false), held);
  assert.deepEqual(await runAcceptanceProbe(tmpdir(), { ...probe, image: "node:24" }, () => true), held);
});

test("#249 only one complete integer response from the current invocation can attest a domain result", () => {
  const id = randomUUID(), good = Buffer.from(id + " 2\n");
  const read = (line: string, exit = 0) => probeResult(Buffer.from(line), exit, id, 2);
  assert.deepEqual(probeResult(good, 0, id, 2), { status: "passed", output: digest(good) });
  assert.deepEqual(read(id + " 1\n"), { status: "failed", output: digest(id + " 1\n") });
  assert.deepEqual(probeResult(good, 1, id, 2), held);
  for (const line of ["", "2\n", "passed", randomUUID() + " 2\n", id + " 2", id + " 2.0\n", id + " 02\n",
      id + " 2\nPRIVATE", id + " 9999999999999999999\n", good.toString().repeat(2)]) {
    assert.deepEqual(read(line), held);
  }
});

test("#249 compare actual return values in the pinned container and ignore a fabricated builder pass", {
  skip: process.env.FACTORY_DOCKER_TEST !== "1" && "pending Linux Docker isolation check", timeout: 220000,
}, async t => {
  const image = checkoutTestImage(), home = mkdtempSync(join(tmpdir(), "sf-private-probe-")), root = join(home, "tree");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(root, { mode: 0o755 });
  const run = async (body: string) => {
    writeFileSync(join(root, probe.path), body);
    return runAcceptanceProbe(root, { ...probe, image }, () => true);
  };
  const wrong = await run("module.exports = () => 1;");
  assert.equal(wrong.status, "failed");
  assert.match(wrong.output!, /^[a-f0-9]{64}$/);
  assert.deepEqual(await run('console.log("PRIVATE passed 2"); process.exit(0);'), held);
  assert.deepEqual(await run('module.exports = () => "2";'), held);
  const right = await run("module.exports = edges => edges.filter(([a,b]) => a > b).length;");
  assert.equal(right.status, "passed");
  assert.match(right.output!, /^[a-f0-9]{64}$/);
});
