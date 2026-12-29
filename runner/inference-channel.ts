// Private dispatch path between the two installed units. No HTTP route,
// user-supplied socket address, Infisical path, prompt or source content.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createConnection, createServer, type Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import { regular } from "./archive-files.ts";
import type { Config } from "./config.ts";
import { readAccounts, resolveAccount, type AccountScope, type AccountSubmission } from "./inference-accounts.ts";
import type { InferenceVault } from "./inference-vault.ts";

export const accountsFile = "/etc/software-factory/assistant/inference-accounts.json";
const socketPath = "/run/software-factory-inference/dispatch.sock";
export type DispatchGrant = { id: string; scope: AccountScope; submission: AccountSubmission };
type Channel = { path?: string; credentials?: string };
type Request = DispatchGrant & { action: "resolve" | "exhaust"; nonce: string };

function authenticator(directory = process.env.CREDENTIALS_DIRECTORY) {
  if (!directory || !isAbsolute(directory)) throw Error("Channel unavailable");
  const secret = regular(join(directory, "inference-channel"), 512, true).data;
  if (secret.length < 32) throw Error("Channel unavailable");
  const sign = (...args: unknown[]) => createHmac("sha256", secret)
    .update(JSON.stringify(["inference-ipc/v1", ...args])).digest("hex");
  function verify(proof: string, ...args: unknown[]) {
    return typeof proof === "string" && /^[a-f0-9]{64}$/.test(proof) &&
      timingSafeEqual(Buffer.from(proof), Buffer.from(sign(...args)));
  }
  return { sign, verify };
}

const nonce = () => randomBytes(32).toString("hex");
function read(socket: Socket, limit: number, receive: (message: any) => void) {
  let data = Buffer.alloc(0);
  function chunk(bytes: Buffer) {
    if (data.length + bytes.length > limit) return socket.destroy();
    data = Buffer.concat([data, bytes]);
    if (data.at(-1) !== 10) return;
    socket.off("data", chunk);
    try { receive(JSON.parse(data.toString("utf8"))); } catch { socket.destroy(); }
  }
  socket.on("data", chunk);
}

// Require a fresh proof from the assistant for every connection. Only this
// service may fetch a secret. Re-evaluate the scoped reference after the
// external read, including any change to project membership in the meantime.
export async function serveInferenceChannel(load: () => Config, vault: Pick<InferenceVault, "resolve" | "exhaust">,
    options: Channel & { file?: string; now?: () => number } = {}) {
  const auth = authenticator(options.credentials);
  const server = createServer(socket => {
    const timer = setTimeout(() => socket.destroy(), 12000);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => clearTimeout(timer));
    const challenge = nonce();
    async function reply(request: Request) {
      const { action, scope, submission, id } = request;
      // No unattended dispatch adapter is installed on this channel.
      if (scope.provider !== "anthropic" || scope.job || !["resolve", "exhaust"].includes(action)) return;
      const check = () => resolveAccount(load(), readAccounts(options.file ?? accountsFile),
        scope, id, submission, (options.now ?? Date.now)());
      const grant = check();
      if (!grant) return;
      if (action === "exhaust") {
        await vault.exhaust(grant.owner, grant.version);
        return true;
      }
      const key = await vault.resolve(grant.owner, grant.version);
      if (key && check()?.reference === grant.reference) return key;
    }
    read(socket, 16384, ({ proof, request }) => {
      if (!auth.verify(proof, "request", challenge, request)) return socket.destroy();
      void reply(request).then(result => {
        if (!result || socket.destroyed) return socket.destroy();
        socket.end(JSON.stringify({ result, proof: auth.sign("response", challenge, request, result) }) + "\n");
      }).catch(() => socket.destroy());
    });
    socket.write(JSON.stringify(challenge) + "\n");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ path: options.path ?? socketPath, exclusive: true }, resolve);
  });
  return () => { server.close(); };
}

export async function inferenceChannel(grant: DispatchGrant, action: Request["action"], signal: AbortSignal,
    options: Channel = {}) {
  if (signal.aborted) return;
  try {
    const auth = authenticator(options.credentials);
    const request: Request = { ...grant, action, nonce: nonce() };
    return await new Promise<string | true | undefined>(resolve => {
      const socket = createConnection(options.path ?? socketPath);
      const timer = setTimeout(stop, 12000);
      function stop() { socket.destroy(); }
      signal.addEventListener("abort", stop, { once: true });
      socket.once("error", stop);
      socket.once("close", () => {
        signal.removeEventListener("abort", stop);
        clearTimeout(timer);
        resolve(undefined);
      });
      read(socket, 80, challenge => {
        if (typeof challenge !== "string" || !/^[a-f0-9]{64}$/.test(challenge)) return stop();
        read(socket, 1024, ({ result, proof }) => {
          if (!signal.aborted && auth.verify(proof, "response", challenge, request, result) &&
              (action === "resolve" ? typeof result === "string" : result === true)) resolve(result);
          stop();
        });
        socket.write(JSON.stringify({ request, proof: auth.sign("request", challenge, request) }) + "\n");
      });
    });
  } catch { return; }
}
