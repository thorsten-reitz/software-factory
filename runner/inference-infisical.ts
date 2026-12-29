// Service-private adapter. No project credential resolver, fallback file or caller-selected location.
import { isAbsolute, join } from "node:path";
import { regular } from "./archive-files.ts";
import { credentialJson } from "./credentials.ts";
import { fingerprint } from "./security-action-storage.ts";
import type { InferenceOwner } from "./inference-vault.ts";

export type VaultOptions = {
  directory: string;
  infisical: { url: string; projectId: string; environment: string };
  credentials?: string;
  fetcher?: typeof fetch;
};

export function requireVault(ok: unknown): asserts ok {
  if (!ok) throw new Error("Inference credential unavailable");
}

export function secretName({ kind, id }: InferenceOwner) {
  requireVault(typeof id === "string" && (kind === "personal"
    ? /^[a-z0-9][a-z0-9-]{0,38}$/.test(id)
    : (kind === "organisation" || kind === "project") && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(id)));
  return kind.toUpperCase() + "_" + fingerprint([kind, id]).toUpperCase();
}

export type Remote = { version: string; marker: string; key?: string };
export async function connect(options: VaultOptions, owner: InferenceOwner) {
  const name = secretName(owner), personal = owner.kind === "personal";
  const { url, projectId, environment } = options.infisical;
  const origin = new URL(url);
  requireVault(origin.protocol === "https:" && !origin.username && !origin.password && origin.pathname === "/" &&
    !origin.search && !origin.hash && typeof projectId === "string" && /^[\w-]{1,128}$/.test(projectId) &&
    typeof environment === "string" && /^[\w-]{1,128}$/.test(environment));
  const credentials = options.credentials ?? process.env.CREDENTIALS_DIRECTORY;
  requireVault(credentials && isAbsolute(credentials));
  const { clientId, clientSecret } = JSON.parse(regular(join(credentials, "inference-infisical"), 4096, true).data.toString());
  requireVault(typeof clientId === "string" && clientId && typeof clientSecret === "string" && clientSecret);
  const fetcher = options.fetcher ?? fetch;
  const login = await credentialJson(fetcher, "Inference vault", origin.origin + "/api/v1/auth/universal-auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientId, clientSecret }),
  });
  requireVault(typeof login?.accessToken === "string" && login.accessToken);
  const headers = { Authorization: "Bearer " + login.accessToken, "Content-Type": "application/json" };
  const endpoint = origin.origin + "/api/v4/secrets/" + name;
  // Infisical "personal" is an override belonging to the API caller, here a machine.
  // User isolation comes from the authenticated principal's distinct name in /personal.
  const location = { projectId, environment, secretPath: personal ? "/personal" : "/shared", type: "shared" };
  const init = () => ({ headers, redirect: "error" as const, signal: AbortSignal.timeout(15_000) });
  return {
    async read(value = false): Promise<Remote | undefined> {
      const query = new URLSearchParams({ ...location, includeImports: "false", expandSecretReferences: "false",
        viewSecretValue: String(value) });
      const response = await fetcher(endpoint + "?" + query, init());
      if (response.status === 404) { await response.body?.cancel(); return undefined; }
      requireVault(response.ok);
      const { secret } = await response.json();
      requireVault(secret?.workspace === projectId && secret.environment === environment &&
        secret.secretPath === location.secretPath && secret.type === location.type && secret.secretKey === name &&
        typeof secret.id === "string" && secret.id.length > 0 && Number.isSafeInteger(secret.version) &&
        secret.version > 0 && secret.secretValueHidden === !value && typeof secret.secretComment === "string");
      // A delete/recreate can reset the version counter. Bind both ID and counter to the exact deployment and owner.
      const version = fingerprint([origin.origin, location, name, secret.id, secret.version]);
      return { version, marker: secret.secretComment, key: value ? secret.secretValue : undefined };
    },
    async change(action: "add" | "rotate" | "revoke", marker: string, key?: string) {
      requireVault(personal);
      const response = await fetcher(endpoint, {
        ...init(), method: { add: "POST", rotate: "PATCH", revoke: "DELETE" }[action],
        body: JSON.stringify(action === "revoke" ? location : { ...location, secretValue: key, secretComment: marker }),
      });
      // Even a 2xx can be an approval request. Never deserialize an echoed key. Verify by fresh metadata.
      await response.body?.cancel();
      return [400, 401, 403, 422, 429].includes(response.status) ? "rejected" : "verify";
    },
  };
}
