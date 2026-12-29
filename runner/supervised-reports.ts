// The owned runner proposes one v1 event at a time. Only a registered
// recording can observe a write. Never attempt an uncertain operation twice.
import { workspacePrincipal } from "../admin/workspace-access.ts";
import { acceptanceFeedback, acceptanceStore, currentDecision } from "./acceptance-store.ts";
import { checkoutAuthority, type CheckoutHost } from "./checkout-scope.ts";
import type { Config } from "./config.ts";
import { readRunnerState } from "./control.ts";
import type { Observation } from "./engineering-contract.ts";
import { importEngineeringEvidence } from "./engineering-evidence.ts";
import { GITHUB_LOGIN, trustedByRunner } from "./issues.ts";
import type { Lease } from "./pickup-scope.ts";
import type { PublicationReceiver } from "./publication-receiver.ts";
import { publicationStore } from "./publication-store.ts";
import { reportAuthority, type ReportPolicy } from "./report-authority.ts";
import { reportEffects, type ReportEffect, type ReportRequest } from "./report-effects.ts";
import { readReport, sendReport, type ReportReceiver } from "./report-receiver.ts";
import { fingerprint } from "./security-action-storage.ts";
import { runningPickup, supervisedDispatch } from "./supervised-pickup.ts";
import { observationLease } from "./supervised-reconciliation.ts";
import { implementationHead } from "./supervised-publication.ts";
import { reportStatus, reportStore, type ReportRecord, type ReportRow } from "./supervised-report-store.ts";
import type { ReviewArchive } from "./review-archive.ts";
import { supervisedImpacts } from "./supervised-impacts.ts";

export type ReportHost = {
  impacts?: ReviewArchive;
  checkout: CheckoutHost; receiver: ReportReceiver; policy: ReportPolicy;
  implementation?: PublicationReceiver;
  // Read the independently reviewed projection and expected transition.
  // Never construct this plan or review an answer from the job's proposal.
  resolve(): ReportRequest | undefined;
  reviewedAnswer?(question: string): string | undefined;
};

type Remote = NonNullable<ReturnType<typeof readReport>>;
const rejected = { status: "rejected", next: "worker", effects: [] } as const;
const held = { status: "held", next: "operator", effects: [] } as const;
const validRef = (s: string) => typeof s === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
const row = (e: ReportEffect): ReportRow => ({ key: e.key, kind: e.kind, payload: fingerprint(e) });

// Permission to report and observation of an actual write are separate
// facts. Re-import the same original if the evidence receipt was interrupted.
function archive(cfg: Config, actor: string, request: ReportRequest, effect: ReportEffect, r: ReportRow) {
  const { origin, execution, pr } = request.plan, { intent, observed } = r;
  if (!intent || !observed) return false;
  const change = { origin, pr };
  const check = { control: "report-" + effect.kind, kind: "effect" as const, producer: effect.identity,
    source: effect.target, execution, attempt: execution.attempt, run: effect.key,
    revision: pr?.head ?? origin.specification.commit };
  const observation: Observation = { format: "factory-engineering-observation/v1", change, check,
    startedAt: intent.at, observedAt: observed.at, expiresAt: observed.at + 3600000,
    result: "success", raw: "observed", original: fingerprint(r) };
  return importEngineeringEvidence({
    load: () => cfg, actor, visible: () => false, decide: () => undefined, original: () => observation,
    current: () => ({ change, execution, checks: [check], actor: origin.actor,
      policy: origin.policy, builder: "engineering-worker", effect: r.payload }),
  }) === "recorded";
}

function result(record: ReportRecord) {
  const { state, next } = reportStatus(record);
  return { status: state, next, effects: record.effects.map(r => ({
    kind: r.kind, key: r.key, payload: r.payload,
    status: r.observed ? "observed" : r.intent ? "uncertain" : "held",
    ...(r.observed && { reference: r.observed.reference }),
  })) };
}

