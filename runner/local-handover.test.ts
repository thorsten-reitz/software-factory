import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHandler } from "../admin/main.ts";
import { legacyIssueGate } from "./agent-gate.ts";
import { containerName } from "./control.ts";
import type { LocalCommand, LocalItem, LocalPage } from "./local-contract.ts";
import { localFixture } from "./local-handover-fixture.ts";
import { acknowledgeLocalStop } from "./local-handover.ts";
import { fingerprint } from "./security-action-storage.ts";
import { confirmSupervision, previewSupervision } from "./supervised-operations.ts";
import { claimPickup, signalPickup, stopPickups } from "./supervised-pickup.ts";
import { queue } from "./supervised-queue.ts";

const command = ({ id, confirmation, claim }: LocalItem, action: LocalCommand["action"],
    candidate?: LocalCommand["candidate"]): LocalCommand => ({ id, confirmation: confirmation!, claim, action, candidate, requestId: randomUUID() });
const download = (item: LocalItem) => "?id=" + item.id + "&claim=" + item.claim;
async function fixture(t: TestContext) {
  const f = await localFixture(t);
  const origin = "https://" + f.cfg.admin!.domain;
  const request = (login: string, query = "", body?: unknown, token = "", source = origin) =>
    new Request(origin + "/workspace/local" + query, {
      method: body ? "POST" : "GET", headers: { "x-forwarded-user": login, origin: source,
        "content-type": "application/json", "x-csrf-token": token }, body: JSON.stringify(body),
    });
  async function page(login = "owner", id?: string): Promise<LocalPage> {
    const res = await f.handle(request(login, id ? "?requestId=" + id : ""));
    assert.equal(res.status, 200);
    return res.json();
  }
  async function post(input: unknown, p: LocalPage, status = 202) {
    const res = await f.handle(request(p.login, "", input, p.token));
    assert.equal(res.status, status, await res.text());
  }
  async function own() {
    const p = await page();
    await post(command(p.items[0], "claim"), p);
    f.local.tick();
    const next = await page();
    assert.equal(next.items[0].state, "claimed");
    f.record();
    return next;
  }
  return { ...f, page, request, post, own };
}

test("#306 AC1–3 Admin only requests, the owner recovers one release and no private bytes travel", async t => {
  const { cfg, page, request, handle, post, connect, planPickup, reviews } = await fixture(t);
  assert.equal((await createHandler(() => cfg)(request("owner"))).status, 403);
  for (const login of ["auditor", "operator", "unknown"]) assert.equal((await handle(request(login))).status, 403);
  assert.deepEqual((await page("partial")).items, []);
  const p = await page(), offer = p.items[0], input = command(offer, "claim");
  assert.equal(offer.state, "available");
  assert.equal(offer.route!.runtime, "claude-code");
  assert.deepEqual(offer.route!.destinations, ["anthropic-api", "anthropic-telemetry"]);
  assert.equal((await handle(request("owner", "", input))).status, 403);
  assert.equal((await handle(request("owner", "", input, p.token, "https://other.example"))).status, 403);
  await post(input, await page("partial"), 403);
  await post({ ...input, actor: "owner", token: "MARKER_SECRET" }, p, 400);
  await post({ ...input, confirmation: fingerprint("other") }, p, 409);
  await post(input, p);
  await post(input, p);
  assert.equal(queue(cfg).local.length, 0);
  assert.equal((await page("owner", input.requestId)).result?.status, "pending");
  connect().tick(); // lose acknowledgement, then reopen a different host
  await post(input, p);
  connect().tick();
  const claim = await page("owner", input.requestId), item = claim.items[0];
  assert.equal(claim.result?.status, "confirmed");
  assert.equal(item.state, "claimed");
  assert.equal(queue(cfg).local.length, 1);
  const res = await handle(request("owner", download(item)));
  assert.equal(res.status, 200);
  const { content, digest } = await res.json();
  assert.equal(createHash("sha256").update(content).digest("hex"), digest);
  assert.equal(digest, queue(cfg).local[0].digest);
  assert.deepEqual(JSON.parse(content), offer.brief);
  assert.equal((await handle(request("contributor", download(item)))).status, 409);
  const resume = command(item, "resume");
  await post({ ...resume, requestId: input.requestId }, claim, 409);
  await post(resume, claim);
  connect().tick();
  const resumed = (await page()).items[0];
  assert.equal(resumed.claim, item.claim);
  assert.equal(resumed.attempts, 2);
  assert.equal(resumed.digest, digest);
  const privateData = /PRIVATE_TARGET|PRIVATE_DELIVERY|MARKER_SECRET|ISSUE-43|worker-1|access-1|login-state|transcript/;
  assert.doesNotMatch(JSON.stringify([content, p, claim, resumed]), privateData);
  for (const sub of ["workbench-sessions", "local-handover-requests"]) {
    const dir = join(cfg.dataDir, sub);
    for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) if (file.isFile()) {
      const log = readFileSync(join(file.parentPath, file.name), "utf8");
      assert.doesNotMatch(log, /MARKER_SECRET|Report disconnected road components|PRIVATE_DELIVERY|PRIVATE_TARGET/);
    }
  }
  reviews.get("owner")!.brief.objective = "MARKER_SECRET";
  assert.equal((await handle(request("owner", download(item)))).status, 409);
  assert.equal((await page()).items[0].brief, undefined);
  planPickup.issue.number++;
  assert.deepEqual((await page()).items, []);
});

