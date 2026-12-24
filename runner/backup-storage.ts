// A private, path-style S3 endpoint. Only opaque object IDs cross this interface.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { maxArchive, requireValid } from "./archive-envelope.ts";
import type { Config } from "./config.ts";
import { credentialResolver } from "./credentials.ts";

export type Destination = NonNullable<Config["backup"]>;
export const hash = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");
const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();
const escape = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const prefix = "factory/v1/";
export const objectName = (keep: boolean) => prefix + (keep ? "keep/" : "regular/") + randomUUID() + ".sfa";
export function checkObject(key: string) {
  requireValid(/^factory\/v1\/(regular|keep)\/[a-f0-9-]{36}\.sfa$/.test(key), "Invalid backup object");
}
export function target(cfg: Destination) {
  const u = new URL(cfg.endpoint);
  requireValid(u.protocol === "https:" && !u.username && !u.password && u.pathname === "/" && !u.search && !u.hash &&
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(cfg.bucket) && /^[a-z0-9-]+$/.test(cfg.region ?? "auto"), "Invalid backup destination");
  return u.origin + "/" + cfg.bucket;
}

export interface Storage {
  get(key: string): Promise<Buffer | null>;
  put(key: string, data: Buffer): Promise<void>;
  remove(key: string): Promise<void>;
  list(): Promise<string[]>;
}

async function bounded(response: Response, limit: number) {
  const reader = response.body?.getReader();
  requireValid(reader, "Empty S3 response");
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > limit) { await reader.cancel(); throw new Error("Oversized S3 response"); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

// SigV4 for the four operations used here. Never log requests, credentials,
// response bodies or signed URLs. Do not forward authorisation to redirects.
export function storage(cfg: Destination, access: string, secret: string, send: typeof fetch = fetch): Storage {
  const base = target(cfg), region = cfg.region ?? "auto";
  async function request(method: string, key: string, body?: Buffer, query = "") {
    // A sealed handover is looked up by the destination's one-time ticket. Never list it as an archive.
    if (key && !/^factory\/v1\/handover\/[a-f0-9-]{36}\.sfa$/.test(key)) checkObject(key);
    const url = new URL(base + (key ? "/" + key : "") + query);
    const time = new Date().toISOString().replace(/[-:]|\.\d{3}/g, ""), date = time.slice(0, 8);
    const payload = hash(body ?? "");
    const names = "host;x-amz-content-sha256;x-amz-date";
    const headers = `host:${url.host}\nx-amz-content-sha256:${payload}\nx-amz-date:${time}\n`;
    const canonical = [method, url.pathname, url.search.slice(1), headers, names, payload].join("\n");
    const scope = date + "/" + region + "/s3/aws4_request";
    const signing = hmac(hmac(hmac(hmac("AWS4" + secret, date), region), "s3"), "aws4_request");
    const signature = hmac(signing, ["AWS4-HMAC-SHA256", time, scope, hash(canonical)].join("\n")).toString("hex");
    const response = await send(url, { method, redirect: "error", signal: AbortSignal.timeout(60000),
      body: body ? new Uint8Array(body) : undefined,
      headers: { "x-amz-content-sha256": payload, "x-amz-date": time,
        Authorization: `AWS4-HMAC-SHA256 Credential=${access}/${scope}, SignedHeaders=${names}, Signature=${signature}`,
        ...(method === "PUT" ? { "If-None-Match": "*", "Content-Type": "application/octet-stream" } : {}) } });
    if (method === "GET" && response.ok) return bounded(response, key ? maxArchive : 4 * 1024 * 1024);
    await response.body?.cancel();
    if (key && response.status === 404 && method === "GET") return null;
    requireValid(response.ok || (method === "PUT" && response.status === 412), "S3 request failed");
    return null;
  }
  return {
    get: key => request("GET", key),
    async put(key, body) { await request("PUT", key, body); },
    async remove(key) {
      requireValid(key.startsWith(prefix + "regular/"), "Preserved objects cannot expire");
      await request("DELETE", key);
    },
    async list() {
      const keys: string[] = [], seen = new Set<string>();
      let token = "";
      do {
        const query = "?" + (token ? "continuation-token=" + escape(token) + "&" : "") +
          "list-type=2&prefix=" + escape(prefix);
        const xml = (await request("GET", "", undefined, query))!.toString();
        requireValid(xml.includes("</ListBucketResult>") && /<IsTruncated>(true|false)<\/IsTruncated>/.test(xml), "Invalid S3 list");
        for (const match of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
          const key = match[1];
          if (/^factory\/v1\/(regular|keep)\/[a-f0-9-]{36}\.sfa$/.test(key)) keys.push(key);
        }
        if (!xml.includes("<IsTruncated>true</IsTruncated>")) break;
        token = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1]?.replaceAll("&amp;", "&") ?? "";
        requireValid(token && !seen.has(token), "Invalid S3 pagination");
        seen.add(token);
      } while (token);
      return keys;
    },
  };
}

export async function remote(cfg: Config) {
  requireValid(cfg.backup, "Missing backup configuration");
  target(cfg.backup);
  const read = credentialResolver(cfg.infisical, "backup");
  const [access, secret] = await Promise.all([read("r2-access-key-id"), read("r2-secret-access-key")]);
  return storage(cfg.backup, access.trim(), secret.trim());
}
