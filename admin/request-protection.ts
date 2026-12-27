import { createHmac, timingSafeEqual } from "node:crypto";
import type { Config } from "../runner/config.ts";

export const csrfToken = (secret: string, login: string) => createHmac("sha256", secret).update(login.toLowerCase()).digest("hex");

/** Aktionen nur per POST von der eigenen Seite: passender Origin und CSRF-Token zum Login */
export function postAllowed(cfg: Config, req: Request, secret: string, login: string): boolean {
  if (req.method !== "POST") return false;
  if (req.headers.get("origin") !== `https://${cfg.admin?.domain}`) return false;
  const given = Buffer.from(req.headers.get("x-csrf-token") ?? "");
  const expected = Buffer.from(csrfToken(secret, login));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function readWorkspaceJson(req: Request, limit: number): Promise<unknown> {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return;
  const reader = req.body?.getReader();
  if (!reader) return;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((size += value.byteLength) > limit) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}