test("#306 AC2 two contributors race the poller, stale requests cannot re-claim after abandonment", async t => {
  const { cfg, issue, page, post, pickup, local, starts } = await fixture(t);
  const offers = await Promise.all([page(), page("contributor")]);
  const requests = offers.map(p => command(p.items[0], "claim"));
  assert.notEqual(requests[0].confirmation, requests[1].confirmation);
  for (const [i, p] of offers.entries()) await post(requests[i], p);
  const stale = queue(cfg);
  local.tick();
  const q = queue(cfg);
  assert.equal(q.local.length, 1);
  assert.equal(stale.save(), false);
  const winner = offers.findIndex(p => p.login === q.local[0].actor), loser = 1 - winner;
  const mine = await page(offers[winner].login, requests[winner].requestId);
  const other = await page(offers[loser].login, requests[loser].requestId);
  assert.equal(mine.result?.status, "confirmed");
  assert.equal(other.result?.reason, "busy");
  assert.equal(other.items[0].brief, undefined);
  assert.equal(other.items[0].claim, undefined);
  assert.equal((await page(other.login, requests[winner].requestId)).result, undefined);
  await post(command(mine.items[0], "abandon"), other, 409);
  assert.equal(signalPickup(pickup, "poll"), "paused");
  assert.equal(claimPickup(pickup, 1), undefined);
  assert.equal(legacyIssueGate(cfg, issue.repo, issue.number).allowed, false);
  await post(command(mine.items[0], "abandon"), mine);
  local.tick();
  assert.equal((await page(mine.login)).items[0].history[0].state, "abandoned");
  await post(requests[loser], offers[loser]);
  local.tick();
  assert.equal(queue(cfg).local.length, 1);
  const next = await page(other.login);
  await post(command(next.items[0], "claim"), next);
  assert.equal(signalPickup(pickup, "restart"), "requested");
  local.tick();
  assert.equal(queue(cfg).local.length, 1);
  assert.equal((await page(other.login)).items[0].reason, "busy");
  assert.equal(starts.length, 0);
});

test("#306 AC4 a return compares both heads, records one exact candidate and cannot publish or attest checks", async t => {
  const { cfg, own, post, page, candidate, observed, local, connect, starts, received, handle, request } = await fixture(t);
  const mine = await own(), item = mine.items[0], base = observed.base;
  const input = command(item, "return", candidate);
  await post({ ...input, candidate: { ...candidate, checks: "passed" } }, mine, 400);
  await post({ ...input, publish: true }, mine, 400);
  for (const field of ["base", "commit"] as const) {
    const prior = observed[field], current = "7".repeat(40);
    const changed = command(item, "return", candidate);
    await post(changed, mine);
    observed[field] = current;
    local.tick();
    const outcome = (await page("owner", changed.requestId)).result;
    assert.equal(outcome?.reason, field === "base" ? "base" : "candidate");
    assert.equal(outcome.expected, prior);
    assert.equal(outcome.current, current);
    assert.equal(queue(cfg).local[0].returned, undefined);
    observed[field] = prior;
  }
  assert.equal(observed.base, base);
  await post(input, mine);
  connect().tick();
  const after = await page("owner", input.requestId);
  assert.equal(after.result?.status, "confirmed");
  assert.equal(after.items[0].returned?.commit, candidate.commit);
  const version = queue(cfg).version;
  await post(input, mine);
  local.tick();
  assert.equal(queue(cfg).version, version);
  assert.equal(queue(cfg).local[0].changes.length, 2);
  assert.equal(queue(cfg).jobs.length, 0);
  assert.equal(starts.length, 0);
  assert.equal(received.length, 1); // Only the original #242 handover.
  assert.equal((await handle(request("owner", download(item)))).status, 409);
});

