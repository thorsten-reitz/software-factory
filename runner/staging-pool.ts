// Installed only on the independent controller. The pool and its read-only
// observer use separate local sockets. Neither endpoint can be supplied by
// a workspace request, a command, a profile, the environment or a redirect.
import { lstatSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { regular } from "./archive-files.ts";
import { observedPool, type PoolRequest } from "./staging-pool-operations.ts";

const registry = "/etc/software-factory-staging";
const runtime = "/run/software-factory-staging";

function trusted(path: string, kind: "socket" | "directory" | "file") {
  const st = lstatSync(path);
  if (process.platform !== "linux" || st.uid !== 0 || st.mode & (kind === "socket" ? 0o007 : 0o027) ||
      !(kind === "socket" ? st.isSocket() : kind === "file" ? st.isFile() : st.isDirectory()))
    throw Error("Staging pool unavailable");
}

// One frame per connection. Never stream arbitrary diagnostics into a run.
// The absolute deadline also bounds slow trickles and hung connections.
export function poolFrame(socket: Socket, request: PoolRequest): Promise<unknown> {
  return new Promise((resolve,reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    function fail() {
      clearTimeout(timeout);
      socket.destroy();
      reject(Error("Staging pool reply unavailable"));
    }
    const remaining = request.expiresAt - Date.now();
    const timeout = setTimeout(fail,Math.min(10000,remaining));
    socket.on("error",fail);
    socket.on("close",() => { if (!socket.readableEnded) fail(); });
    socket.on("data",(chunk: Buffer) => {
      size += chunk.length;
      if (size > 65536) return fail();
      chunks.push(chunk);
    });
    socket.on("end",() => {
      clearTimeout(timeout);
      try {
        const frame = new TextDecoder("utf8",{fatal:true}).decode(Buffer.concat(chunks));
        if (!frame.endsWith("\n") || frame.indexOf("\n") !== frame.length - 1 || request.expiresAt <= Date.now())
          return fail();
        resolve(JSON.parse(frame));
      } catch { fail(); }
    });
    socket.on("connect",() => {
      if (request.expiresAt <= Date.now()) return fail();
      socket.end(JSON.stringify(request) + "\n");
    });
  });
}

export function stagingPool() {
  return observedPool({
    approvals() {
      trusted(registry,"directory");
      const path = registry + "/pool.json";
      trusted(path,"file");
      return JSON.parse(regular(path,32768).data.toString("utf8"));
    },
    async exchange(request) {
      trusted(runtime,"directory");
      const path = runtime + (request.ifVersion ? "/pool.sock" : "/inspect.sock");
      trusted(path,"socket");
      return poolFrame(createConnection({path}),request);
    },
  });
}
