import assert from "node:assert/strict";
import { test } from "node:test";
import { digest } from "./security-manifest.ts";
import { sourceContent, underRoot, validQuery, validRoot, type SourceDocument } from "./workbench-source-content.ts";

const road = { kind: "file", path: "checks/roads/Endpunkte.md", mode: "100644" } as const;
const file = (body: string) => sourceContent({ ...road, bytes: Buffer.from(body) });
const denied = { message: "Source unavailable" };

test("#228 repository roots are literal directory boundaries, including the explicitly selected tree root", () => {
  assert.ok(underRoot(road.path, ""));
  assert.ok(underRoot(road.path, "checks"));
  assert.equal(underRoot("Prüfung/🛣.md", "Prüfung"), false);
  assert.ok(underRoot("Prüfung/Réseau routier.ts", "Prüfung"));
  assert.ok(underRoot("checks/a/points.md", "checks/a"));
  assert.equal(underRoot("checks/a/points.md", "checks/a/points.md"), false);
  assert.equal(underRoot("checks-extra/roads.md", "checks"), false);
  assert.equal(underRoot("Checks/roads.md", "checks"), false);
  assert.equal(underRoot("", ""), false);
  const names = ["../checks", "a/./b", "a/../b", "a//b", "a/", "/absolute", "~/private", "a\\b",
    "C:/outside", "blob:payload", "https://example.org", "a%2fb", "-flag", "a?b", "a#b", "a\nb",
    "a ", "a.", "aux.txt", "COM2", ".git/config", ".hidden", "docs/.env.test", "src/client-secret.json",
    "lib/credentials/main", "deploy/id_ed25519", "cert.PEM.bak", "privateKey", "a".repeat(241),
    "ä".repeat(121), "a/".repeat(16) + "file", "d/ｓecrets", "a\u202eb", "e\u0301", "a\0b"];
  for (const path of names) {
    assert.equal(validRoot(path), false, path);
    assert.equal(underRoot(path + "/file", path), false, path);
    assert.equal(underRoot(path, ""), false, path);
    assert.throws(() => sourceContent({ ...road, path, bytes: Buffer.from("OFF_SENTINEL") }), denied);
  }
});

test("#228 only regular Git blobs and exact issue numbers are eligible as text", () => {
  const bytes = Buffer.from("Two roads share an endpoint.");
  for (const mode of ["100644", "100755"]) assert.equal(sourceContent({ ...road, mode, bytes }).read(), bytes.toString());
  for (const mode of ["120000", "160000", "040000", "", "100644 "])
    assert.throws(() => sourceContent({ ...road, mode, bytes }), denied);
  assert.equal(sourceContent({ kind: "issue", number: 42, bytes }).read(), bytes.toString());
  for (const number of [-1, 0, 1.5, NaN, 2147483648])
    assert.throws(() => sourceContent({ kind: "issue", number, bytes }), denied);
  assert.throws(() => sourceContent({ kind: "link", number: 42, bytes } as unknown as SourceDocument), denied);
  for (const data of [Buffer.alloc(0), Buffer.from([0xc0, 0x80]), Buffer.from([0xe2, 0x82]),
      Buffer.from("OFF\0BINARY"), Buffer.from("OFF\u001b[31m"), Buffer.from("OFF\u202eprivate"), Buffer.alloc(262145, 65)])
    assert.throws(() => sourceContent({ ...road, bytes: data }), denied);
});

test("#228 exact line matches use UTF-8 offsets and preserve the bytes read for later citations", () => {
  const intro = "OFF 🛣️\r\n", line = "Prüfung\tRéseau: Straße Straße", end = "Straße";
  const original = intro + line + "\r\n" + end;
  const bytes = Buffer.from(original);
  const source = sourceContent({ ...road, bytes });
  bytes.fill(0);
  assert.equal(source.text, original);
  assert.equal(source.digest, digest(original));
  assert.equal(source.read(), original);
  const { matches, truncated } = source.search("Straße");
  assert.equal(truncated, false);
  assert.deepEqual(matches, [
    { start: Buffer.byteLength(intro), end: Buffer.byteLength(intro + line) },
    { start: Buffer.byteLength(intro + line + "\r\n"), end: Buffer.byteLength(original) },
  ]);
  assert.deepEqual(matches.map(m => source.read(m.start, m.end)), [line, end]);
  assert.equal(source.read(4, 8), "🛣");
  assert.equal(source.read(4, 11), "🛣️");
  for (const [start, end] of [[5, 8], [4, 7], [-1, 3], [3, 3], [4, 1], [0, 1000], [NaN, 1],
      [0, 1.2], [1, undefined], [undefined, 1]]) assert.throws(() => source.read(start, end), denied);
});

test("#228 search is literal and distinguishes complete absence from incomplete coverage", () => {
  const source = file("endpoint\rendpoint\nno route\r\nendpoint");
  for (const query of ["", " ", "\t", "road\ncheck", "query\0", "\ud800", "x".repeat(129), "ä".repeat(65)]) {
    assert.equal(validQuery(query), false);
    assert.throws(() => source.search(query), denied);
  }
  assert.ok(validQuery("ä".repeat(64)));
  for (const query of ["e.*t", "ENDPOINT", "network-wide connectivity"])
    assert.deepEqual(source.search(query), { matches: [], truncated: false });
  assert.equal(source.search("endpoint").matches.length, 3);
  assert.equal(file("point\n".repeat(8)).search("point").truncated, false);
  const many = file("point\n".repeat(9)).search("point");
  assert.equal(many.matches.length, 8);
  assert.equal(many.truncated, true);
  const large = file("a".repeat(1024) + "\n" + "b".repeat(1025) + "\n" + "a".repeat(1025) + "\na");
  assert.deepEqual(large.search("b"), { matches: [], truncated: true });
  const partial = large.search("a");
  assert.equal(partial.truncated, true);
  assert.deepEqual(partial.matches.map(m => large.read(m.start, m.end).length), [1024, 1]);
  const max = file("x".repeat(256 * 1024));
  assert.throws(() => max.read(), denied);
  assert.throws(() => max.read(0, 8193), denied);
  assert.equal(max.read(0, 8192).length, 8192);
  assert.deepEqual(max.search("x"), { matches: [], truncated: true });
  assert.deepEqual(max.search("y"), { matches: [], truncated: false });
});
