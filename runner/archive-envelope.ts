// Host only. A recovery public key encrypts, an independent factory key signs.
// Authenticate the exact bytes before parsing any archive-controlled metadata.
import { constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  privateDecrypt, publicEncrypt, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";

export const maxPlain = 128 * 1024 * 1024;
export const maxArchive = maxPlain + 1024 * 1024;
const magic = Buffer.from("SFARCH01");
const prefix = magic.length + 32 + 32;
const rsa = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };

/** Stops with a reason written in this repository, never output of a subprocess, a parser or a remote service. The CLIs show it. */
export class Refusal extends Error {}
export function requireValid(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Refusal(reason);
}
function fingerprint(key: KeyObject) {
  const pub = key.type === "public" ? key : createPublicKey(key);
  return createHash("sha256").update(pub.export({ type: "spki", format: "der" })).digest();
}
function wrappedSize(key: KeyObject) {
  const bits = key.asymmetricKeyDetails?.modulusLength;
  requireValid(key.asymmetricKeyType === "rsa" && bits && [3072, 4096].includes(bits), "Expected RSA-3072 or RSA-4096");
  return bits / 8;
}
export type SealKeys = { recipient: Buffer; signing: Buffer };
export type OpenKeys = { identity: Buffer; verifier: Buffer };

export function seal(value: unknown, keys: SealKeys) {
  const plain = Buffer.from(JSON.stringify(value));
  requireValid(plain.length <= maxPlain, "Archive exceeds size limit");
  const recipient = createPublicKey(keys.recipient), signer = createPrivateKey(keys.signing);
  wrappedSize(recipient);
  requireValid(signer.asymmetricKeyType === "ed25519", "Expected Ed25519 signing key");
  const key = randomBytes(32), iv = randomBytes(12);
  const header = Buffer.concat([magic, fingerprint(recipient), fingerprint(signer),
    publicEncrypt({ ...rsa, key: recipient }, key), iv]);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(header);
  const body = Buffer.concat([header, cipher.update(gzipSync(plain)), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([body, sign(null, body, signer)]);
}

export function openEnvelope(data: Buffer, keys: OpenKeys): unknown {
  const identity = createPrivateKey(keys.identity), verifier = createPublicKey(keys.verifier);
  const ivAt = prefix + wrappedSize(identity), start = ivAt + 12;
  requireValid(data.length > start + 80 && data.length <= maxArchive && data.subarray(0, magic.length).equals(magic),
    "Invalid or unsupported archive");
  const body = data.subarray(0, -64);
  requireValid(verifier.asymmetricKeyType === "ed25519" && verify(null, body, verifier, data.subarray(-64)), "Invalid archive signature");
  requireValid(body.subarray(magic.length, prefix).equals(Buffer.concat([fingerprint(identity), fingerprint(verifier)])),
    "Wrong recovery key ID");
  const key = privateDecrypt({ ...rsa, key: identity }, body.subarray(prefix, ivAt));
  const decipher = createDecipheriv("aes-256-gcm", key, body.subarray(ivAt, start));
  decipher.setAAD(body.subarray(0, start));
  decipher.setAuthTag(body.subarray(-16));
  const compressed = Buffer.concat([decipher.update(body.subarray(start, -16)), decipher.final()]);
  const plain = gunzipSync(compressed, { maxOutputLength: maxPlain });
  requireValid(plain.length <= maxPlain, "Archive exceeds size limit");
  return JSON.parse(plain.toString("utf8"));
}
