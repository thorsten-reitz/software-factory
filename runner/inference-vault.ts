// This module runs only in the credential service. Only dispatch gets resolve(); the
// browser-facing handlers use status() and manage(), with the authenticated login.
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { regular } from "./archive-files.ts";
import { connect, requireVault, secretName, type Remote, type VaultOptions } from "./inference-infisical.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";

export type InferenceOwner = { kind: "personal" | "organisation" | "project"; id: string };
export type KeyRequest = {
  action: "add" | "rotate" | "validate" | "revoke";
  requestId: string;
  expected: string;
  key?: string;
};
type Outcome = "added" | "rotated" | "validated" | "revoked" | "pending" | "stale" | "invalid" | "unavailable";
export type KeyView = {
  status: "empty" | "active" | "exhausted" | "held" | "withdrawn" | "revoked" | "unavailable";
  version?: string;
  result?: { requestId: string; status: Outcome };
};
export type InferenceVault = {
  status(actor: string, requestId?: string): Promise<KeyView>;
  manage(actor: string, input: unknown, authorised?: () => boolean): Promise<KeyView>;
  metadata(owner: InferenceOwner): Promise<KeyView>;
  resolve(owner: InferenceOwner, version: string): Promise<string | undefined>;
  exhaust(owner: InferenceOwner, version: string): Promise<void>;
};

export const keyRequestId = (s: unknown): s is string => typeof s === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
const digest = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const apiKey = (s: unknown): s is string => typeof s === "string" && /^sk-ant-api03-[A-Za-z0-9_-]{16,480}$/.test(s);
const personal = (actor: string): InferenceOwner => ({ kind: "personal", id: actor.toLowerCase() });

export function sharedSecretName(owner: InferenceOwner) {
  requireVault(owner.kind !== "personal");
  return secretName(owner);
}

export function validKeyRequest(input: unknown): input is KeyRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const { action, requestId, expected, key } = input as KeyRequest;
  const writeKey = action === "add" || action === "rotate";
  return keyRequestId(requestId) && (expected === "new" || digest(expected)) &&
    (writeKey ? apiKey(key) : action === "validate" || action === "revoke") &&
    Object.keys(input).sort().join() === (writeKey ? "action,expected,key,requestId" : "action,expected,requestId");
}

type Intent = Omit<KeyRequest, "key">;
type RecordEntry = Intent & { status: Outcome; version?: string };
const privateDir = (path: string) => {
  const st = lstatSync(path);
  requireVault(st.isDirectory() && (process.platform === "win32" || st.uid === process.getuid!() && !(st.mode & 0o077)));
};

// One private append-only stream per owner. A sequence number claimed with wx
// serialises conflicting writes even if both requests read the same old version.
// A pending claim holds dispatch across a crash. No request body or key digest is persisted.
function journal(directory: string, owner: InferenceOwner) {
  requireVault(isAbsolute(directory));
  privateDir(directory);
  const scope = secretName(owner);
  const dir = join(directory, scope);
  const exists = !!lstatSync(dir, { throwIfNoEntry: false });
  if (exists) privateDir(dir);
  const entries: RecordEntry[] = [];
  const files = exists ? readdirSync(dir) : [];
  for (const file of files.filter(f => !/^(?:spent|withdrawn)-[a-f0-9]{64}$/.test(f)).sort()) {
    requireVault(file === String(entries.length + 1).padStart(10, "0") + ".json");
    const row = JSON.parse(regular(join(dir, file), 2048, true).data.toString());
    requireVault(row.scope === scope && keyRequestId(row.requestId) && (digest(row.expected) || row.expected === "new") &&
      ["add", "rotate", "validate", "revoke"].includes(row.action) &&
      ["pending", "added", "rotated", "revoked", "validated", "invalid", "unavailable"].includes(row.status) &&
      (["added", "rotated", "revoked"].includes(row.status) ? digest(row.version) : row.version === undefined));
    entries.push(row);
  }
  const persist = (file: string, body: object) => {
    if (!lstatSync(dir, { throwIfNoEntry: false })) {
      mkdirSync(dir, { mode: 0o700 });
      syncDirectory(directory);
    }
    privateDir(dir);
    writeFileSync(join(dir, file), JSON.stringify({ scope, at: new Date().toISOString(), ...body }),
      { mode: 0o600, flag: "wx", flush: true });
    syncDirectory(dir);
  };
  const spent = (version: string) => !!lstatSync(join(dir, "spent-" + version), { throwIfNoEntry: false });
  const withdrawn = (version: string) => !!lstatSync(join(dir, "withdrawn-" + version), { throwIfNoEntry: false });
  return {
    withdrawn,
    withdraw(version: string, requestId: string) {
      requireVault(digest(version));
      if (!withdrawn(version)) persist("withdrawn-" + version, { status: "withdrawn", requestId, version });
    },
    head: () => entries.findLast(row => row.version),
    pending: () => entries.at(-1)?.status === "pending" ? entries.at(-1) : undefined,
    result: (id: string) => entries.findLast(row => row.requestId === id),
    marker: ({ action, requestId, expected }: Intent) => fingerprint([scope, action, requestId, expected]),
    append({ action, requestId, expected }: Intent, status: Outcome, version?: string) {
      const row = { action, requestId, expected, status, version };
      persist(String(entries.length + 1).padStart(10, "0") + ".json", row);
      entries.push(row);
    },
    spent,
    exhaust(version: string) {
      requireVault(digest(version));
      if (!spent(version)) persist("spent-" + version, { status: "exhausted", version });
    },
  };
}

