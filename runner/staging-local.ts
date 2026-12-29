// Recording provider. A run has one disposable resource below a private
// worker root. Its operation IDs and receipts outlive the installation.
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { regular } from "./archive-files.ts";
import { validRun } from "./rehearsal-record.ts";
import { fingerprint, syncDirectory } from "./security-action-storage.ts";
import { stagingSteps, type StagingCommand, type StagingObservation, type StagingProvider,
  type StagingReceipt, type StagingStep } from "./staging-contract.ts";
import { localOperation } from "./staging-local-host.ts";
import { hash, integer, validProfile } from "./staging-profile.ts";
import { legacyImages, supervisedImages } from "./supervised-compatibility.ts";
import { imageFixture } from "./supervised-compatibility-fixture.ts";

const exists = (path:string) => !!lstatSync(path,{throwIfNoEntry:false});
const read = (path:string) => JSON.parse(regular(path,65536,true).data.toString("utf8"));
function write(path:string, value:unknown) {
  writeFileSync(path,JSON.stringify(value),{flag:"wx",mode:0o600,flush:true});
  syncDirectory(dirname(path));
}
function privateRoot(path:string) {
  const stat = lstatSync(path);
  return stat.isDirectory() && realpathSync.native(path) === path &&
    (process.platform === "win32" || stat.uid === process.getuid!() && !(stat.mode & 0o077));
}
function isolated(path:string) {
  for (const name of readdirSync(path)) {
    const child = join(path,name), st = lstatSync(child);
    if (st.isDirectory()) isolated(child);
    else if (!st.isFile() || st.nlink !== 1) throw Error("Unexpected resource");
  }
}

function recorded(command:StagingCommand) {
  const {profile:p,run,owner,id,step} = command;
  return validProfile(p) && p.provider === "local" && hash(owner) && hash(id) && validRun(run) &&
    stagingSteps.includes(step) && integer(command.expiresAt,1) && p.expiresAt <= 8640000000000000 &&
    !p.repo.toLowerCase().startsWith("legacy-demo/") &&
    legacyImages({reviewed:p.baseline,installed:imageFixture(p.baseline.runner.version).installed}) &&
    supervisedImages({reviewed:p.candidate,installed:imageFixture("v0.7.0").installed}) &&
    p.requiredCI.length === 1 && p.requiredCI[0] === "isolation";
}

export function stagingLocal(root:string):StagingProvider {
  if (resolve(root) !== root || dirname(root) === root || realpathSync.native(dirname(root)) !== dirname(root))
    throw Error("Invalid staging root");
  if (!exists(root)) mkdirSync(root,{mode:0o700});
  if (!privateRoot(root)) throw Error("Private staging root required");

  function operation(command:StagingCommand, submit:boolean):StagingObservation {
    const {profile,run,owner,id,step,expiresAt} = command;
    try {
      if (!privateRoot(root) || !recorded(command)) return "failed";
      const cleanup = ["fence","revoke","remove"].includes(step);
      const dir = join(root,run), host = join(dir,"instance");
      const binding = fingerprint(["local/v1",profile,run,owner]);
      // A copied marker from another slot or a replaced directory is not ours.
      const identity = (path:string) => {
        const {dev,ino} = lstatSync(path,{bigint:true});
        return fingerprint([binding,path === dir ? "record" : "instance",String(dev),String(ino)]);
      };
      const owns = (path:string) => privateRoot(path) && read(join(path,"binding")) === identity(path);
      const make = (path:string) => {
        mkdirSync(path,{mode:0o700});
        write(join(path,"binding"),identity(path));
        syncDirectory(dirname(path));
      };
      const intent = (name:StagingStep) => join(dir,name+".intent");
      const result = (name:StagingStep) => join(dir,name+".json");
      const receipt = (name:StagingStep):StagingReceipt => {
        const row = read(result(name));
        const {reference,...data} = row;
        if (data.step !== name || data.owner !== owner || read(intent(name)) !== data.id ||
            reference !== fingerprint([binding,data])) throw Error("Damaged operation");
        return row;
      };
      if (!exists(dir)) {
        if (step !== "preflight" && step !== "fence") return "uncertain";
        if (!submit) return "absent";
        if (expiresAt <= Date.now() || !cleanup && profile.expiresAt <= Date.now()) return "failed";
        make(dir);
      }
      if (!owns(dir) || exists(host) && !owns(host)) return "foreign";
      if (exists(result(step))) {
        const previous = receipt(step);
        return previous.id === id ? previous : "foreign";
      }
      if (exists(intent(step))) return read(intent(step)) === id ? "uncertain" : "foreign";
      if (step !== "preflight" && step !== "fence") receipt(stagingSteps[stagingSteps.indexOf(step)-1]);
      if (!cleanup && exists(intent("fence"))) return "failed";
      if (!submit) return "absent";
      if (expiresAt <= Date.now() || !cleanup && profile.expiresAt <= Date.now()) return "failed";
      // A started operation without a durable result may never be issued
      // again. Only the separately authorised containment path can continue.
      write(intent(step),id);
      let facts:Partial<StagingReceipt>;
      if (step === "preflight") {
        const {bsize,bavail} = statfsSync(root);
        const storageMiB = Math.floor(bsize*bavail/1048576);
        if (storageMiB < profile.storageMiB) return "failed";
        facts = {images:imageFixture(profile.baseline.runner.version).installed,
          preflight:{target:profile.target,boundary:"offline",credential:"recording",isolated:true,
            allowed:true,clockSkewMs:0,storageMiB,recovery:true,estimatedCents:0,ci:["isolation"],
            commit:imageFixture("v0.7.0").installed.runner.commit}};
      } else if (cleanup) {
        if (step === "fence") facts = {fenced:true};
        else if (step === "revoke") {
          const key = join(host,"temporary");
          if (exists(key)) {
            regular(key,65536,true);
            unlinkSync(key);
            syncDirectory(host);
          }
          facts = {revoked:!exists(key)};
        } else {
          if (exists(host)) {
            if (!receipt("fence").fenced || !receipt("revoke").revoked || exists(join(host,"temporary"))) return "failed";
            // Never follow a redirected installation or a nested link.
            isolated(host);
            if (!owns(host)) return "foreign";
            rmSync(host,{recursive:true});
            syncDirectory(dir);
          }
          facts = {removed:!exists(host)};
        }
      } else {
        if (step === "provision") make(host);
        if (!exists(host) || !owns(host)) return "foreign";
        isolated(host);
        facts = localOperation(host,command,step === "restore" ? receipt("backup").backup : undefined);
      }
      const data = {owner,id,step,at:Date.now(),costCents:0,...facts};
      write(result(step),{...data,reference:fingerprint([binding,data])});
      return receipt(step);
    } catch { return "uncertain"; }
  }
  return {kind:"local",inspect:async command => operation(command,false),apply:async command => operation(command,true)};
}
