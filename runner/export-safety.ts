// Host-only export boundary. Untrusted text can be quoted, never interpreted as GitHub Markdown.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { checkPath, regular, scan } from "./archive-files.ts";
import { redact } from "./jobfiles.ts";
import type { Session } from "./sessions.ts";

export class ExportError extends Error {}
export function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new ExportError(message);
}

export function optional(dir: string, file: string, limit = 256 * 1024) {
  const path = join(dir, file);
  if (!lstatSync(path, { throwIfNoEntry: false })) return undefined;
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(regular(path, limit).data);
}

const sensitive = "Export blocked. Review the source for sensitive content, host paths or unsafe links.";
const privateText = /private_|\b(?:private (?:agent|check|reasoning|prompt|scenario|transcript|note)|hidden[_ -]scenario|scenario[_-]marker|chain[- ]of[- ]thought)/i;
const privateMarkup = /<\/?(?:antml:)?(?:think(?:ing)?|analysis|private|reasoning)\b|<!--\s*(?:private|internal|hidden)/i;
const credential = /\b(?:authorization\s*:|bearer\s+[\w.+/=-]{8,}|basic\s+[a-z0-9+/]{16,}={0,2}|sk-[\w-]{20,}|xox[baprs]-[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)|-----BEGIN [^-]*PRIVATE KEY-----/i;
// Formats a provider documents, so a bare value is recognisable without a name in front of it.
const providerKey = /(?<![A-Za-z0-9])(?:[rs]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[\w+/]{16,}|AIza[\w-]{30,}|gl(?:pat|ptt|cbt|dt|rt)-[\w-]{16,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{24,}|A[KS]IA[A-Z0-9]{16}|AGE-SECRET-KEY-1[A-Z0-9]{20,}|SG\.[\w-]{16,}\.[\w-]{16,}|st\.[a-f0-9]{16,}\.[a-f0-9]{16,})/;
const namedValue = /\b(?:passwd|pwd|passphrase|passwort|kennwort)["']?\s*[:=]\s*["']?[^\s"'\[\]{}$]+|\bcookie\s*:\s*[\w.-]+=/i;
const assignment = /\b(?:[\w-]*[_-])?(?:password|token|api[_-]?key|client[_-]?secret|access[_-]?key|secret)["']?\s*[:=]\s*["']?[^\s"'\[\]{}$]+/i;
const unsafeLink = /\b(?:javascript|vbscript|file)\s*:|\bdata\s*:[\w.+-]+\/|:\/\/[^\s/]+@|:\/\/(?:hooks\.slack\.com\/services|hc-ping\.com)\/|(?:^|[\s("'\x60<=])\/\//im;
const hostPath = /(?:^|[\s("'\[\x60<={:])(?:[a-z]:[\\/]|\\\\|~\/|\.{2}[\\/]|\/[\p{L}\p{N}_.-]+\/|\/(?:root|home|Users|tmp|var|etc|opt|srv|mnt|usr|proc|run|data|workspace|work|scenarios|factory|private|dev|sys)\b)/imu;
// System folders keep their meaning next to Markdown and quotation marks. Placeholders such as {host}/etc are no host path.
const markedHostPath = /(?:^|[^\p{L}\p{N}.\/\\~})\]$%-])(?:\/(?:root|home|Users|tmp|var|etc|opt|srv|mnt|usr|proc|boot)(?![\p{L}\p{N}_-])|[A-Za-z]:\\|~\/)/mu;
const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

// Run on the final paths and bytes too, including identifiers and all derived text.
// Refusals never echo a matched line, filesystem path, or parser exception.
export function inspect(text: string) {
  const normalized = text.normalize("NFKC");
  try { scan(Buffer.from(normalized)); } catch { throw new ExportError(sensitive); }
  ensure(redact(normalized) === normalized && !normalized.includes("PRIVATE-") &&
    ![privateText, privateMarkup, credential, providerKey, namedValue, assignment, unsafeLink, hostPath, markedHostPath, controls]
      .some(rule => rule.test(normalized)), sensitive);
}

// Wrap ordinary prose on GitHub. Quote arbitrary markup literally, including HTML, fences and reference links.
export function literal(text: string) {
  const value = text.replaceAll("\r\n", "\n").trim();
  inspect(value);
  if (/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ,.'’!?()—–-]*$/u.test(value) && !/www\./i.test(value)) return "> " + value;
  return value.split("\n").map(line => "    " + line).join("\n");
}

export function location(s: Session, title: string) {
  const repo = s.repo.split("/")[1].toLowerCase();
  ensure(!/^(?:\.git|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(repo) && !repo.endsWith("."), "Unsupported repository path.");
  // The task snapshot is immutable and digest-checked. Never use today's GitHub title or a caller-provided path.
  const slug = title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64).replace(/^-|-$/g, "") || "issue";
  const path = "sessions/" + repo + "/" + s.issue + "-" + slug + "/" + s.phase + "-" + s.sessionId;
  checkPath(path);
  return path;
}

export type ExportFile = { path: string; content: string };
export function validateFiles(files: ExportFile[]) {
  const seen = new Set<string>();
  for (const { path, content } of files) {
    checkPath(path);
    const name = path.toLowerCase();
    ensure(!seen.has(name), "Duplicate export path.");
    seen.add(name);
    inspect(path);
    inspect(content);
  }
}