// Require a unique receipt from the original receiver, including every
// confirmed prefix. A matching label alone never proves a transition.
function observe(remote: Remote, record: ReportRecord, target: string, initial: string) {
  if (!remote.open || !remote.complete || fingerprint(remote.target) !== target) return;
  let label = initial, board = initial;
  const references = new Map<string, string>();
  for (const r of [...record.preceding ?? [], ...record.effects]) {
    const matches = remote.writes.filter(w => w.effect.key === r.key);
    if (!matches.length && !r.observed) continue;
    const w = matches[0];
    if (matches.length !== 1 || !r.intent || !validRef(w.reference) ||
        remote.writes.filter(other => other.reference === w.reference).length !== 1 ||
        fingerprint(w.effect) !== r.payload || r.intent.payload !== r.payload ||
        r.observed && r.observed.reference !== w.reference) return;
    references.set(r.key, w.reference);
    if (r.kind === "label") label = w.effect.status;
    if (r.kind === "board") board = w.effect.status;
  }
  if (remote.label !== label || remote.target.board && remote.board !== board) return;
  return references;
}

// A reply is an authorised human decision on this exact published question.
// Resolve it at the source. A report, pasted login or option never counts.
function answer(host: ReportHost, cfg: Config, request: ReportRequest, question: string) {
  const remote = readReport(host.receiver);
  if (!remote?.open || !remote.complete || fingerprint(remote.target) !== fingerprint(request.target)) return;
  const replies = remote.answers.filter(r => r.question === question);
  if (replies.length !== 1) return;
  const reply = replies[0], { origin } = request.plan, { issue, projects } = origin;
  if (!validRef(reply.reference) || !GITHUB_LOGIN.test(reply.login) || typeof reply.body !== "string" ||
      !reply.body.trim() || !reply.body.isWellFormed() || Buffer.byteLength(reply.body) > 8192 ||
      remote.answers.filter(r => r.reference === reply.reference).length !== 1) return;
  const actor = workspacePrincipal(cfg, reply.login);
  if (!actor || !projects.every(p => actor.memberships.some(m => m.id === p)) ||
      !actor.repositories.some(r => r.repo === issue.repo && r.answer && r.projects.includes(origin.project)) ||
      !trustedByRunner(cfg, actor.login, issue.repo, readRunnerState(cfg).login) ||
      !host.checkout.pickup.visible(actor.login)) return;
  const pin = fingerprint([request, reply]);
  return host.reviewedAnswer?.(question) === pin ? pin : undefined;
}

function follows(last: ReportRecord | undefined, sequence: number, stage: string, recipient: string) {
  if (!last) return sequence === 1;
  if (sequence !== last.sequence + 1 || recipient !== last.recipient) return false;
  if (last.state === "answered") return true;
  if (last.state !== "published" || !last.progress) return false;
  const steps = ["checking", "architecture", "implementing", "verifying"];
  return !steps.includes(stage) || steps.indexOf(stage) > steps.indexOf(last.stage);
}