function inspect(log: ReturnType<typeof journal>, owner: InferenceOwner, remote?: Remote): KeyView {
  if (owner.kind === "personal") {
    const pending = log.pending();
    if (pending) {
      // The mutation reply may have been lost, or the service may have restarted.
      // Only a matching applied operation (or observed deletion) can finish it.
      if (pending.action === "revoke" && !remote) log.append(pending, "revoked", log.marker(pending));
      else if (pending.action !== "revoke" && remote?.marker === log.marker(pending) && remote.version !== pending.expected)
        log.append(pending, pending.action === "add" ? "added" : "rotated", remote.version);
      else return { status: "held" };
    }
    const head = log.head();
    if (head?.status === "revoked" && !remote) return { status: "revoked", version: head.version };
    if (head || remote) {
      if (!remote || !head || remote.version !== head.version || remote.marker !== log.marker(head)) return { status: "held" };
    }
  }
  if (!remote) return { status: "empty" };
  if (log.withdrawn(remote.version)) return { status: "withdrawn", version: remote.version };
  return { status: log.spent(remote.version) ? "exhausted" : "active", version: remote.version };
}

export function inferenceVault(options: VaultOptions): InferenceVault {
  const history = (owner: InferenceOwner) => journal(options.directory, owner);

  async function metadata(owner: InferenceOwner, requestId?: string): Promise<KeyView> {
    try {
      const log = history(owner);
      const remote = await (await connect(options, owner)).read();
      const view = inspect(log, owner, remote);
      const row = requestId && log.result(requestId);
      return row ? { ...view, result: { requestId: row.requestId, status: row.status } } : view;
    } catch { return { status: "unavailable" }; }
  }

  return {
    metadata,
    status(actor, requestId) { return metadata(personal(actor), requestId); },
    async manage(actor, input, authorised = () => true) {
      if (!validKeyRequest(input)) {
        const requestId = (input as KeyRequest | null)?.requestId;
        return keyRequestId(requestId) ? { status: "held", result: { requestId, status: "invalid" } } : { status: "held" };
      }
      const { action, requestId, expected, key } = input;
      const reply = (view: KeyView, status: Outcome): KeyView => ({ ...view, result: { requestId, status } });
      try {
        const owner = personal(actor), log = history(owner);
        requireVault(authorised());
        // A withdrawal takes effect locally before the first network await.
        // A rejected DELETE must never restore a previously approved version.
        const head = log.head();
        if (action === "revoke" && head?.version === expected && head.status !== "revoked" && !log.result(requestId))
          log.withdraw(expected, requestId);
        const session = await connect(options, owner);
        const current = await session.read();
        // A delayed metadata read cannot extend the signed-in user's grant.
        requireVault(authorised());
        const view = inspect(log, owner, current);
        const prior = log.result(requestId);
        if (prior) return reply(view, prior.action === action && prior.expected === expected ? prior.status : "stale");
        const adding = view.status === "empty" || view.status === "revoked";
        if (view.status === "held" || view.status === "withdrawn" && action !== "revoke" ||
            expected !== (view.version ?? "new") || adding !== (action === "add"))
          return reply(view, "stale");
        if (action === "validate") {
          // Local format and current resource identity only. Never probe a provider or consume allowance.
          const stored = await session.read(true);
          const result = stored?.version === expected && apiKey(stored.key) ? "validated" : "invalid";
          log.append(input, result);
          return reply(view, result);
        }
        log.append(input, "pending");
        let rejected = false;
        try { rejected = await session.change(action, log.marker(input), key) === "rejected"; }
        catch { /* Ambiguous delivery. Verify using the operation marker, never resend a PATCH. */ }
        if (rejected) log.append(input, "unavailable");
        return await metadata(owner, requestId);
      } catch { return reply({ status: "unavailable" }, "unavailable"); }
    },
    async resolve(owner, version) {
      try {
        if (!digest(version)) return;
        const session = await connect(options, owner);
        const available = (remote?: Remote) => remote?.version === version &&
          inspect(history(owner), owner, remote).status === "active";
        if (!available(await session.read())) return;
        // Check the full response and reread the local hold after the network round trip.
        const remote = await session.read(true);
        if (available(remote) && apiKey(remote?.key)) return remote.key;
      } catch { /* No raw errors or fallback. */ }
    },
    async exhaust(owner, version) {
      try { history(owner).exhaust(version); }
      catch { throw new Error("Unable to persist inference hold"); }
    },
  };
}

export function installedInferenceVault(): InferenceVault {
  try {
    privateDir("/etc/software-factory/inference");
    const infisical = JSON.parse(regular("/etc/software-factory/inference/infisical.json", 4096, true).data.toString());
    return inferenceVault({ directory: "/var/lib/software-factory-inference", infisical });
  } catch { throw new Error("Inference credential configuration unavailable"); }
}

if (import.meta.main) {
  try {
    const [action, kind, id, ...extra] = process.argv.slice(2);
    requireVault(!extra.length && (kind === "organisation" || kind === "project") &&
      (action === "--name" || action === "--status"));
    const owner: InferenceOwner = { kind, id };
    const name = sharedSecretName(owner);
    console.log(action === "--name" ? name : JSON.stringify(await installedInferenceVault().metadata(owner)));
  } catch {
    console.error("Expected --name or --status, then organisation or project and a configured account ID");
    process.exitCode = 1;
  }
}
