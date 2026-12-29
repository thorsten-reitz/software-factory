import assert from "node:assert/strict";
import { test } from "node:test";
import { permittedChange } from "./candidate-verification.ts";
import { checkoutTestImage } from "./checkout-sandbox-fixture.ts";
import { checkoutAuthority } from "./checkout-scope.ts";
import type { ToolReply } from "./checkout-tools.ts";
import type { EngineeringHost } from "./engineering-contract.ts";
import { engineeringHistory } from "./engineering-evidence.ts";
import { fingerprint } from "./security-action-storage.ts";
import { digest } from "./security-manifest.ts";
import { bindCandidate, boundCandidate, buildCandidate, candidateHistory, verifiedCandidate } from "./supervised-build.ts";
import { brief, buildFixture, review, solution } from "./supervised-build-fixture.ts";
import { runCheckout } from "./supervised-checkout.ts";
import { code, edit, model, spec } from "./supervised-checkout-fixture.ts";
import { completePickup, engineeringReadable, pickupView } from "./supervised-pickup.ts";
import { acceptanceScenarios, builderInput, checkSpecification } from "./supervised-specification.ts";
import { inventory, pilotGit } from "./workbench-release-sources.ts";
import { prediction } from "./review-reports-fixture.ts";

test("#214 the builder receives only the approved prediction bytes and cannot read private examples",async t => {
  const f = await buildFixture(t);
  const checked = await checkSpecification(f.checkout,f.lease,input => ({ ...review(input),impacts:[prediction] }));
  assert.equal(checked.status,"approved");
  assert.ok(checked.impactBriefDigest && checked.impactBriefDigest !== checked.briefDigest);
  const build = f.advance(f.lease,"build",false,undefined,checked.impactBriefDigest);
  const a = checkoutAuthority(f.checkout,build,false)!;
  const input = builderInput(a)!;
  assert.deepEqual(JSON.parse(input.content).impacts,[prediction]);
  assert.doesNotMatch(input.content,/PRIVATE|probe|edges|S-1/);
  assert.equal(builderInput({ ...a,profile:{ ...a.profile,build:{ ...a.profile.build!,brief:digest(brief) } } })?.content,brief);
  const steps = [{ tool:"read",path:spec },model];
  const replies:ToolReply[] = [];
  const run = await runCheckout(f.checkout,build,reply => {
    if (reply) replies.push(reply);
    return steps.shift();
  },input.content);
  assert.equal(run.status,"finished");
  assert.equal(replies[0].content,input.content);
  assert.equal(f.receiver.receipts()[0].digest,checked.impactBriefDigest);
});

test("#246 waiting, clarification and renewed checking retain one handover and distinct sessions", async t => {
  const f = await buildFixture(t);
  const wait = await checkSpecification(f.checkout, f.lease, input => ({
    ...review(input), dependencies: [{ issue: 17, state: "open" }],
  }));
  assert.equal(wait.status, "waiting");
  assert.equal(wait.next, "dependency");
  assert.equal(pickupView(f.pickup, "owner")?.next, "dependency");
  assert.equal(pickupView(f.pickup, "auditor")?.last?.outcome, "waiting");
  assert.equal(pickupView(f.pickup, "partial"), undefined);
  assert.equal(pickupView({ ...f.pickup, visible: () => false }, "owner"), undefined);
  assert.throws(() => f.advance(f.lease, "build"));
  const recheck = f.advance(f.lease, "check", true);
  const question = await checkSpecification(f.checkout, recheck, () => ({
    findings: [{ rule: 1, outcome: "question", detail: "Do endpoints have to coincide?" }],
    scenarios: [], dependencies: [],
  }));
  assert.equal(question.status, "clarification");
  assert.equal(question.next, "owner");
  assert.equal(question.work, f.plan.ref.work);
  assert.equal(question.handover, wait.handover);
  const final = f.advance(recheck, "check", true);
  const approved = await checkSpecification(f.checkout, final, review);
  assert.equal(approved.status, "approved");
  assert.equal(approved.handover, question.handover);
  assert.equal(approved.briefDigest, digest(brief));
  assert.equal(pickupView(f.pickup, "owner")?.next, "builder");
  assert.doesNotMatch(JSON.stringify([wait, question, approved]), /PRIVATE_/);
  const build = f.advance(final, "build");
  assert.notEqual(build.execution.session, final.execution.session);
  assert.equal(acceptanceScenarios(f.checkout, build), undefined);
  f.plan.head = "f".repeat(40);
  assert.equal((await buildCandidate(f.checkout, build, () => assert.fail("stale builder"))).status, "held");
});

