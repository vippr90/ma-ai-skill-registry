import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

const KEY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;

function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new TypeError("Attestation payload must contain only JSON-safe values");
}

function validDate(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function payloadFor({ keyId, skillId, version, packageDigest, manifestDigest, issuedAt }) {
  if (typeof keyId !== "string" || !KEY_ID_RE.test(keyId)) throw new TypeError("Invalid attestation keyId");
  if (typeof skillId !== "string" || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(skillId)) {
    throw new TypeError("Invalid attested Skill ID");
  }
  if (typeof version !== "string" || !version.trim()) throw new TypeError("Attested version is required");
  if (!DIGEST_RE.test(packageDigest ?? "") || !DIGEST_RE.test(manifestDigest ?? "")) {
    throw new TypeError("Valid packageDigest and manifestDigest are required");
  }
  if (!validDate(issuedAt)) throw new TypeError("A valid issuedAt timestamp is required");
  return { keyId, skillId, version, packageDigest, manifestDigest, issuedAt };
}

/** Create a publisher-signed Ed25519 attestation for one exact Skill artifact. */
export function createSkillAttestation({
  keyId,
  privateKey,
  skillId,
  version,
  packageDigest,
  manifestDigest,
  issuedAt = new Date().toISOString()
} = {}) {
  if (typeof keyId !== "string" || !KEY_ID_RE.test(keyId)) throw new TypeError("Invalid signing keyId");
  if (!privateKey) throw new TypeError("A publisher privateKey is required");
  const payload = payloadFor({ keyId, skillId, version, packageDigest, manifestDigest, issuedAt });
  const signingKey = privateKey?.type === "private" ? privateKey : createPrivateKey(privateKey);
  if (signingKey.asymmetricKeyType !== "ed25519") throw new TypeError("Only Ed25519 private keys are supported");
  const signature = sign(null, Buffer.from(canonicalJson(payload)), signingKey).toString("base64");
  return Object.freeze({
    schemaVersion: 1,
    algorithm: "Ed25519",
    keyId,
    payload,
    signature
  });
}

/** Verify a signed attestation against a trusted public key and expected artifact identity. */
export function verifySkillAttestation(attestation, {
  publicKey,
  expectedSkillId,
  expectedVersion,
  expectedPackageDigest,
  expectedManifestDigest
} = {}) {
  try {
    if (!attestation || attestation.schemaVersion !== 1 || attestation.algorithm !== "Ed25519") {
      return { valid: false, reason: "Unsupported attestation schema or algorithm" };
    }
    if (typeof attestation.keyId !== "string" || !KEY_ID_RE.test(attestation.keyId)) {
      return { valid: false, reason: "Invalid attestation keyId" };
    }
    if (typeof attestation.signature !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(attestation.signature)) {
      return { valid: false, reason: "Invalid signature encoding" };
    }
    const payload = payloadFor(attestation.payload ?? {});
    if (payload.keyId !== attestation.keyId) return { valid: false, reason: "Signed keyId does not match attestation keyId" };
    if (expectedSkillId !== undefined && payload.skillId !== expectedSkillId) {
      return { valid: false, reason: "Attested Skill ID does not match installed manifest" };
    }
    if (expectedVersion !== undefined && payload.version !== expectedVersion) {
      return { valid: false, reason: "Attested version does not match installed manifest" };
    }
    if (expectedPackageDigest !== undefined && payload.packageDigest !== expectedPackageDigest) {
      return { valid: false, reason: "Attested package digest does not match installed bytes" };
    }
    if (expectedManifestDigest !== undefined && payload.manifestDigest !== expectedManifestDigest) {
      return { valid: false, reason: "Attested manifest digest does not match installed manifest" };
    }
    const key = publicKey?.type === "public" ? publicKey : createPublicKey(publicKey);
    if (key.asymmetricKeyType !== "ed25519") return { valid: false, reason: "Trusted key is not Ed25519" };
    const signature = Buffer.from(attestation.signature, "base64");
    const valid = verify(null, Buffer.from(canonicalJson(payload)), key, signature);
    return valid
      ? { valid: true, keyId: attestation.keyId, algorithm: "Ed25519", payload }
      : { valid: false, reason: "Signature verification failed" };
  } catch (error) {
    return { valid: false, reason: error.message };
  }
}

/** Application-owned allowlist of publisher public keys. */
export class TrustStore {
  #keys = new Map();

  addKey({ keyId, publicKey } = {}) {
    if (typeof keyId !== "string" || !KEY_ID_RE.test(keyId)) throw new TypeError("Invalid trusted keyId");
    if (!publicKey) throw new TypeError("A trusted publicKey is required");
    if (this.#keys.has(keyId)) throw new Error(`Trusted key already exists: ${keyId}`);
    const key = publicKey?.type === "public" ? publicKey : createPublicKey(publicKey);
    if (key.asymmetricKeyType !== "ed25519") throw new TypeError("Only Ed25519 public keys are supported");
    this.#keys.set(keyId, key);
    return this;
  }

  hasKey(keyId) {
    return this.#keys.has(keyId);
  }

  verify(attestation, expected = {}) {
    const publicKey = this.#keys.get(attestation?.keyId);
    if (!publicKey) return { valid: false, reason: "Attestation key is not trusted" };
    return verifySkillAttestation(attestation, { ...expected, publicKey });
  }

  listKeyIds() {
    return [...this.#keys.keys()].sort();
  }
}
