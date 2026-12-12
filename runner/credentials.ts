import { readFileSync } from "node:fs";
import { join } from "node:path";

export type CredentialService = "github" | "backup";
type SecretLocation = { path: string; name: string };
export type InfisicalConfig = {
  url: string;
  projectId: string;
  environment: string;
  references: Partial<Record<CredentialService, Record<string, SecretLocation>>>;
};

export async function credentialJson(fetcher: typeof fetch, service: string, url: string, init: RequestInit = {}) {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error(`${service}: request failed`);
  }
  if (!response.ok) throw new Error(`${service}: HTTP ${response.status}`);
  try { return await response.json(); }
  catch { throw new Error(`${service}: invalid response`); }
}

function bootstrap(service: CredentialService) {
  const name = `infisical-${service}.json`;
  const dir = process.env.CREDENTIALS_DIRECTORY ?? "/etc/software-factory/credentials";
  try {
    const { clientId, clientSecret } = JSON.parse(readFileSync(join(dir, name), "utf8"));
    if (typeof clientId === "string" && clientId && typeof clientSecret === "string" && clientSecret) {
      return { clientId, clientSecret };
    }
  } catch {}
  throw new Error(`Infisical: missing or invalid ${name} credential`);
}

export function credentialResolver(
  config: InfisicalConfig | undefined,
  service: CredentialService,
  fetcher = fetch,
  readBootstrap = bootstrap,
) {
  return async (reference: string): Promise<string> => {
    const references = config?.references?.[service];
    const location = references && Object.hasOwn(references, reference) ? references[reference] : undefined;
    if (!config || !location || !/^[A-Za-z0-9_-]+$/.test(reference) ||
        !/^[A-Za-z0-9_]+$/.test(location.name) || !/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/.test(location.path)) {
      throw new Error(`Infisical: unknown or invalid ${service} credential reference`);
    }
    let origin: URL;
    try { origin = new URL(config.url); }
    catch { throw new Error("Infisical: invalid service URL"); }
    if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
      throw new Error("Infisical: expected an HTTPS origin");
    }
    const login = await credentialJson(fetcher, "Infisical login", origin.origin + "/api/v1/auth/universal-auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(readBootstrap(service)),
    });
    if (typeof login?.accessToken !== "string" || !login.accessToken) throw new Error("Infisical: missing access token");
    const query = new URLSearchParams({
      projectId: config.projectId, environment: config.environment, secretPath: location.path,
      includeImports: "false", expandSecretReferences: "false",
    });
    const result = await credentialJson(fetcher, "Infisical secret read", `${origin.origin}/api/v4/secrets/${location.name}?${query}`, {
      headers: { Authorization: `Bearer ${login.accessToken}` },
    });
    const value = result?.secret?.secretValue;
    if (result?.secret?.secretKey !== location.name || typeof value !== "string" || !value.trim()) {
      throw new Error("Infisical: missing secret value");
    }
    return value;
  };
}
