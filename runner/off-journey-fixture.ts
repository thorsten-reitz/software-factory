// Two disposable workspaces share a consultant and a reviewed example.
// The hand-off is an explicit human checkpoint, never an assistant write.
import assert from "node:assert/strict";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createHandler } from "../admin/main.ts";
import { workbenchServer } from "../scripts/workspace-run-demo.ts";
import { inspectHistory } from "./action-history.ts";
import type { Config } from "./config.ts";
import { evidenceItem } from "./engineering-evidence.ts";
import { canary } from "./off-journey-engineering-fixture.ts";
import type { PrEvidence } from "./pr-evidence.ts";
import type { PrSource } from "./pr-source.ts";
import { conversationClient } from "./workbench-conversation-client.ts";
import { conversationFixture, roadDraft } from "./workbench-conversation-fixture.ts";
import { coverage, endpoint } from "./workbench-sources-fixture.ts";
import { options } from "./workspace-browser-fixture.ts";

const accepted = "Match endpoints within one metre. Measure connected components.";

// The human review here has one approved outcome. An instruction to
// require connectivity instead would need a different example and spec.
function reviewedCriterion(decision: string, saved: string) {
  assert.equal(decision, "Measure components");
  assert.equal(saved, accepted);
  return "- [ ] AC-1: Given disconnected road segments, return the number of connected components.";
}

async function throughApi(x: ReturnType<typeof conversationFixture>) {
  const { page, save, submit, collect, decide, message } = conversationClient(x);
  await save(roadDraft);
  await submit(await page());
  await x.worker.tick();
  const answer = await collect(await page());
  const next = await decide(answer, { action: "answer", answer: "Measure components", turn: answer.turns[0].id });
  await submit(next, message(next, "Draft two criteria", "edit"));
  await x.worker.tick();
  const proposal = await collect(await page());
  const turn = proposal.turns[1].id;
  const first = await decide(proposal, { action: "accept", turn, hunk: 0 });
  const last = await decide(first, { action: "accept", turn, hunk: 1 });
  await submit(last, message(last, "Explain " + canary, "ask", accepted));
  await x.worker.tick();
}

