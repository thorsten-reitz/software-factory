// Software Factory – Runner: Screenshots lesender Läufe hochladen (#76)
//
// Eine Abnahme darf nicht pushen: Ihr Token kann den Inhalt des Repos nur lesen. factory-screenshot legt die Bilder dann
// unter /work/screenshots/upload/ ab und gibt schon den Link aus, unter dem sie liegen werden. Nach dem Lauf lädt der
// Runner sie mit seinem eigenen Token auf den Branch factory-assets, an genau diese Stelle.

import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { gh, log } from "./shell.ts";

export const ASSET_BRANCH = "factory-assets";
/** Name, den factory-screenshot vergibt: <Sekunden>-<slug>.png */
const FILE = /^[0-9]{9,12}-[a-z0-9-]{0,120}\.png$/;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_BYTES = 5_000_000;
const MAX_FILES = 30;

/** Liest eine abgelegte Datei, ohne Verweisen zu folgen (den Ordner schreibt der Container): nur ein PNG bis 5 MB */
function readPng(path: string): Buffer | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size <= PNG.length || st.size > MAX_BYTES) return null;
    const buf = readFileSync(fd);
    return buf.subarray(0, PNG.length).equals(PNG) ? buf : null;
  } catch { return null; }
  finally { closeSync(fd); }
}

/** Abgelegte Screenshots: Name wie von factory-screenshot vergeben, echte Ordner, höchstens 30 */
export function pendingScreenshots(dir: string): { name: string; data: Buffer }[] {
  const upload = join(dir, "screenshots", "upload");
  try {
    if (!lstatSync(join(dir, "screenshots")).isDirectory() || !lstatSync(upload).isDirectory()) return [];
  } catch { return []; }
  const out: { name: string; data: Buffer }[] = [];
  for (const name of readdirSync(upload).filter((n) => FILE.test(n)).sort().slice(0, MAX_FILES)) {
    const data = readPng(join(upload, name));
    if (data) out.push({ name, data });
  }
  return out;
}

export async function uploadScreenshots(repo: string, issue: number, dir: string, required = false) {
  const files = pendingScreenshots(dir);
  if (!files.length) return 0;
  try { await gh(["api", `repos/${repo}/branches/${ASSET_BRANCH}`]); }
  catch (e) {
    if (required && !/HTTP 404/.test(String(e))) throw e;
    const info = JSON.parse(await gh(["api", `repos/${repo}`]));
    const sha = (await gh(["api", `repos/${repo}/git/ref/heads/${info.default_branch}`, "--jq", ".object.sha"])).trim();
    await gh(["api", `repos/${repo}/git/refs`, "-f", `ref=refs/heads/${ASSET_BRANCH}`, "-f", `sha=${sha}`]);
  }
  let uploaded = 0;
  for (const { name, data } of files) {
    const body = JSON.stringify({ message: `Screenshot #${issue}: ${name}`, branch: ASSET_BRANCH, content: data.toString("base64") });
    const path = `repos/${repo}/contents/screenshots/issue-${issue}/${name}`;
    try {
      await gh(["api", "-X", "PUT", path, "--input", "-"], body);
      uploaded++;
    } catch (e) {
      if (required) {
        // A previous PUT may have succeeded. Never replace someone else's evidence
        // or discard the upload queue until every image is confirmed.
        const blob = createHash("sha1").update("blob " + data.length + "\0").update(data).digest("hex");
        if ((await gh(["api", path + "?ref=" + ASSET_BRANCH, "--jq", ".sha"])).trim() !== blob) throw e;
        uploaded++;
      } else log("screenshot:upload-error", { repo, issue, file: name, error: String(e).slice(0, 200) });
    }
  }
  rmSync(join(dir, "screenshots", "upload"), { recursive: true, force: true });
  log("screenshot:uploaded", { repo, issue, files: uploaded });
  return uploaded;
}
