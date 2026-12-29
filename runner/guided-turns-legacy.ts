// Only the registered publisher can submit its fixed issue. The observer has
// a separate read-only identity and sees paths relative to one repository.
import { setTimeout as delay } from "node:timers/promises";
import type { Config } from "./config.ts";
import { rehearsalBinding, type RehearsalSource } from "./rehearsal-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { inspectScopedLegacy } from "./workbench-release-legacy.ts";
import { concurrentLegacy, requireRelease as check, type verifiedCalls } from "./workbench-release.ts";

export type LegacyHost = {
  snapshot:Config; repo:string; repoId:number; runnerId:number;
  publisher:{ identity:string; actorId:number; content:string; submit:(key:string) => Promise<number> };
  observer:{ identity:string; read:(path:string) => Promise<{complete:boolean; body:unknown}> };
};
const positive = (n:number) => Number.isSafeInteger(n) && n > 0;
type Label = { event:string; id:number; label?:{name:string}; actor:{id:number}; created_at:string };

export function legacyExercise(source:RehearsalSource, host:LegacyHost, current:()=>boolean) {
  const { repo,repoId,runnerId,publisher,observer } = host;
  const g = source.guidance!;
  check(repo === (g.legacyRepo ?? source.repo) && positive(repoId) && positive(runnerId) && positive(publisher.actorId) &&
    publisher.identity === g.publisher && observer.identity === g.observer &&
    /^[a-f0-9]{64}$/.test(publisher.content));
  const key = fingerprint(["guided-legacy/v1",rehearsalBinding(source),source.policy,g,repoId,publisher.content]);
  async function read(path:string):Promise<any> {
    check(current());
    const result = await observer.read(path);
    check(result.complete === true && current());
    return result.body;
  }
  async function event(issue:number) {
    const rows:Label[] = await read("issues/"+issue+"/events?per_page=100");
    const events = rows.filter(e => e.event === "labeled" && e.label?.name === "factory:new");
    if (!events.length) return;
    const [label] = events, at = Date.parse(label.created_at);
    check(events.length === 1 && positive(label.id) && label.actor.id === runnerId &&
      positive(at) && at <= Date.now());
    return { id:label.id,at };
  }
  async function ticket(issue:number) {
    const row = await read("issues/"+issue);
    check(row.number === issue && positive(row.id) && row.state === "open" && !row.pull_request &&
      row.user.id === publisher.actorId && fingerprint([row.title,row.body]) === publisher.content);
    return row;
  }
  let sent = false;
  async function start() {
    check(!sent && current());
    sent = true;
    // The first turn has completed. Do not let GitHub round the label
    // timestamp down into a second containing that turn's final send.
    const before = Date.now();
    await delay(1001 - before % 1000);
    check(current());
    const issue = await publisher.submit(key); // No retry on a lost reply.
    check(positive(issue));
    const {id,created_at} = await ticket(issue);
    const created = Date.parse(created_at);
    check(created > before && created <= Date.now());
    let observed = await event(issue);
    while (!observed) {
      await delay(1500);
      observed = await event(issue);
    }
    check(observed.at >= created);
    await delay(Math.max(0,observed.at + 1001 - Date.now()));
    check(current() && Date.now() >= observed.at + 1000);
    return {issue,id,created,observed};
  }
  async function finish(started:Awaited<ReturnType<typeof start>>, calls:ReturnType<typeof verifiedCalls>) {
    const {issue,id,observed} = started;
    // Poll only the independent reader. Re-entry never starts a job.
    for (;;) {
      const row = await ticket(issue);
      check(row.id === id && Date.parse(row.created_at) === started.created);
      const labels = row.labels.filter((l:{name:string}) => l.name.startsWith("factory:"));
      if (labels.length === 1 && labels[0].name === "factory:review") break;
      check(!labels.some((l:{name:string}) => ["factory:blocked","factory:review"].includes(l.name)));
      await delay(3000);
    }
    const path = "pulls?state=open&head="+encodeURIComponent(repo.split("/")[0]+":factory/"+issue)+"&per_page=100";
    async function discover() {
      const rows = await read(path);
      check(Array.isArray(rows) && rows.length === 1);
      const [pull] = rows, head = pull.head.sha;
      check(pull.state === "open" && pull.draft === false && pull.base.repo.id === repoId &&
        pull.head.repo.id === repoId && pull.head.ref === "factory/"+issue &&
        pull.base.repo.full_name === repo && pull.head.repo.full_name === repo &&
        pull.base.ref === pull.base.repo.default_branch &&
        positive(pull.number) && typeof head === "string" && /^[a-f0-9]{40}$/.test(head) &&
        (!source.legacyHead || source.legacyHead === head));
      return {repo,issue,pr:pull.number,head};
    }
    const target = await discover();
    const proof = await inspectScopedLegacy(host.snapshot,target,read);
    check(proof && proof.startedAt === observed.at && fingerprint(await event(issue)) === fingerprint(observed) &&
      fingerprint(await discover()) === fingerprint(target) && current());
    return concurrentLegacy(proof,calls);
  }
  return {start,finish};
}
