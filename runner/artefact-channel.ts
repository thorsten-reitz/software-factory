// One private lookup per connection. The producer, controller and observer
// have distinct sockets even if two registrations use the same identifier.
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import type { Attempt, PipelineReaders, Proof, Runtime } from "./artefact-contract.ts";
import { digest, hash, identifier } from "./artefact-policy.ts";
import { fingerprint } from "./security-action-storage.ts";

const root = "/run/software-factory-artefacts";
const protocol = "factory-artefact-reader/v1";
type Operation = "check" | "attempts" | "runtime";

function installed(path:string) {
  if (process.platform !== "linux") throw Error("Local receiver unavailable");
  const run = lstatSync("/run"), dir = lstatSync(root), socket = lstatSync(path);
  if (!run.isDirectory() || run.uid !== 0 || run.mode & 0o022 ||
      !dir.isDirectory() || dir.uid !== 0 || dir.mode & 0o027 ||
      !socket.isSocket() || socket.uid !== 0 || socket.mode & 0o007 || socket.nlink !== 1)
    throw Error("Local receiver unavailable");
  return createConnection({path});
}

function frame(socket:Socket, request:string, nonce:string, expiresAt:number):Promise<unknown> {
  return new Promise(resolve => {
    let bytes = 0;
    const chunks:Buffer[] = [];
    function finish(value?:unknown) {
      clearTimeout(timeout);
      socket.destroy();
      resolve(value);
    }
    const timeout = setTimeout(() => finish(),expiresAt - Date.now());
    socket.on("error",() => finish());
    socket.on("close",() => finish());
    socket.on("connect",() => {
      if (Date.now() >= expiresAt) return finish();
      socket.write(request);
    });
    socket.on("data",(chunk:Buffer) => {
      if ((bytes += chunk.length) > 256 * 1024) return finish();
      chunks.push(chunk);
    });
    socket.on("end",() => {
      try {
        const text = new TextDecoder("utf8",{ fatal:true }).decode(Buffer.concat(chunks));
        if (!text.endsWith("\n") || text.indexOf("\n") !== text.length - 1 || Date.now() >= expiresAt) return finish();
        const reply = JSON.parse(text);
        if (reply.protocol !== protocol || reply.nonce !== nonce || Object.keys(reply).length !== 3) return finish();
        finish(reply.value);
      } catch { finish(); }
    });
  });
}

// The caller supplies only a socket factory for isolated protocol tests.
// The installed collector always uses the fixed, protected Linux directory.
export function pipelineChannel(open:(path:string) => Socket):PipelineReaders {
  let deadline:number | undefined;
  async function read<T>(op:Operation, source:string, repoId:string, fields:Record<string,string>):Promise<T | undefined> {
    const now = Date.now();
    deadline ??= now + 10000;
    if (now >= deadline || !identifier(source) || typeof repoId !== "string" || !repoId || repoId.length > 256) return;
    const nonce = randomUUID(), expiresAt = Math.min(deadline,now + 2000);
    const path = root + "/" + fingerprint([op,source]) + ".sock";
    const request = JSON.stringify({ protocol,nonce,expiresAt,op,repoId,...fields }) + "\n";
    try {
      const value = await frame(open(path),request,nonce,expiresAt);
      if (!value || typeof value !== "object" || (op === "attempts" ? !Array.isArray(value) || value.length > 128 :
          Array.isArray(value))) return;
      // Reject a swapped response here too. The common observation reader
      // verifies the result, chronology and remaining fields before storage.
      const rows = Array.isArray(value) ? value : [value];
      const pins = Object.entries(op === "check" ? fields : { repoId,...fields });
      if (!rows.every(row => row && pins.every(([key,pin]) => row[key] === pin))) return;
      return value as T;
    } catch { return; }
  }
  return {
    async check(subject,{ repoId,digest:sha },{ kind,control,producer }) {
      if (!hash(subject) || !digest(sha) || !identifier(control) ||
          !["test","inventory","vulnerability","provenance","gate"].includes(kind)) return;
      return read<Proof>("check",producer,repoId,{ subject,digest:sha,kind,control,producer });
    },
    async attempts({ environment,target,controller },repoId,binding) {
      if (!hash(binding) || !identifier(target) || !["staging","production"].includes(environment)) return;
      return read<Attempt[]>("attempts",controller,repoId,{ binding,environment,target,controller });
    },
    async runtime({ environment,target,observer },repoId,binding) {
      if (!hash(binding) || !identifier(target) || !["staging","production"].includes(environment)) return;
      return read<Runtime>("runtime",observer,repoId,{ binding,environment,target,observer });
    },
  };
}

export function installedPipelineReaders():PipelineReaders {
  return pipelineChannel(installed);
}
