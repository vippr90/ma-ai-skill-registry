import { validateManifest } from "./manifest.js";
import { evaluateSkillFiles } from "./evaluator-core.js";
import { evaluateSkillQuality } from "./quality.js";

const ID_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const MAX_FILES = 500, MAX_FILE_BYTES = 1024 * 1024, MAX_TOTAL_BYTES = 5 * 1024 * 1024;
function safePath(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") || value.includes(String.fromCharCode(0))) return false;
  return value.replaceAll("\\", "/").split("/").every(part => part && part !== "." && part !== "..");
}
function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") return new TextEncoder().encode(value);
  throw new TypeError("Skill file content must be text or Uint8Array");
}
async function digestFiles(files) {
  const chunks = [];
  let size = 0;
  for (const file of [...files].sort((a,b) => a.path.localeCompare(b.path))) {
    const name = new TextEncoder().encode(file.path), separator = new Uint8Array([0]);
    chunks.push(name, separator, file.content, separator);
    size += name.length + file.content.length + 2;
  }
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
  const hash = await crypto.subtle.digest("SHA-256", joined);
  return [...new Uint8Array(hash)].map(v => v.toString(16).padStart(2, "0")).join("");
}
const jsonBytes = value => new TextEncoder().encode(JSON.stringify(value, null, 2) + String.fromCharCode(10));
const decode = bytes => JSON.parse(new TextDecoder().decode(bytes));

