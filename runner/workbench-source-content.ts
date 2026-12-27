// Operate only on bytes already resolved by the trusted source adapter. A
// repository path is a Git tree key, never a local path, URL or command.
import { isUtf8 } from "node:buffer";
import { digest } from "./security-manifest.ts";

export type SourceDocument =
  | { kind: "file"; path: string; mode: string; bytes: Uint8Array }
  | { kind: "issue"; number: number; bytes: Uint8Array };

const unavailable = (): never => { throw Error("Source unavailable"); };
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const device = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const secret = /(?:^|[ ._-])(?:secrets?|credentials?|passwords?|passwd|tokens?|kubeconfig|keystore|id_(?:rsa|dsa|ecdsa|ed25519)|(?:api|private)[ ._-]?key)(?:[ ._-]|$)/i;
const keyFile = /\.(?:key|pem|pfx|p12|jks|kdbx|keystore|gpg|asc)(?:\.|$)/i;

function validPath(path: string) {
  if (typeof path !== "string" || path.length > 240 || Buffer.byteLength(path) > 240 ||
      path.normalize("NFKC") !== path) return false;
  const parts = path.split("/");
  return parts.length <= 16 && parts.every(part =>
    /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_. -]*$/u.test(part) && !/[ .]$/.test(part) &&
    !device.test(part) && !secret.test(part) && !keyFile.test(part));
}

export const validRoot = (root: string) => root === "" || validPath(root);
export const underRoot = (path: string, root: string) =>
  validRoot(root) && validPath(path) && (root === "" || path.startsWith(root + "/"));
export const validQuery = (query: string) => typeof query === "string" && query.length <= 128 &&
  query.isWellFormed() && !!query.trim() && Buffer.byteLength(query) <= 128 &&
  !controls.test(query) && !/[\t\r\n\u2028\u2029]/.test(query);

const newline = (byte: number) => byte === 10 || byte === 13;

export function sourceContent(doc: SourceDocument) {
  if (!doc || !(doc.bytes instanceof Uint8Array) || !doc.bytes.byteLength || doc.bytes.byteLength > 256 * 1024 ||
      !(doc.kind === "file" ? validPath(doc.path) && (doc.mode === "100644" || doc.mode === "100755")
        : doc.kind === "issue" && Number.isSafeInteger(doc.number) && doc.number > 0 && doc.number <= 2147483647))
    return unavailable();
  const bytes = Buffer.from(doc.bytes);
  if (!isUtf8(bytes)) return unavailable();
  const text = bytes.toString("utf8");
  if (controls.test(text)) return unavailable();

  // Match literal UTF-8 bytes. Each line contributes at most one passage.
  // Never report absence when a matching line or the result set was too large.
  function search(query: string) {
    if (!validQuery(query)) return unavailable();
    const needle = Buffer.from(query);
    const matches: { start: number; end: number }[] = [];
    let truncated = false, offset = 0;
    while (offset < bytes.length) {
      const hit = bytes.indexOf(needle, offset);
      if (hit < 0) break;
      if (matches.length === 8) return { matches, truncated: true };
      let start = hit, end = hit + needle.length;
      while (start > offset && !newline(bytes[start - 1])) start--;
      while (end < bytes.length && !newline(bytes[end])) end++;
      if (end - start > 1024) truncated = true;
      else matches.push({ start, end });
      offset = end + 1;
    }
    return { matches, truncated };
  }

  // Match the provenance format's half-open byte ranges. Never round a
  // selection, replace invalid characters or silently clip a whole file.
  function read(start?: number, end?: number) {
    if (start === undefined && end === undefined) {
      start = 0;
      end = bytes.length;
    }
    if (start === undefined || end === undefined || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end <= start || end > bytes.length || end - start > 8192) return unavailable();
    const passage = bytes.subarray(start, end);
    if (!isUtf8(passage)) return unavailable();
    return passage.toString("utf8");
  }

  return { text, digest: digest(bytes), search, read };
}