test("#246 a rejected specification cannot start a builder and a generic passed pickup cannot forge an approval", async t => {
  const f = await buildFixture(t);
  const rejected = await checkSpecification(f.checkout, f.lease, () => ({
    findings: [{ rule: 5, outcome: "rejected", detail: "Unavailable stack" }], scenarios: [], dependencies: [],
  }));
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.next, "author");
  assert.equal(pickupView(f.pickup, "owner")?.next, "author");
  assert.throws(() => f.advance(f.lease, "build"));
  const retry = f.advance(f.lease, "check", true);
  assert.ok(completePickup(f.pickup, retry, "passed", fingerprint("builder said it passed")));
  const build = f.advance(retry, "build");
  const result = await buildCandidate(f.checkout, build, () => assert.fail("unreviewed builder"));
  assert.deepEqual(result, { status: "held", reason: "specification", next: "owner" });
});

test("#246 the actual builder read and model payload contain only permitted criteria", async t => {
  const f = await buildFixture(t);
  const approved = await checkSpecification(f.checkout, f.lease, review);
  assert.equal(approved.status, "approved");
  const build = f.advance(f.lease, "build");
  const a = checkoutAuthority(f.checkout, build, false)!;
  const input = builderInput(a)!;
  assert.equal(input.content, brief);
  const calls = [{ tool: "read", path: spec }, model];
  const replies: ToolReply[] = [];
  const run = await runCheckout(f.checkout, build, reply => {
    if (reply) replies.push(reply);
    return calls.shift();
  }, input.content);
  assert.equal(run.status, "finished");
  assert.deepEqual(replies[0], { status: "ok", content: brief });
  assert.equal(f.receiver.receipts().length, 1);
  assert.equal(f.receiver.receipts()[0].digest, digest(brief));
  assert.doesNotMatch(JSON.stringify([input, replies, run]), /PRIVATE_|Count two loops|Two components/);
  const history: EngineeringHost = {
    load: () => a.cfg, actor: a.actor, visible: () => true, decide: () => undefined, original: () => "missing",
    current: () => ({ change: { origin: a.origin, candidate: { tree: run.tree } }, execution: build.execution,
      checks: [{ control: "engineering-model", kind: "effect", producer: "engineering-worker", source: a.worker,
        execution: build.execution, revision: run.tree, run: f.receiver.receipts()[0].request,
        attempt: build.execution.attempt }], builder: "engineering-worker",
      actor: a.origin.actor, policy: a.origin.policy, effect: run.reference }),
  };
  const links = engineeringHistory(history, "auditor");
  assert.equal(links.length, 3); // Check read, builder read, model.
  assert.doesNotMatch(JSON.stringify(links), /PRIVATE_|Count two loops|Two components/);
  assert.deepEqual(engineeringHistory(history, "partial"), []);
  assert.deepEqual(engineeringHistory({ ...history, visible: () => false }, "owner"), []);
  assert.ok(!engineeringReadable(a.cfg, a.origin, { ...build.execution, attempt: "other" }, a.origin.projects));
  assert.ok(!engineeringReadable(a.cfg, { ...a.origin, actor: fingerprint("other") }, build.execution, a.origin.projects));
  assert.equal(verifiedCandidate(f.checkout, build), undefined);
  assert.equal(boundCandidate(f.checkout, build, f.profile.commit), undefined);
});

test("#246 refuse unrelated edits, scanner exceptions and edits to other specifications", () => {
  for (const path of ["features/PROJ-7/spec.md", "gitleaks.toml", ".gitleaksignore"])
    assert.ok(!permittedChange({ [path]: "replacement" }, [path]));
  assert.ok(!permittedChange({ [code]: "// gitleaks:" + "allow" }, [code]));
  assert.ok(!permittedChange({ "other/file": "unrelated" }, [code]));
  assert.ok(!permittedChange({}, [code]));
});

