import { join } from "node:path";
import { readJobFile, redact } from "./jobfiles.ts";
import { atomic, type Session, type SessionStore } from "./sessions.ts";
import { attemptDir, checkedDir } from "./session-work.ts";

const clean = (s: string) => redact(s).replace(/\b[\w]*(?:TOKEN|PASSWORD|SECRET|API_KEY)=\S+/gi, "[redacted]");
const sha = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{40}$/.test(x);
function input(dir: string, name: string, max = 200_000) {
  const s = readJobFile(join(dir, name), max + 1);
  if (!s || Buffer.byteLength(s) > max || s.includes("PRIVATE KEY-----")) return null;
  return clean(s);
}
function record(dir: string, name: string, attempt: string) {
  try {
    const v = JSON.parse(readJobFile(join(dir, name), 500_000) ?? "");
    if (v?.attempt === attempt && typeof v.at === "string" && new Date(v.at).toISOString() === v.at) return v;
  } catch { /* Keep the last host-validated checkpoint. */ }
  return null;
}

export function capture(store: SessionStore, s: Session, final = false) {
  const id = s.attempts.at(-1)!;
  const dir = attemptDir(store, s, id), work = checkedDir(join(dir, "work"));
  const note = record(work, "checkpoint.json", id);
  if (!final && note && input(dir, "checkpoint.json")) {
    const saved = JSON.parse(input(dir, "checkpoint.json")!);
    if (saved.at === note.at) return;
  }
  if (typeof note?.text === "string" && note.text.trim() && Buffer.byteLength(note.text) <= 65536 &&
      !note.text.includes("\0") && !note.text.includes("PRIVATE KEY-----")) {
    atomic(join(dir, "handover.md"), clean(note.text));
    atomic(join(dir, "checkpoint.json"), JSON.stringify({
      at: note.at, fingerprint: /^[a-f0-9]{64}$/.test(note.git?.fingerprint) ? note.git.fingerprint : null,
      ...(sha(note.git?.head) ? { head: note.git.head } : {}), ...(sha(note.git?.pushed) ? { pushed: note.git.pushed } : {}),
    }));
    if (!final) render(store, s);
  }
  if (!final) return;
  const observed = record(work, "workspace.json", id)?.git;
  if (sha(observed?.head)) atomic(join(dir, "workspace.json"), JSON.stringify({
    head: observed.head, dirty: observed.dirty === true, ...(sha(observed.pushed) ? { pushed: observed.pushed } : {}),
    fingerprint: /^[a-f0-9]{64}$/.test(observed.fingerprint) ? observed.fingerprint : null,
  }));
  for (const [from, to] of [["status.json", "report.json"], ["steps.jsonl", "steps.jsonl"]]) {
    const text = input(work, from);
    if (!text) continue;
    try {
      const rows = (from === "status.json" ? [text] : text.trim().split("\n")).map(line => JSON.parse(line));
      const valid = rows.filter(row => row?.attempt === id);
      if (valid.length) atomic(join(dir, to), valid.map(row => JSON.stringify(row)).join("\n") + "\n");
    } catch { /* Incomplete agent outputs are never facts. */ }
  }
}

export function saveVerification(store: SessionStore, s: Session, work: string, head: string) {
  const evidence = checkedDir(join(store.path(s.sessionId), "evidence"));
  const json = input(work, "verify.json");
  if (!json || !sha(head)) return false;
  try {
    const v = JSON.parse(json);
    if (v.ok !== true || v.sha !== head) return false;
  } catch { return false; }
  atomic(join(evidence, "verify.md"), input(work, "verify.md") ?? "");
  atomic(join(evidence, "verify.json"), json);
  return true;
}

function section(text: string, name: string) {
  return text.split(/^##\s+/m).find(part => part.split(/\r?\n/)[0].trim().toLowerCase() === name)
    ?.split("\n").slice(1).join("\n").trim() || "Not recorded.";
}
export function render(store: SessionStore, s: Session) {
  const root = store.path(s.sessionId);
  const decisions = ["# Decisions", "Private agent notes. Check the evidence before relying on these claims."];
  const history: string[] = [];
  let pr = "", latest = "", freshness = "Missing checkpoint.", head = s.headSha, verification = "No runner-confirmed verification.";
  for (const a of store.attempts(s)) {
    const dir = attemptDir(store, s, a.attempt);
    const note = input(dir, "handover.md");
    const checkpoint = JSON.parse(input(dir, "checkpoint.json") ?? "null");
    const git = JSON.parse(input(dir, "workspace.json") ?? "null");
    const facts = JSON.parse(input(dir, "facts.json") ?? "null");
    const link = "attempts/" + a.attempt + "/";
    history.push(`- [${a.attempt}](${link}attempt.json) · ${a.startedAt} → ${a.endedAt ?? "running"} · ${a.outcome}` +
      (facts ? " · " + facts.reason : "") + (note ? ` · [Private handover](${link}handover.md)` : " · No handover"));
    if (note) {
      latest = note;
      decisions.push("## " + a.attempt, section(note, "decisions"));
    }
    if (facts?.pr) pr = facts.pr;
    if (git?.head) head = git.head;
    if (facts?.buildCheck) verification = `Runner build check: **${facts.buildCheck.result}** (${facts.buildCheck.sha ?? "unknown revision"}).`;
    freshness = !note ? (latest ? "Stale. Latest attempt has no checkpoint." : "Missing checkpoint.") :
      `Checkpoint ${checkpoint?.at ?? "unknown"} · ` +
      (!checkpoint?.fingerprint || !git?.fingerprint ? "Possibly stale. Final Git state unavailable." :
        git.fingerprint !== checkpoint.fingerprint ? "Stale. Workspace changed." : "No tracked change detected since checkpoint.");
    if (git) freshness += git.dirty ? " Working tree dirty." : " Working tree clean.";
  }
  const repo = "https://github.com/" + s.repo;
  const evidence = checkedDir(join(root, "evidence"));
  if (input(evidence, "verify.json")) verification += " [Evidence](evidence/verify.json)";
  atomic(join(root, "decisions.md"), decisions.join("\n\n") + "\n");
  atomic(join(root, "SESSION.md"), [
    "# Session " + s.sessionId, "## Objective", `[Task](task.md) · [${s.repo}#${s.issue}](${repo}/issues/${s.issue})`,
    "## Execution", `${s.phase} / ${s.role} / ${s.originalMode} · ${s.driver} / ${s.model} / ${s.effort}`,
    "## Outcome", `[Runner state](session.json): **${s.status}** · ${s.updatedAt}\n\n${freshness}`,
    "## Progress", "Private agent notes (unverified):\n\n" + section(latest, "completed"),
    "## Decisions", "[Agent decisions](decisions.md)", "## Outstanding work", section(latest, "outstanding work"),
    "Next steps: " + section(latest, "next steps"), "## Limitations", section(latest, "limitations"),
    "## Verification", verification, "## Commits and PRs",
    (head ? `[${head}](${repo}/commit/${head})` : "Head unknown.") + " · " + (s.branch ?? "No branch recorded") + (pr ? " · " + pr : ""),
    "## Attempts", history.join("\n"), "",
  ].join("\n\n"));
}
