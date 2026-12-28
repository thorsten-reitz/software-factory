import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { testReport } from "./checkout-sandbox.ts";
import { digest } from "./security-manifest.ts";

// Observe the actual Node reporter with public synthetic cases. Do not pass
// the parent's test-runner IPC configuration or credentials to the child.
function tap(t: TestContext, body: string) {
  const cwd = mkdtempSync(join(process.platform === "win32" ? process.cwd() : tmpdir(), "sf-node-report-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "roads.cjs"), 'const test = require("node:test");\n' + body);
  const child = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "roads.cjs"], {
    cwd, timeout: 10000, windowsHide: true, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
  });
  assert.ifError(child.error);
  assert.notEqual(child.status, null);
  return { bytes: child.stdout, exit: child.status! };
}

test("#246 digest complete Node TAP and require a successful exit with every case passed", t => {
  const { bytes, exit } = tap(t, 'test("roads", () => console.log("PRIVATE_OUTPUT"));');
  assert.equal(exit, 0);
  assert.ok(bytes.includes("PRIVATE_OUTPUT"));
  assert.deepEqual(testReport(bytes, exit), { status: "passed", output: digest(bytes) });
  assert.deepEqual(testReport(bytes, 1), { status: "failed", output: digest(bytes) });
  for (const body of [
    'test("not connected", () => { throw Error("PRIVATE_FAILURE"); });',
    'test("road", () => {}); test.skip("junction", () => {});',
    'test.todo("not implemented");',
  ]) {
    const failed = tap(t, body);
    assert.deepEqual(testReport(failed.bytes, failed.exit), { status: "failed", output: digest(failed.bytes) });
    assert.equal(testReport(failed.bytes, 0).status, "failed");
  }
});

test("#246 a clean exit or claimed success cannot replace a bounded, complete original test report", t => {
  const { bytes } = tap(t, 'test("road", () => {});');
  const output = bytes.toString().replace(/\r\n/g, "\n");
  for (const input of ["", "All tests passed", output.slice(0, -1), output + output, output + "extra",
    output.replace("# tests 1", "# tests 0"), output.replace("# pass 1", "# pass 2"),
    output.replace("1..1", "1..2"), output.replace("ok 1 - road", "no result"),
    output.replace("# Subtest:", "# " + "x".repeat(65536) + "\n# Subtest:")])
    assert.deepEqual(testReport(Buffer.from(input), 0), { status: "unavailable" });
});
