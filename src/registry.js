import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { validateManifest } from "./manifest.js";
import { evaluateSkillDirectory } from "./evaluator.js";

const STATE_FILE = ".ma-registry.json";
const INTEGRITY_FILE = ".ma-integrity.json";
const ID_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

async function digestDirectory(dir) {
  const entries = [];
  async function walk(current, relative = "") {
    const items = await fs.readdir(current, { withFileTypes: true });
    items.sort((a,b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const rel = relative ? `${relative}/${item.name}` : item.name;
      const full = path.join(current, item.name);
      if (item.isSymbolicLink()) throw new Error(`Symlinks are not allowed: ${rel}`);
      if (item.isDirectory()) await walk(full, rel);
      else if (item.isFile() && rel !== INTEGRITY_FILE) {
        const data = await fs.readFile(full);
        entries.push({ rel, data });
      } else if (!item.isFile()) throw new Error(`Unsupported filesystem entry: ${rel}`);
    }
  }
  await walk(dir);
  const hash = createHash("sha256");
  for (const { rel, data } of entries) {
    hash.update(rel); hash.update("\0"); hash.update(data); hash.update("\0");
  }
  return hash.digest("hex");
}
async function readJson(file) { return JSON.parse(await fs.readFile(file, "utf8")); }
async function exists(file) { try { await fs.access(file); return true; } catch { return false; } }

export class SkillRegistry {
  constructor(root, { runtimeVersion } = {}) {
    if (!root) throw new TypeError("Registry root is required");
    this.root = path.resolve(root);
    this.runtimeVersion = runtimeVersion;
  }
  async #ready() { await fs.mkdir(this.root, { recursive: true }); }
  async #state() {
    await this.#ready();
    const file = path.join(this.root, STATE_FILE);
    if (!(await exists(file))) return { schemaVersion: 1, skills: {} };
    const state = await readJson(file);
    if (state.schemaVersion !== 1 || !state.skills || typeof state.skills !== "object") throw new Error("Registry state is corrupt");
    return state;
  }
  async #save(state) {
    const target = path.join(this.root, STATE_FILE);
    const temp = `${target}.tmp`;
    await fs.writeFile(temp, JSON.stringify(state, null, 2) + "\n", { flag: "w" });
    await fs.rename(temp, target);
  }
  async install(sourceDir) {
    await this.#ready();
    const source = path.resolve(sourceDir);
    const stat = await fs.lstat(source);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Skill source must be a real directory");
    const manifest = await readJson(path.join(source, "skill.json"));
    const check = validateManifest(manifest, { runtimeVersion: this.runtimeVersion });
    if (!check.valid) throw new Error(`Invalid skill manifest: ${check.errors.join("; ")}`);
    const entryPath = path.resolve(source, manifest.entry);
    if (!entryPath.startsWith(source + path.sep) || !(await exists(entryPath))) throw new Error("Manifest entry file is missing or outside package");
    const state = await this.#state();
    if (state.skills[manifest.id]) throw new Error(`Skill already installed: ${manifest.id}`);
    const destination = path.join(this.root, manifest.id);
    if (await exists(destination)) throw new Error("Destination already exists; refusing to overwrite");
    await fs.cp(source, destination, { recursive: true, errorOnExist: true, force: false, dereference: false });
    try {
      const digest = await digestDirectory(destination);
      await fs.writeFile(path.join(destination, INTEGRITY_FILE), JSON.stringify({ algorithm: "sha256", digest }, null, 2) + "\n");
      state.skills[manifest.id] = { version: manifest.version, digest, enabled: false, trustedAt: null, installedAt: new Date().toISOString() };
      await this.#save(state);
      return { id: manifest.id, version: manifest.version, digest, enabled: false };
    } catch (error) {
      await fs.rm(destination, { recursive: true, force: true });
      throw error;
    }
  }
  async list() {
    const state = await this.#state();
    return Object.entries(state.skills).map(([id, value]) => ({ id, ...value })).sort((a,b) => a.id.localeCompare(b.id));
  }
  async get(id) {
    if (!ID_RE.test(id)) throw new Error("Invalid skill ID");
    const state = await this.#state();
    if (!state.skills[id]) return null;
    const manifest = await readJson(path.join(this.root, id, "skill.json"));
    return { ...state.skills[id], manifest };
  }
  async verify(id) {
    const item = await this.get(id);
    if (!item) throw new Error(`Skill not installed: ${id}`);
    const actual = await digestDirectory(path.join(this.root, id));
    return { valid: actual === item.digest, expected: item.digest, actual };
  }
  async evaluate(id) {
    const item = await this.get(id);
    if (!item) throw new Error(`Skill not installed: ${id}`);
    return evaluateSkillDirectory(path.join(this.root, id));
  }
  async enable(id, { trust = false, expectedDigest, acceptFindings = false } = {}) {
    if (trust !== true) throw new Error("Explicit trust confirmation is required");
    if (typeof expectedDigest !== "string" || !/^[a-f0-9]{64}$/.test(expectedDigest)) throw new Error("A reviewed SHA-256 expectedDigest is required");
    const check = await this.verify(id);
    if (!check.valid || check.actual !== expectedDigest) throw new Error("Integrity verification failed; refusing to enable");
    const evaluation = await this.evaluate(id);
    if (evaluation.verdict === "blocked") throw new Error("Static evaluation blocked this Skill; critical indicators must be removed");
    if (evaluation.verdict === "review-required" && acceptFindings !== true) throw new Error("Static evaluation requires human review; pass acceptFindings: true only after reviewing the findings");
    const state = await this.#state();
    state.skills[id].enabled = true;
    state.skills[id].trustedAt = new Date().toISOString();
    await this.#save(state);
    return { id, enabled: true, digest: check.actual, evaluation };
  }
  async disable(id) {
    const state = await this.#state();
    if (!state.skills[id]) throw new Error(`Skill not installed: ${id}`);
    state.skills[id].enabled = false;
    state.skills[id].trustedAt = null;
    await this.#save(state);
    return { id, enabled: false };
  }
  async remove(id) {
    if (!ID_RE.test(id)) throw new Error("Invalid skill ID");
    const state = await this.#state();
    if (!state.skills[id]) return false;
    await fs.rm(path.join(this.root, id), { recursive: true, force: false });
    delete state.skills[id];
    await this.#save(state);
    return true;
  }
}
