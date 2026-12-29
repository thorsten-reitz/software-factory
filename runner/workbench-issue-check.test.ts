import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { issueCurrent } from "../admin/workspace-issue-check.ts";
import { checkIssue } from "./workbench-bridge.ts";
import { installation } from "./workbench-service-fixture.ts";
import { syntheticMessages } from "./workbench-registration-fixture.ts";

test("#292 the independent reader requires one open issue, the exact revision and current contributor access", async t => {
  const x = await installation(t);
  const { row, cfg, actor, binding, item } = x;
  const query = { actor, binding, item };
  assert.equal(await checkIssue(query, x.path + ".missing"), false);
  let reads = 0;
  const check = (changes = {}, rows = [row], incomplete = false) =>
    issueCurrent(() => cfg, { ...query, ...changes }, async (_, repo, numbers) => {
      reads++;
      assert.equal(repo, item.repo);
      assert.deepEqual(numbers, [item.number]);
      return { sources: rows, incomplete };
    });
  assert.equal(await check({ actor: "outsider" }), false);
  assert.equal(await check({ item: { ...item, project: "another-project" } }), false);
  assert.equal(await check({ binding: "old" }), false);
  assert.equal(reads, 0);
  assert.ok(await check());
  assert.equal(await check({}, [row], true), false);
  assert.equal(await check({}, [row, row]), false);
  for (const change of [{ terminal: "closed" }, { repoId: "new" }, { sourceId: "different" },
    { sourceRevision: "2026-12-09T15:00:00.000Z" }, { type: "pr" }]) {
    assert.equal(await check({}, [{ ...row, ...change }]), false);
  }
  assert.equal(await issueCurrent(() => cfg, query, async () => {
    cfg.workbenchAssistant = { enabled: false };
    return { sources: [row], incomplete: false };
  }), false);
});

test("#292 a changed issue between submission and pickup cannot send, including after a reader restart", { timeout: 120000 }, async t => {
  const x = await installation(t);
  await x.ask(await x.page(), "Check the issue again");
  x.updateIssue([{ ...x.row, sourceRevision: "2026-12-11T15:00:00.000Z" }]);
  await x.restartAdmin();
  await x.chat().call();
  const refused = (await x.page()).live.pending;
  assert.equal(refused.status, "refused");
  assert.equal(refused.reason, "changed");
  x.updateIssue([x.row]);
  await x.chat().call();
  assert.equal(x.sends.length, 0);
  const conflict = { ...x.profile, item: { ...x.item, sourceRevision: "2026-12-11T15:00:00.000Z" } };
  writeFileSync(join(x.dir, "profiles.json"), JSON.stringify([x.profile, conflict]));
  assert.equal((await x.page()).live.reason, "policy");
});

test("#292 each subsequent model call needs a new successful issue read", { timeout: 120000 }, async t => {
  const x = await installation(t);
  x.respond((body, res) => {
    x.updateIssue([], true);
    res.writeHead(200, { "content-type": "text/event-stream" }).end(syntheticMessages(body));
  });
  await x.ask(await x.page(), "Read the source before answering");
  await x.chat().call();
  assert.equal((await x.page()).live.pending.reason, "changed");
  assert.equal(x.sends.length, 1);
});

test("#292 operator sees a provider spending hold even after a human approved the request", { timeout: 120000 }, async t => {
  const x = await installation(t, true);
  x.respond((_, res) => res.writeHead(400).end(JSON.stringify({
    type: "error", error: { type: "invalid_request_error", message: "You have reached your specified API usage limits." },
  })));
  await x.ask(await x.page(), "Ask after review");
  await x.chat().call();
  assert.equal((await x.status()).held, 1);
  assert.equal(await x.accept("author"), true);
  await x.chat().call();
  assert.equal((await x.status()).lastError, "spending");
  assert.equal((await x.page()).live.pending.reason, "spending");
  await x.chat().call();
  assert.equal(x.sends.length, 1);
});