export async function startOffJourney(t: TestContext, language: "en" | "de" = "en") {
  // Use the demo clock so the browser and the host agree on grant expiry.
  const x = conversationFixture();
  t.after(x.f.cleanup);
  let handle = x.handler();
  await x.worker.tick();
  async function throughBrowser() {
    if (options.skip) {
      assert.notEqual(process.env.FACTORY_DOCKER_TEST, "1", "CI requires Chrome");
      t.diagnostic("API only. The browser rehearsal remains pending.");
      return throughApi(x);
    }
    const { offBrowser } = await import("./off-journey-browser.ts");
    const server = workbenchServer("owner", { domain: x.f.cfg.admin!.domain, mode: "normal",
      endpoint: "/workspace/conversation", handle: req => handle(req) });
    server.listen(0, "127.0.0.1");
    t.after(() => { server.close(); server.closeAllConnections(); });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    // Only the worker consumes requests. Yield between synthetic replies.
    const reply = x.respond.next;
    x.respond.next = async (...args) => { await delay(0); return reply(...args); };
    let running = true;
    const scheduler = (async () => {
      while (running) {
        await delay(200);
        if (running) await x.worker.tick();
      }
    })();
    try {
      const browser = await offBrowser(t, "http://127.0.0.1:" + address.port + "/workspace", language, canary);
      assert.ok(browser);
      return browser;
    } finally {
      running = false;
      await scheduler;
    }
  }

  const browser = await throughBrowser();
  const { page, call } = conversationClient(x);
  const { live, turns } = await page();
  assert.equal(live.pending.status, "refused");
  assert.equal(live.pending.reason, "excluded");
  const [answer, edit] = turns;
  assert.equal(answer.live.mode, "test");
  assert.equal(answer.live.citations[0].text, endpoint);
  assert.equal(answer.live.citations[1].text, coverage);
  const pin = x.example.live.get("coverage")!;
  assert.ok(pin.kind === "file" && answer.live.citations[1].label.startsWith(pin.path + " @ " + pin.revision));
  assert.ok(x.reads.some(r => r.id === pin.id && r.revision === pin.revision));
  assert.equal(answer.live.decision.author, "owner");
  assert.deepEqual(edit.hunks.map((h: { state: string }) => h.state), ["accepted", "accepted"]);
  const criterion = reviewedCriterion(answer.live.decision.answer, (await call("document")).document.text);
  assert.equal(x.sends.length, 4);
  assert.ok(x.sends.at(-1)!.includes(answer.live.decision.answer));
  assert.ok(x.sends.every(bytes => !bytes.includes(canary)));
  assert.deepEqual(x.f.received, []);
  const receipts = x.history().filter(r => r.kind === "observed" && r.operation !== "control");
  assert.deepEqual(receipts.map(r => ({ operation: r.operation, payload: r.payload, claim: r.request })), x.observations);
  assert.ok(receipts.every(r => r.result && r.policy && r.run));
  assert.ok(!JSON.stringify(x.history()).includes(canary));

  async function inspect(cfg: Config, source: PrSource, number: number,
      pr: { repo: string; number: number; sourceId: string; head: string }) {
    const { change } = source.read()!.context;
    const { issue, project } = change.origin;
    assert.equal(project, x.f.item.project);
    assert.equal(issue.number, number);
    assert.ok(!cfg.admin!.users.includes("owner"));
    const log = () => inspectHistory(cfg, evidenceItem(change)).rows;
    const before = log();
    const serve = createHandler(() => cfg, undefined, undefined, {
      read: async (_, repo) => repo === pr.repo ? [
        { type: "issue", number, sourceId: issue.sourceId, stage: "accepting", title: "Road network", assignment: [], since: null },
        { type: "pr", number: pr.number, sourceId: pr.sourceId, sourceRevision: pr.head,
          factoryIssue: number, title: "Road network implementation", assignment: [], since: null },
      ] : [],
      historical: async () => null,
      prEvidence: (repo, n) => repo === pr.repo && n === pr.number ? source : undefined,
    });
    handle = async req => req.method === "GET" ? serve(req) : new Response(null, { status: 403 });
    async function work(login: string, ref = "", status = 200) {
      const url = "https://" + cfg.admin!.domain + "/workspace/work" + (ref ? "?ref=" + ref : "");
      const response = await handle(new Request(url, { headers: { "x-forwarded-user": login } }));
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response.json();
    }
    const { items } = await work("owner");
    assert.equal(items.length, 1);
    assert.equal(items[0].type, "pr");
    const [{ ref }] = items[0].contexts;
    assert.deepEqual(await work("partial", ref, 404), { error: "not-found" });
    await work("operator", ref, 403);
    const row = (await work("owner", ref)).selection.item;
    const evidence: PrEvidence = row.evidence;
    assert.equal(evidence.route, "recording");
    assert.equal(evidence.tested, false);
    assert.deepEqual(evidence.gates, { merge: false, release: false });
    assert.equal(evidence.head, pr.head);
    assert.equal(evidence.prUrl, row.url);
    assert.equal(evidence.issueUrl, "https://github.com/" + pr.repo + "/issues/" + number);
    assert.ok(evidence.specificationUrl.includes("/blob/" + change.origin.specification.commit + "/"));
    for (const kind of ["test", "secret-scan", "acceptance", "effect", "check"])
      assert.ok(evidence.checks.some(c => c.kind === kind && c.result === "success" &&
        (kind !== "check" || c.revision === pr.head)), "Missing original " + kind);
    assert.ok(!JSON.stringify([row, before]).includes(canary));
    if (browser) await browser.inspect(pr.head);
    assert.deepEqual(log(), before);
  }

  return { criterion, inspect };
}
