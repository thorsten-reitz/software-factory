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

const factoryMarker = /PRIVATE-/;
const privateText = /private_|\b(?:private (?:agent|check|reasoning|prompt|scenario|transcript|note)|hidden[_ -]scenario|scenario[_-]marker|chain[- ]of[- ]thought)/i;
const privateMarkup = /<\/?(?:antml:)?(?:think(?:ing)?|analysis|private|reasoning)\b|<!--\s*(?:private|internal|hidden)/i;
const credential = /\b(?:authorization\s*:|bearer\s+[\w.+/=-]{8,}|basic\s+[a-z0-9+/]{16,}={0,2}|sk-[\w-]{20,}|xox[baprs]-[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)|-----BEGIN [^-]*PRIVATE KEY-----/i;
// Formats a provider documents, so a bare value is recognisable without a name in front of it.
const providerKey = /(?<![A-Za-z0-9])(?:[rs]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[\w+/]{16,}|AIza[\w-]{30,}|gl(?:pat|ptt|cbt|dt|rt)-[\w-]{16,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{24,}|A[KS]IA[A-Z0-9]{16}|AGE-SECRET-KEY-1[A-Z0-9]{20,}|SG\.[\w-]{16,}\.[\w-]{16,}|st\.[a-f0-9]{16,}\.[a-f0-9]{16,})/;
const namedValue = /\b(?:passwd|pwd|passphrase|passwort|kennwort)["']?\s*[:=]\s*["']?[^\s"'\[\]{}$]+|\bcookie\s*:\s*[\w.-]+=/i;
const assignment = /\b(?:[\w-]*[_-])?(?:password|token|api[_-]?key|client[_-]?secret|access[_-]?key|secret)["']?\s*[:=]\s*["']?[^\s"'\[\]{}$]+/i;
const unsafeLink = /\b(?:javascript|vbscript|file)\s*:|\bdata\s*:[\w.+-]+\/|:\/\/[^\s/]+@|:\/\/(?:hooks\.slack\.com\/services|hc-ping\.com)\/|(?:^|[\s("'\x60<=])\/\//im;
// Only known folders count, because a route such as GET /v1/reports looks like any other absolute path. Names that are also
// common routes (/home, /data) need something below them, and /users is a route while /Users is a folder on a Mac.
// A Windows path needs a name after the backslash: escaping turns **Option B:** into B:\*\*.
const hostPath = /(?:^|[\s("'\[\x60<={:])(?:[A-Za-z]:\/|\\\\|\.{2}(?:\/|\\[\p{L}\p{N}_.])|\/(?:data|workspace|work|run|dev|sys|factory|scenarios|private|media|lib|lib64|bin|sbin|Library|Volumes)\/)/mu;
// These keep their meaning next to Markdown and quotation marks too. A placeholder such as {host}/etc is no host path.
const systemPath = /(?:^|[^\p{L}\p{N}.\/\\~})\]$%-])(?:\/(?:root|tmp|var|etc|opt|srv|mnt|usr|proc|boot)(?![\p{L}\p{N}_-])|\/(?:home|Users)\/|[A-Za-z]:\\[\p{L}\p{N}_.]|~\/)/mu;
const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const rules: [string, RegExp[]][] = [
  ["possible credential", [credential, providerKey, namedValue, assignment]],
  ["internal factory text", [factoryMarker, privateText, privateMarkup]],
  ["host path", [hostPath, systemPath]],
  ["unsafe link", [unsafeLink]],
  ["hidden or control character", [controls]],
];
const shareable = (text: string) => {
  try { scan(Buffer.from(text)); } catch { return false; }
  return redact(text) === text;
};

// Run on the final paths and bytes too, including identifiers and all derived text.
// A refusal names the rule, a fixed description of the source and the line. It never echoes the matched text,
// a filesystem path, or a parser exception.
export function inspect(text: string, source: string) {
  const normalized = text.normalize("NFKC"), lines = normalized.split("\n");
  const refuse = (rule: string, line: number): never => {
    throw new ExportError("Export blocked: " + rule + " in " + source + (lines.length > 1 && line > 0 ? ", line " + line : "") +
      ". Review the source before sharing it.");
  };
  for (const [rule, patterns] of rules) for (const pattern of patterns) {
    const m = pattern.exec(normalized);
    // A match can start with the line break in front of it.
    if (m) refuse(rule, normalized.slice(0, m.index + Math.max(0, m[0].search(/\S/))).split("\n").length);
  }
  if (!shareable(normalized)) refuse("possible credential", lines.findIndex(line => !shareable(line)) + 1);
}

// Untrusted text wraps like any other on GitHub, but only `code` keeps its formatting. Everything else shows as itself.
// GitHub finds bare links, mail addresses, mentions, formulas and emoji names after it has resolved backslashes,
// so only a code span keeps those as they are.
const active = /:\/\/|www\.|[@$]|:[a-z+-][\w+-]*:/i;
const escape = (text: string) => text.replace(/[\\\x60*_[\]<>&~|]/g, c => c === "\\" ? "&#92;" : "\\" + c);
export function inline(text: string) {
  return text.replace(/\s+/g, " ").trim()
    .replace(/(?<![^\s(])\x60(?! \x60)[^\x60]+\x60(?=[.,;:!?)]*(?:\s|$))|[^\s\x60]+|\x60/g, (word, at: number) => {
      if (word.length > 1 && word.startsWith("\x60")) return word;
      if (active.test(word)) {
        // Punctuation around it stays outside the code.
        let from = 0, to = word.length;
        while (from < to - 1 && "([<\"'„“«".includes(word[from])) from++;
        while (to > from + 1 && ".,;:!?)]>\"'“”»".includes(word[to - 1])) to--;
        return escape(word.slice(0, from)) + "\x60" + word.slice(from, to) + "\x60" + escape(word.slice(to));
      }
      // A heading, list or underline starts only at these places. An entity for the backslash keeps it from looking like a Windows path.
      return word.startsWith("#") || (at === 0 && /^[+=-]/.test(word)) ? "\\" + escape(word)
        : at === 0 && /^\d{1,9}[.)]$/.test(word) ? word.slice(0, -1) + "\\" + word.slice(-1) : escape(word);
    });
}
export function prose(text: string, source: string) {
  const value = text.replaceAll("\r\n", "\n").trim();
  inspect(value, source);
  // Two trailing spaces keep the author's line breaks.
  return value.split(/\n\s*\n/).map(part => part.split("\n").map(line => "> " + inline(line)).join("  \n")).join("\n>\n");
}

// A document stays verbatim in a code block, which GitHub never interprets. Long lines are broken between words,
// so nobody has to scroll sideways. Fenced code keeps its lines.
const WIDTH = 90;
function wrap(line: string) {
  const marker = /^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ x]\]\s+)?|>\s+)?/i.exec(line)![0];
  const hang = " ".repeat(Math.min(20, marker.length)), out: string[] = [];
  while (line.length > WIDTH) {
    let at = line.lastIndexOf(" ", WIDTH);
    if (at <= Math.max(hang.length, out.length ? 0 : marker.length)) at = line.indexOf(" ", WIDTH);
    if (at < 0) break;
    out.push(line.slice(0, at).trimEnd());
    line = hang + line.slice(at).trimStart();
  }
  return [...out, line];
}
export function block(text: string, source: string) {
  const value = text.replaceAll("\r\n", "\n").trim();
  inspect(value, source);
  let fenced = false;
  return value.split("\n").flatMap(line => {
    if (/^\s*(?:\x60{3}[^\x60]*|~~~.*)$/.test(line)) fenced = !fenced;
    return fenced ? [line] : wrap(line);
  }).map(line => line.trim() && "    " + line.trimEnd()).join("\n");
}