/** Object-storage registry. Objects are immutable and digest-addressed; descriptor is the commit marker. */
export class CloudSkillRegistry {
  constructor(storage, { runtimeVersion } = {}) {
    if (!storage || !["get","put","list","delete","deletePrefix"].every(name => typeof storage[name] === "function")) {
      throw new TypeError("A compatible object storage adapter is required");
    }
    this.storage = storage;
    this.runtimeVersion = runtimeVersion;
  }
  #descriptorKey(id) { return "registry/skills/" + id + ".json"; }
  #packagePrefix(id, digest) { return "skills/" + id + "/" + digest + "/"; }
  async #descriptor(id) {
    const bytes = await this.storage.get(this.#descriptorKey(id));
    return bytes ? decode(bytes) : null;
  }
  async #packageFiles(id, digest) {
    const prefix = this.#packagePrefix(id, digest), keys = await this.storage.list(prefix), files = [];
    for (const key of keys) {
      const bytes = await this.storage.get(key);
      if (!bytes) throw new Error("Skill package object disappeared during read: " + key);
      files.push({ path: key.slice(prefix.length), content: bytes });
    }
    return files;
  }
  async install({ manifest, files } = {}) {
    const check = validateManifest(manifest, { runtimeVersion: this.runtimeVersion });
    if (!check.valid) throw new Error("Invalid skill manifest: " + check.errors.join("; "));
    if (await this.#descriptor(manifest.id)) throw new Error("Skill already installed: " + manifest.id);
    if (!files || typeof files !== "object" || Array.isArray(files)) throw new TypeError("Skill files must be a path-to-content object");
    const entries = Object.entries(files);
    if (entries.length + 1 > MAX_FILES) throw new Error("Skill exceeds file limit (" + MAX_FILES + ")");
    const normalized = entries.map(([path, content]) => {
      const name = path.replaceAll("\\", "/");
      if (!safePath(name) || name === "skill.json") throw new Error("Invalid or reserved Skill file path: " + path);
      const bytes = asBytes(content);
      if (bytes.length > MAX_FILE_BYTES) throw new Error("Skill file size limit exceeded: " + name);
      return { path: name, content: bytes };
    });
    normalized.push({ path: "skill.json", content: jsonBytes(manifest) });
    if (new Set(normalized.map(f => f.path)).size !== normalized.length) throw new Error("Duplicate Skill file paths are not allowed");
    if (normalized.reduce((sum,f) => sum + f.content.length, 0) > MAX_TOTAL_BYTES) throw new Error("Skill total size limit exceeded");
    const entryFile = normalized.find(f => f.path === manifest.entry);
    if (!entryFile) throw new Error("Manifest entry file is missing");
    let entryContent;
    try { entryContent = new TextDecoder("utf-8", { fatal: true }).decode(entryFile.content); }
    catch { throw new Error("Skill entry must be valid UTF-8 text"); }
    const evaluation = await evaluateSkillFiles(normalized);
    const quality = evaluateSkillQuality({ manifest, entryContent });
    const digest = await digestFiles(normalized);
    const prefix = this.#packagePrefix(manifest.id, digest);
    try {
      for (const file of normalized) await this.storage.put(prefix + file.path, file.content, { digest });
      const descriptor = {
        schemaVersion: 1, id: manifest.id, version: manifest.version, manifest, digest,
        enabled: false, trustedAt: null, installedAt: new Date().toISOString(),
        evaluation: { verdict: evaluation.verdict, score: evaluation.score },
        quality: { verdict: quality.verdict, score: quality.score }
      };
      await this.storage.put(this.#descriptorKey(manifest.id), jsonBytes(descriptor));
      return { id: manifest.id, version: manifest.version, digest, enabled: false, evaluation, quality };
    } catch (error) {
      await this.storage.deletePrefix(prefix).catch(() => {});
      throw error;
    }
  }
  async list() {
    const keys = await this.storage.list("registry/skills/"), result = [];
    for (const key of keys.filter(k => k.endsWith(".json"))) {
      const bytes = await this.storage.get(key);
      if (bytes) result.push(decode(bytes));
    }
    return result.sort((a,b) => a.id.localeCompare(b.id));
  }
  async get(id) {
    if (!ID_RE.test(id)) throw new Error("Invalid skill ID");
    return this.#descriptor(id);
  }
  async verify(id) {
    const item = await this.get(id);
    if (!item) throw new Error("Skill not installed: " + id);
    const actual = await digestFiles(await this.#packageFiles(id, item.digest));
    return { valid: actual === item.digest, expected: item.digest, actual };
  }
  async evaluate(id) {
    const item = await this.get(id);
    if (!item) throw new Error("Skill not installed: " + id);
    return evaluateSkillFiles(await this.#packageFiles(id, item.digest));
  }
  async loadEnabled(id, { maxEntryBytes = 8192 } = {}) {
    const item = await this.get(id);
    if (!item) throw new Error("Skill not installed: " + id);
    if (item.enabled !== true || typeof item.trustedAt !== "string" || !item.trustedAt) {
      throw new Error("Skill is not explicitly trusted and enabled: " + id);
    }
    const integrity = await this.verify(id);
    if (!integrity.valid) throw new Error("Skill integrity verification failed: " + id);
    const evaluation = await this.evaluate(id);
    if (evaluation.verdict === "blocked") throw new Error("Skill is blocked by static evaluation: " + id);
    const files = await this.#packageFiles(id, item.digest);
    const manifestFile = files.find(file => file.path === "skill.json");
    if (!manifestFile) throw new Error("Skill package manifest is missing: " + id);
    const packageManifest = decode(manifestFile.content);
    const manifestCheck = validateManifest(packageManifest, { runtimeVersion: this.runtimeVersion });
    if (!manifestCheck.valid || packageManifest.id !== item.id || packageManifest.version !== item.version) {
      throw new Error("Skill package manifest does not match its trusted catalogue record: " + id);
    }
    const entry = files.find(file => file.path === packageManifest.entry);
    if (!entry) throw new Error("Skill entry file is missing: " + id);
    if (entry.content.byteLength > maxEntryBytes) throw new Error("Skill entry exceeds runtime context limit: " + id);
    let content;
    try { content = new TextDecoder("utf-8", { fatal: true }).decode(entry.content); }
    catch { throw new Error("Skill entry must be valid UTF-8 text: " + id); }
    const quality = evaluateSkillQuality({ manifest: packageManifest, entryContent: content });
    return Object.freeze({
      id, version: item.version, digest: integrity.actual,
      evaluation: evaluation.verdict, quality, content,
      enabled: true, trusted: true,
      capabilities: Object.freeze([...packageManifest.capabilities]),
      permissions: Object.freeze([...packageManifest.permissions])
    });
  }
  async enable(id, { trust = false, expectedDigest, acceptFindings = false } = {}) {
    if (trust !== true) throw new Error("Explicit trust confirmation is required");
    if (typeof expectedDigest !== "string" || !/^[a-f0-9]{64}$/.test(expectedDigest)) throw new Error("A reviewed SHA-256 expectedDigest is required");
    const item = await this.get(id);
    if (!item) throw new Error("Skill not installed: " + id);
    const integrity = await this.verify(id);
    if (!integrity.valid || integrity.actual !== expectedDigest) throw new Error("Integrity verification failed; refusing to enable");
    const evaluation = await this.evaluate(id);
    if (evaluation.verdict === "blocked") throw new Error("Static evaluation blocked this Skill");
    if (evaluation.verdict === "review-required" && acceptFindings !== true) throw new Error("Static evaluation requires human review");
    await this.storage.put(this.#descriptorKey(id), jsonBytes({ ...item, enabled: true, trustedAt: new Date().toISOString() }));
    return { id, enabled: true, digest: integrity.actual, evaluation };
  }
  async disable(id) {
    const item = await this.get(id);
    if (!item) throw new Error("Skill not installed: " + id);
    await this.storage.put(this.#descriptorKey(id), jsonBytes({ ...item, enabled: false, trustedAt: null }));
    return { id, enabled: false };
  }
  async remove(id) {
    if (!ID_RE.test(id)) throw new Error("Invalid skill ID");
    if (!await this.get(id)) return false;
    await this.storage.delete(this.#descriptorKey(id));
    await this.storage.deletePrefix("skills/" + id + "/");
    return true;
  }
}