function publish(host: ReportHost, lease: Lease, input: unknown, resume: boolean, reconcileOnly = false) {
  // An optional private comparison has its own immutable source key.
  // Never bind its contents to the public effect or continuation.
  const proposal = input && typeof input === "object" && Object.hasOwn(input,"review") ?
    (input as { review:unknown }).review : undefined;
  if (input && typeof input === "object") delete (input as { review?:unknown }).review;
  const start = runningPickup(host.checkout.pickup, lease);
  if (!start) return held;
  const request = structuredClone(host.resolve());
  if (!request || fingerprint(request.plan.origin) !== fingerprint(start.origin) ||
      fingerprint(request.plan.execution) !== fingerprint(lease.execution)) return rejected;
  const prepared = reportEffects(request, input);
  if (!prepared) return rejected;
  const { event, effects } = prepared, { sequence, stage, progress } = event;
  const { target, plan } = request, { receiver, checkout } = host;
  const binding = fingerprint([request, input]);
  const recipient = fingerprint([target.issue, target.revision, target.identities, target.audience, target.board]);
  const pull = target.pr && fingerprint(target.pr);
  // A supervised publication pins the report recipient and supplies the
  // actual head. Recheck it at each use, including label/board transitions.
  const implementation = () => lease.execution.phase === "build" ?
    publicationStore(start.cfg, lease.execution).read()?.value : undefined;
  const matchesImplementation = () => {
    if (lease.execution.phase === "accept") {
      const build = start.prior.at(-1);
      if (build?.execution.phase !== "build") return false;
      const source = publicationStore(start.cfg, build.execution).read()?.value;
      if (!source) return true;
      if (!host.implementation || host.implementation !== checkout.pickup.implementation ||
          source.reference !== build.reference || recipient !== source.recipient ||
          source.assessor !== target.identities.accept || !pull) return false;
      const record = acceptanceStore(start.cfg, lease.execution).read()?.value;
      if (!record) {
        const head = implementationHead({ checkout, receiver: host.implementation }, lease);
        return !!head && fingerprint(head.pr) === pull && (progress || stage === "question");
      }
      const expected = acceptanceFeedback(record, plan.language);
      if (!expected || record.stage !== stage || plan.summary !== expected.summary || plan.body !== expected.body ||
          request.attachment || plan.options || plan.needs?.length) return false;
      const decision = currentDecision(start.cfg, checkout.pickup.handover.actor, start.origin,
        record, source, host.implementation);
      return !!decision && fingerprint(decision.pr) === pull;
    }
    const publication = implementation();
    if (!publication) return true;
    if (!host.implementation || !pull || !["built", "updated"].includes(stage) ||
        publication.recipient !== recipient) return false;
    const observed = implementationHead({ checkout, receiver: host.implementation }, lease);
    return !!observed && fingerprint(observed.pr) === pull;
  };
  if (!matchesImplementation()) return held;
  const journal = reportStore(start.cfg, lease.execution), prior = journal.read();
  let version = prior?.version ?? 0, record: ReportRecord;
  const previous = prior?.value;
  if (reconcileOnly) {
    if (!previous || previous.sequence !== sequence) return held;
    resume = !!previous.answer;
  }
  const save = (value: ReportRecord) => {
    if (!journal.append(version, value, Date.now())) throw Error("Report checkpoint unavailable");
    version++;
    record = value;
  };
  if (previous?.sequence === sequence) {
    if (previous.binding !== binding || previous.answer && !resume) return rejected;
    record = previous;
  } else {
    // A build can acquire its first PR. Once present, a changed base, head
    // or PR needs another reviewed attempt, even at a higher sequence.
    if (!supervisedDispatch(checkout.pickup)) return held;
    if (resume || previous?.pull && previous.pull !== pull && previous.pull !== implementation()?.priorPull ||
        !follows(previous, sequence, stage, recipient)) return rejected;
    record = { binding, sequence, stage, progress, recipient, pull, state: "held", effects: effects.map(row),
      ...(previous && { preceding: previous.effects }) };
    // Retain the last confirmed operation across a restart between
    // sequences. A missing or edited receipt holds the next publication.
    if (previous && !current()) return held;
    save(record);
  }

  const question = record.effects.find(r => r.kind === "question")?.observed?.reference;
  if (resume) {
    if (!record.answer && !supervisedDispatch(checkout.pickup)) return held;
    if (!question || !record.answer && record.state !== "published") return rejected;
    const pin = answer(host, start.cfg, request, question);
    if (!pin || record.answer && pin !== record.answer) return held;
    const continuation = reportEffects(request, input, pin);
    if (!continuation) return held;
    effects.push(...continuation.effects);
    if (!record.answer) save({ ...record, state: "held", answer: pin, effects: effects.map((e, i) => record.effects[i] ?? row(e)) });
  }

  function current() {
    const live = checkoutAuthority(checkout, lease);
    if (!live || live.cfg.dataDir !== start!.cfg.dataDir || live.worker !== start!.worker ||
        fingerprint(live.origin) !== fingerprint(plan.origin) || host.receiver !== receiver ||
        fingerprint([host.resolve(), input]) !== binding || !matchesImplementation() ||
        record.answer && answer(host, live.cfg, request!, question!) !== record.answer) return;
    const remote = readReport(receiver);
    return remote && observe(remote, record, effects[0].target, effects[0].from);
  }
  function stop() {
    if (record.state === "published" || record.state === "answered") return held;
    return result(record);
  }
  for (const [i, effect] of effects.entries()) {
    const r = record.effects[i];
    if (r.payload !== fingerprint(effect)) return held;
    const archived = () => archive(start.cfg, checkout.pickup.handover.actor, request, effect, record.effects[i]);
    const approved = () => {
      const proof = reportAuthority(checkout, lease, host.policy, effect);
      return !!proof && !!r.intent && fingerprint({ ...proof, at: r.intent.at }) === fingerprint(r.intent);
    };
    const uncertain = () => {
      const row = record.effects[i];
      if (row.intent && !row.unknown) {
        row.unknown = true;
        save(record);
      }
      return stop();
    };
    if (r.observed) {
      if (!approved()) return stop();
      if (record.state === "held" && !archived()) return stop();
      continue;
    }
    let seen = current();
    if (!seen) return uncertain();
    if (!r.intent) {
      if (reconcileOnly || !supervisedDispatch(checkout.pickup)) return stop();
      const proof = reportAuthority(checkout, lease, host.policy, effect);
      if (!proof || !current() || !supervisedDispatch(checkout.pickup)) return stop();
      const intent = { ...proof, at: Date.now() };
      record.effects[i] = { ...r, intent };
      save({ ...record, state: "uncertain" });
      try {
        sendReport(receiver, effect, () => {
          const live = reportAuthority(checkout, lease, host.policy, effect);
          return !!live && fingerprint(live) === fingerprint(proof) && !!current() && supervisedDispatch(checkout.pickup);
        });
      } catch { return uncertain(); }
      seen = current();
    }
    // Once intent exists the only recovery operation is observation.
    const reference = seen?.get(effect.key);
    if (!reference) return uncertain();
    record.effects[i] = { ...record.effects[i], observed: { reference, at: Date.now() } };
    delete record.effects[i].unknown;
    save({ ...record, state: "held" });
    if (!archived() || r.intent && !approved()) return stop();
  }
  if (!current()) return stop();
  if (record.state === "held") save({ ...record, state: resume ? "answered" : "published" });
  if (!resume && !progress && host.impacts && proposal !== undefined) {
    try { return { ...result(record),impacts:supervisedImpacts(host,lease,input,proposal) }; }
    catch { return { ...result(record),impacts:"unavailable" as const }; }
  }
  return result(record);
}

export function publishReport(host: ReportHost, lease: Lease, event: unknown) {
  try { return publish(host, structuredClone(lease), structuredClone(event), false); }
  catch { return held; }
}

// Settle already dispatched effects, including a pending continuation.
// Neither an answer nor a later sequence can enter via this recovery path.
export function reconcileReport(host: ReportHost, lease: Lease, event: unknown) {
  try { return publish(host, observationLease(lease), structuredClone(event), false, true); }
  catch { return held; }
}

// The host resumes the same objective, without scheduling a job, satisfying
// an acceptance gate or sending the answer back out as a comment.
export function continueReport(host: ReportHost, lease: Lease, event: unknown) {
  try {
    if (!checkoutAuthority(host.checkout, lease)) return held;
    return publish(host, structuredClone(lease), structuredClone(event), true);
  } catch { return held; }
}