// Only the host configuration may supply a template. Keep the same layout and digest rules for CLI and Admin.
export function exportRoot(source: string, template = "sessions/{repo}") {
  ensure(typeof template === "string" && /^(?:[a-zA-Z0-9_-]{1,64}\/){1,5}\{repo\}$/.test(template), "Invalid export folder.");
  const prefix = template.replace("{repo}", source.split("/")[1].toLowerCase());
  ensure(prefix.split("/").every(p => !/^(?:\.git|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p) &&
    !p.endsWith(".")), "Unsupported repository path.");
  checkPath(prefix);
  return prefix;
}

export function location(s: Session, title: string, template?: string) {
  // The task snapshot is immutable and digest-checked. Never use today's GitHub title or a caller-provided path.
  const slug = title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64).replace(/^-|-$/g, "") || "issue";
  const path = exportRoot(s.repo, template) + "/" + s.issue + "-" + slug + "/" + s.phase + "-" + s.sessionId;
  checkPath(path);
  return path;
}

export type ExportFile = { path: string; content: string };
export function validateFiles(files: ExportFile[], root: string) {
  const seen = new Set<string>();
  for (const { path, content } of files) {
    checkPath(path);
    const name = path.toLowerCase();
    ensure(!seen.has(name), "Duplicate export path.");
    seen.add(name);
    inspect(path, "the export path");
    inspect(content, "the generated " + path.slice(root.length + 1));
  }
}
