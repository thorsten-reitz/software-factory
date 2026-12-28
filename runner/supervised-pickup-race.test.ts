import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import type { Writable } from "node:stream";
import { test } from "node:test";
import { promisify } from "node:util";
import { a, b } from "./security-adoption-fixture.ts";
import { sourceRef } from "./security-provenance.ts";
import { pickupFixture } from "./supervised-pickup-fixture.ts";
import { claimPickup, pickupView, signalPickup } from "./supervised-pickup.ts";

test("#244 a poll and a duplicate webhook race in separate processes after intake stopped before claim", async t => {
  const f = await pickupFixture(t);
  signalPickup(f.pickup, "webhook");
  assert.equal(pickupView(f.pickup, "owner")?.state, "requested");
  const { cfg, host, plan, producer, events, worker, planPickup } = f;
  const { project, generation, repo } = plan.ref;
  const { lookup } = host.sources.provenance({ login: host.actor, project, generation, repo, projects: [a, b] });
  const sources = [plan.ref.source, plan.outgoing, sourceRef(f.example)].map(ref => lookup(ref));
  const data = JSON.stringify({ cfg, actor: host.actor, plan, producer, events, sources, worker, planPickup,
    registration: host.registry!(repo) });

  // Each process opens its own host and receiver, sharing only the on-disk
  // reservation and queue. Count worker callbacks, not successful signals.
  const script = `
    import { signalPickup, claimPickup, startPickup } from "${new URL("./supervised-pickup.ts", import.meta.url).href}";
    console.log("ready");
    let input = "";
    for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
    const { cfg, actor, plan, producer, events, sources, worker, planPickup, registration } = JSON.parse(input);
    const handover = {
      load: () => cfg, actor, resolve: () => plan, registry: () => registration,
      producer: { ...producer, observe: () => events, create() { throw Error("Unexpected publication"); } },
      sources: { list: () => [plan.ref], provenance: () => ({
        lookup: ref => sources.find(r => r.id === ref.id), current: r => ({ ...r, access: true }),
      }) },
    };
    let starts = 0;
    const pickup = { handover, inspect: () => planPickup, visible: () => true,
      worker: { ...worker, started() { starts++; } } };
    signalPickup(pickup, process.argv[1]);
    const lease = claimPickup(pickup, 1);
    const started = !!lease && startPickup(pickup, lease);
    console.log(JSON.stringify({ claimed: !!lease, started, starts }));
  `;
  // Release both readers together after their imports, without a timed sleep.
  const waiting: Writable[] = [];
  const workers = await Promise.all(["poll", "webhook"].map(async trigger => {
    const task = promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, trigger], { timeout: 30_000 });
    task.child.stdout!.once("data", () => {
      waiting.push(task.child.stdin!);
      if (waiting.length === 2) for (const stream of waiting) stream.end(data);
    });
    return JSON.parse((await task).stdout.trim().split("\n").at(-1)!);
  }));
  assert.deepEqual(workers.sort((x, y) => x.starts - y.starts), [
    { claimed: false, started: false, starts: 0 },
    { claimed: true, started: true, starts: 1 },
  ]);
  assert.equal(pickupView(f.pickup, "owner")?.state, "running");
  assert.ok(!claimPickup(f.pickup, 1));
});