test("#306 AC5 account change revokes release, retains ownership and requires a fresh review", async t => {
  const { cfg, own, request, handle, page, post, reviews, pickup, local } = await fixture(t);
  const mine = await own(), item = mine.items[0];
  await post(command(item, "resume"), mine);
  reviews.get("owner")!.accountRevision = fingerprint("other subscription");
  assert.equal((await handle(request("owner", download(item)))).status, 409);
  local.tick();
  const revoked = await page();
  assert.equal(revoked.items[0].state, "revoked");
  assert.equal(revoked.items[0].attempts, 1);
  assert.equal(signalPickup(pickup, "retry"), "paused");
  assert.equal((await page("contributor")).items[0].reason, "busy");
  await post(command(revoked.items[0], "abandon"), revoked);
  local.tick();
  assert.equal(queue(cfg).claimed(item.id), false);
  assert.equal((await page()).items[0].state, "held");
  const next = await page("contributor");
  await post(command(next.items[0], "claim"), next);
  local.tick();
  const q = queue(cfg);
  assert.equal(q.local[1].previous, item.claim);
  assert.notEqual(q.local[1].claim, item.claim);
  assert.equal(q.local[1].actor, "contributor");
});

test("#306 AC5 explicit stop and membership loss require an independently confirmed stop to drain", async t => {
  const { cfg, own, operator, draft, issue, publish, local, pickup, page } = await fixture(t);
  const item = (await own()).items[0];
  const { repo, number } = issue;
  assert.equal(previewSupervision(operator, repo, "draining")?.work.local, 1);
  assert.equal(acknowledgeLocalStop(cfg, "operator", item.claim!, fingerprint("not stopped")), false);
  assert.ok(stopPickups(cfg, new Map([[containerName(repo, number), true]])));
  assert.equal((await page()).items[0].state, "revoked");
  draft.memberships = draft.memberships.filter(m => m.login !== "owner" || m.project !== draft.projects[0].id);
  publish();
  local.tick();
  assert.equal(queue(cfg).local[0].revoked?.reason, "stop");
  assert.equal((await page()).items.length, 0);
  assert.equal(claimPickup(pickup, 1), undefined);
  assert.equal(confirmSupervision(operator, previewSupervision(operator, repo, "draining")?.confirmation), "confirmed");
  assert.equal(previewSupervision(operator, repo, "disabled")?.blocked, "drain");
  const note = fingerprint("independent stop acknowledgement");
  assert.equal(acknowledgeLocalStop(cfg, "owner", item.claim!, note), false);
  assert.equal(acknowledgeLocalStop(cfg, "operator", item.claim!, note), true);
  assert.equal(queue(cfg).local[0].abandoned?.evidence, note);
  assert.equal(confirmSupervision(operator, previewSupervision(operator, repo, "disabled")?.confirmation), "confirmed");
});

test("#306 AC2 a change of authority during an independent return cannot confirm the candidate", async t => {
  const { cfg, own, page, post, candidate, local, registrationLocal, observed, reviews } = await fixture(t);
  const mine = await own(), input = command(mine.items[0], "return", candidate);
  await post(input, mine);
  registrationLocal.candidate.observe = () => {
    reviews.get("owner")!.serviceApproved = false;
    return observed;
  };
  local.tick();
  const outcome = await page("owner", input.requestId);
  assert.equal(outcome.result?.status, "denied");
  assert.equal(outcome.items[0].brief, undefined);
  assert.equal(queue(cfg).local[0].returned, undefined);
  local.tick();
  assert.equal(queue(cfg).local[0].revoked?.reason, "withdrawn");
});

test("#306 AC5 a pause cannot extend expiry, and capacity reserves stop and closure", async t => {
  const { cfg, own, page, post, local } = await fixture(t);
  const item = (await own()).items[0], q = queue(cfg);
  assert.ok(q.localCapacity("resume"));
  // Model a full local allowance in a private snapshot, never write it.
  q.local[0].changes.push(...Array(61).fill(q.local[0].changes[0]));
  assert.equal(q.localCapacity("resume"), false);
  cfg.paused = { [item.repo]: { by: "operator" } };
  assert.equal((await page()).items[0].reason, "paused");
  local.tick();
  assert.equal(queue(cfg).local[0].revoked, undefined);
  t.mock.method(Date, "now", () => item.expires! + 1);
  local.tick();
  const expired = await page();
  assert.equal(expired.items[0].reason, "expired");
  assert.ok(queue(cfg).claimed(item.id));
  await post(command(expired.items[0], "abandon"), expired);
  local.tick();
  assert.equal(queue(cfg).claimed(item.id), false);
});
