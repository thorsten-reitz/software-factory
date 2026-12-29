// Synthetic inventories only. These fingerprints cannot attest a staging install.
import { fingerprint } from "./security-action-storage.ts";
import { legacyCommit, type SupervisedImages } from "./supervised-compatibility.ts";

export function imageFixture(version = "v0.7.0"): SupervisedImages {
  const commit = legacyCommit(version) ?? fingerprint(["fixture", version]).slice(0, 40);
  const component = (role: string) => ({ version, commit, protocol: "1", digest: "sha256:" + fingerprint([commit, role]) });
  const reviewed = { runner: component("runner"), admin: component("admin"), job: component("job") };
  return { reviewed, installed: structuredClone(reviewed) };
}
