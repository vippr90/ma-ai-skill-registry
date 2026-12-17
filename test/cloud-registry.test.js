import test from "node:test";
import assert from "node:assert/strict";
import { CloudSkillRegistry } from "../src/cloud-registry.js";
import { R2SkillStorage } from "../src/r2-storage.js";

class MemoryBucket {
  objects = new Map();
  async get(key) {
    const value = this.objects.get(key);
    return value ? { arrayBuffer: async () => value.slice().buffer } : null;
  }
  async put(key, value) { this.objects.set(key, new Uint8Array(value)); }
  async list({ prefix, cursor, limit = 1000 }) {
    const all = [...this.objects.keys()].filter(key => key.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const page = all.slice(start, start + limit);
    const next = start + page.length;
    return { objects: page.map(key => ({ key })), truncated: next < all.length, cursor: next < all.length ? String(next) : undefined };
  }
  async delete(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }
}
const manifest = {
  schemaVersion: 1, id: "ma.test.cloud", name: "Cloud demo", version: "1.0.0",
  description: "A cloud storage test package", author: "MA", license: "MIT", entry: "SKILL.md",
  runtime: { name: "ma-ai", version: "*" }, capabilities: [], permissions: [], tags: []
};

test("R2 adapter namespaces keys and deletes only its own prefix", async () => {
  const bucket = new MemoryBucket();
  const storage = new R2SkillStorage(bucket, { prefix: "ma-test" });
  await storage.put("skills/a/file.txt", "hello");
  await storage.put("other/file.txt", "keep");
  assert.equal(new TextDecoder().decode(await storage.get("skills/a/file.txt")), "hello");
  assert.deepEqual(await storage.list("skills/a/"), ["skills/a/file.txt"]);
  assert.equal(await storage.deletePrefix("skills/a/"), 1);
  assert.equal(bucket.objects.has("ma-test/other/file.txt"), true);
});

test("cloud registry installs disabled, verifies and enables only after explicit trust", async () => {
  const bucket = new MemoryBucket();
  const storage = new R2SkillStorage(bucket, { prefix: "test-registry" });
  const registry = new CloudSkillRegistry(storage);
  const installed = await registry.install({ manifest, files: { "SKILL.md": "# Cloud skill\n" } });
  assert.equal(installed.enabled, false);
  assert.match(installed.digest, /^[a-f0-9]{64}$/);
  assert.equal((await registry.verify(manifest.id)).valid, true);
  await assert.rejects(() => registry.enable(manifest.id, { expectedDigest: installed.digest }), /trust confirmation/);
  const enabled = await registry.enable(manifest.id, { trust: true, expectedDigest: installed.digest });
  assert.equal(enabled.enabled, true);
  assert.equal((await registry.get(manifest.id)).enabled, true);
});

test("cloud registry refuses tampering and critical static findings", async () => {
  const bucket = new MemoryBucket();
  const registry = new CloudSkillRegistry(new R2SkillStorage(bucket, { prefix: "test-registry" }));
  const installed = await registry.install({ manifest, files: { "SKILL.md": "# Safe\n" } });
  const objectKey = [...bucket.objects.keys()].find(key => key.endsWith("/SKILL.md"));
  bucket.objects.set(objectKey, new TextEncoder().encode("const x = eval(input);"));
  assert.equal((await registry.verify(manifest.id)).valid, false);
  await assert.rejects(() => registry.enable(manifest.id, { trust: true, expectedDigest: installed.digest }), /Integrity/);
  const blockedManifest = { ...manifest, id: "ma.test.blocked" };
  const blocked = await registry.install({ manifest: blockedManifest, files: { "SKILL.md": "eval(input)" } });
  await assert.rejects(() => registry.enable(blockedManifest.id, { trust: true, expectedDigest: blocked.digest }), /blocked/);
});

test("cloud registry rejects traversal and duplicate installs", async () => {
  const registry = new CloudSkillRegistry(new R2SkillStorage(new MemoryBucket(), { prefix: "test-registry" }));
  await assert.rejects(() => registry.install({ manifest, files: { "../escape.txt": "bad", "SKILL.md": "ok" } }), /Invalid/);
  await registry.install({ manifest, files: { "SKILL.md": "ok" } });
  await assert.rejects(() => registry.install({ manifest, files: { "SKILL.md": "again" } }), /already installed/);
});


test("runtime can load only enabled, trusted, integrity-verified Skill instructions", async () => {
  const bucket = new MemoryBucket();
  const registry = new CloudSkillRegistry(new R2SkillStorage(bucket, { prefix: "runtime-test" }));
  const installed = await registry.install({ manifest, files: { "SKILL.md": "# Trusted runtime instructions\\nUse concise bullet points.\\n" } });
  await assert.rejects(() => registry.loadEnabled(manifest.id), /not explicitly trusted/);
  await registry.enable(manifest.id, { trust: true, expectedDigest: installed.digest });
  const loaded = await registry.loadEnabled(manifest.id);
  assert.equal(loaded.id, manifest.id);
  assert.equal(loaded.digest, installed.digest);
  assert.match(loaded.content, /concise bullet points/);
  assert.equal(loaded.evaluation, "no-known-indicators");
  assert.deepEqual(loaded.capabilities, []);
  assert.deepEqual(loaded.permissions, []);
  await registry.disable(manifest.id);
  await assert.rejects(() => registry.loadEnabled(manifest.id), /not explicitly trusted/);
});

test("runtime refuses oversized Skill instruction entry", async () => {
  const registry = new CloudSkillRegistry(new R2SkillStorage(new MemoryBucket(), { prefix: "runtime-size" }));
  const installed = await registry.install({ manifest, files: { "SKILL.md": "x".repeat(9000) } });
  await registry.enable(manifest.id, { trust: true, expectedDigest: installed.digest });
  await assert.rejects(() => registry.loadEnabled(manifest.id), /runtime context limit/);
});


test("runtime loader exposes only manifest-declared capability labels after integrity checks", async () => {
  const bucket = new MemoryBucket();
  const registry = new CloudSkillRegistry(new R2SkillStorage(bucket, { prefix: "capability-manifest" }));
  const capableManifest = { ...manifest, id: "ma.test.capability", capabilities: ["research.read"], permissions: ["network.public.read"] };
  const installed = await registry.install({
    manifest: capableManifest,
    files: { "SKILL.md": "# Research guidance\\n" }
  });
  await registry.enable(capableManifest.id, { trust: true, expectedDigest: installed.digest });
  const loaded = await registry.loadEnabled(capableManifest.id);
  assert.deepEqual(loaded.capabilities, ["research.read"]);
  assert.deepEqual(loaded.permissions, ["network.public.read"]);
  assert.equal(loaded.enabled, true);
  assert.equal(loaded.trusted, true);
});


test("cloud registry stores advisory Skill quality and recalculates it at runtime", async () => {
  const bucket = new MemoryBucket();
  const registry = new CloudSkillRegistry(new R2SkillStorage(bucket, { prefix: "quality-test" }));
  const qualityManifest = { ...manifest, id: "ma.test.quality" };
  const instructions = [
    "# Quality example",
    "## Purpose", "Solve a clearly defined task.",
    "## When to use", "Use for the stated task only.",
    "## Inputs", "Accept the required source text.",
    "## Steps", "1. Validate. 2. Process. 3. Verify.",
    "## Outputs", "Return a concise report.",
    "## Safety and constraints", "Never access unrelated data.",
    "## Error handling", "Stop safely when inputs are missing.",
    "## Examples", "Example input and expected output."
  ].join("\\n");
  const installed = await registry.install({ manifest: qualityManifest, files: { "SKILL.md": instructions } });
  assert.equal(installed.quality.verdict, "strong");
  assert.equal(installed.quality.score, 100);
  await registry.enable(qualityManifest.id, { trust: true, expectedDigest: installed.digest });
  const loaded = await registry.loadEnabled(qualityManifest.id);
  assert.equal(loaded.quality.score, 100);
  assert.equal(loaded.quality.verdict, "strong");
});
