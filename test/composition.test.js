import test from "node:test";
import assert from "node:assert/strict";
import { planSkillComposition } from "../src/composition.js";

const makeManifest = (id, capabilities, overrides = {}) => ({
  schemaVersion: 1,
  id,
  name: id,
  version: "1.0.0",
  description: "A focused source Skill for composition tests.",
  author: "MA Core",
  license: "MIT",
  entry: "SKILL.md",
  runtime: { name: "ma-skill-runtime", version: "*" },
  capabilities,
  permissions: [],
  tags: ["test"],
  ...overrides
});

const request = (skills, extra = {}) => planSkillComposition({
  skills,
  id: "ma.combined",
  name: "Combined Skill",
  version: "1.0.0",
  description: "A composition test Skill.",
  ...extra
});

test("plans complementary Skills and deduplicates capabilities", () => {
  const result = request([
    { manifest: makeManifest("ma.scout", ["web.search", "research.read"]) },
    { manifest: makeManifest("ma.audit", ["sources.verify", "research.read"]) }
  ]);
  assert.equal(result.composable, true);
  assert.equal(result.status, "requires-review");
  assert.deepEqual(result.manifest.capabilities, ["research.read", "sources.verify", "web.search"]);
  assert.deepEqual(result.manifest.permissions, []);
  assert.equal(result.provenance.length, 2);
  assert.ok(result.limitations.some(item => item.includes("not proof of task performance")));
});

test("blocks composition when source permissions would need inheritance", () => {
  const result = request([
    { manifest: makeManifest("ma.read", ["research.read"]) },
    { manifest: makeManifest("ma.write", ["data.write"], { permissions: ["external-write"] }) }
  ]);
  assert.equal(result.composable, false);
  assert.equal(result.status, "blocked");
  assert.ok(result.errors.some(error => error.includes("security review")));
});

test("blocks duplicate source IDs and composition ID collisions", () => {
  const duplicate = makeManifest("ma.same", ["research.read"]);
  const result = request([{ manifest: duplicate }, { manifest: duplicate }]);
  assert.equal(result.composable, false);
  assert.ok(result.errors.some(error => error.includes("unique")));
});

test("blocks incompatible runtime declarations", () => {
  const result = request([
    { manifest: makeManifest("ma.a", ["research.read"]) },
    { manifest: makeManifest("ma.b", ["sources.verify"], { runtime: { name: "other-runtime", version: "*" } }) }
  ]);
  assert.equal(result.composable, false);
  assert.ok(result.errors.some(error => error.includes("incompatible runtime")));
});

test("requires at least two source Skills", () => {
  assert.throws(() => request([{ manifest: makeManifest("ma.one", ["research.read"]) }]), /At least two/);
});

test("blocks an invalid or colliding composition ID", () => {
  const result = request([
    { manifest: makeManifest("ma.scout", ["research.read"]) },
    { manifest: makeManifest("ma.audit", ["sources.verify"]) }
  ], { id: "ma.scout" });
  assert.equal(result.composable, false);
  assert.ok(result.errors.some(error => error.includes("differ")));
});
