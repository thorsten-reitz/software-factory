import { scan, UnsafeSnapshot } from "./archive-files.ts";

// Scan unescaped fields before composition, then the complete final payload
// (including model-supplied history). Scanner failure never means "clean".
export function credentialFree(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
  try { scan(data); } catch (e) { if (e instanceof UnsafeSnapshot) return false; throw e; }
  const text = data.toString("utf8").replaceAll('\\"', '"');
  const token = /\b(?:sk-(?:ant-|proj-)?|gh[pousr]_|github_pat_|glpat-|xox[baprs]-)[a-z\d_-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}|\bBearer\s+\S{6,}/i;
  const assignment = /\b(?:[\w-]{1,64}[_-])?(?:password|api[_-]?key|client[_-]?secret|access[_-]?key|secret|token)["']?\s*[:=]\s*["']?[^\s"']{4,}/i;
  return !token.test(text) && !assignment.test(text);
}