const docker = { skip: process.env.FACTORY_DOCKER_TEST !== "1" && "pending Linux checkout verification" };
test("#246 a failed scan, false success and incomplete implementation cannot replace the verified rework", docker, async t => {
  // Exercise the lease deterministically regardless of CI filesystem speed.
  // The Docker timeout and revocation monitor still use real timers.
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const f = await buildFixture(t, checkoutTestImage());
  const before = inventory(f.repository);
  const approved = await checkSpecification(f.checkout, f.lease, review);
  assert.equal(approved.status, "approved");
  const first = f.advance(f.lease, "build");
  const forged = await buildCandidate(f.checkout, first, () => ({ tool: "verify", ok: true, results: [] }));
  assert.deepEqual(forged, { status: "held", reason: "scope", next: "builder" });
  assert.ok(completePickup(f.pickup, first, "failed", fingerprint(forged)));

  const second = f.advance(first, "build", true);
  const marker = "xoxb-" + "123456789012-1234567890123-ABcDefGhIJKlMNopQRstUVwx";
  const unsafe = [{ ...edit, content: solution + '\nconst slack = "' + marker + '";' }];
  const scan = await buildCandidate(f.checkout, second, () => unsafe.shift());
  assert.deepEqual(scan, { status: "held", reason: "secret-scan", next: "builder" });
  assert.equal(verifiedCandidate(f.checkout, second), undefined);
  assert.ok(completePickup(f.pickup, second, "failed", fingerprint(scan)));

  const third = f.advance(second, "build", true);
  const bad = [edit];
  const failure = await buildCandidate(f.checkout, third, () => bad.shift());
  assert.deepEqual(failure, { status: "held", reason: "test", next: "builder" });
  assert.equal(verifiedCandidate(f.checkout, third), undefined);
  assert.ok(completePickup(f.pickup, third, "failed", fingerprint(failure)));

  const last = f.advance(third, "build", true);
  const calls = [model, { ...edit, content: solution }];
  const success = await buildCandidate(f.checkout, last, () => calls.shift());
  assert.equal(success.status, "verified", JSON.stringify(success));
  const history = candidateHistory(f.checkout, last);
  assert.equal(history.length, 3);
  assert.deepEqual(history.map(h => h.verification?.results.map(r => r.observation.result)), [
    ["failure", "skipped"], ["success", "failure"], ["success", "success"],
  ]);
  assert.equal(history.at(-1)?.frozen.previous, third.execution.attempt);
  assert.equal(new Set(history.map(h => h.frozen.tree)).size, 3);
  assert.doesNotMatch(JSON.stringify(history), /PRIVATE_|xoxb-|Count two loops/);
  assert.equal(f.receiver.receipts()[0].digest, digest(brief));
  const local = verifiedCandidate(f.checkout, last)!;
  assert.deepEqual(local.changes, { [code]: solution });
  assert.equal(local.frozen.parent, f.profile.commit);
  assert.equal(inventory(f.repository), before);

  const wrong = f.commit({ ...local.changes, "other/roads.cjs": "unrelated" });
  assert.equal((await bindCandidate(f.checkout, last, wrong)).status, "held");
  assert.equal(boundCandidate(f.checkout, last, wrong), undefined);
  const exact = f.commit(local.changes);
  const binding = await bindCandidate(f.checkout, last, exact);
  assert.equal(binding.status, "bound", JSON.stringify(binding));
  const candidate = boundCandidate(f.checkout, last, exact)!;
  assert.ok(candidate.checks.every(o => o.check.revision === exact && o.change.candidate?.commit === exact &&
    o.result === "success" && o.change.origin.route === "recording"));
  assert.deepEqual(await bindCandidate(f.checkout, last, exact), binding);
  assert.equal(boundCandidate(f.checkout, last, wrong), undefined);
  assert.equal(pilotGit(f.repository, ["remote"]).toString(), "");
  assert.ok(completePickup(f.pickup, last, "passed", candidate.reference));
  assert.equal(boundCandidate(f.checkout, last, exact), undefined);
  const acceptance = f.advance(last, "accept");
  const privateReview = acceptanceScenarios(f.checkout, acceptance)!;
  assert.equal(privateReview.checked, approved.reference);
  assert.equal(privateReview.scenarios[0].given, "PRIVATE_SCENARIO");
  now += 61000;
  assert.equal(acceptanceScenarios(f.checkout, acceptance), undefined);
});
