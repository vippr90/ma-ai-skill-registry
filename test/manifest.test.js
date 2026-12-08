import test from "node:test";
import assert from "node:assert/strict";
import { validateManifest, compareVersions, satisfies } from "../src/manifest.js";

const valid = {
  schemaVersion: 1, id: "ma.example.hello", name: "Hello", version: "1.2.3",
  description: "An example skill", author: "MA", license: "MIT", entry: "SKILL.md",
  runtime: { name: "ma-ai", version: ">=0.1.0" },
  capabilities: ["text.read"], permissions: [], tags: ["demo"]
};

test("accepts a valid manifest", () => assert.equal(validateManifest(valid).valid, true));
test("rejects unsupported schema version", () => assert.match(validateManifest({...valid, schemaVersion: 2}).errors.join(), /schemaVersion/));
test("rejects invalid ID", () => assert.equal(validateManifest({...valid, id: "../escape"}).valid, false));
test("rejects invalid semantic version", () => assert.equal(validateManifest({...valid, version: "1.2"}).valid, false));
test("rejects path traversal entry", () => assert.equal(validateManifest({...valid, entry: "../run.js"}).valid, false));
test("rejects duplicate capabilities", () => assert.equal(validateManifest({...valid, capabilities: ["x","x"]}).valid, false));
test("compares semantic versions", () => assert.equal(compareVersions("1.10.0", "1.9.9"), 1));
test("prerelease sorts before release", () => assert.equal(compareVersions("1.0.0-beta", "1.0.0"), -1));
test("supports simple runtime ranges", () => assert.equal(satisfies("1.4.0", "^1.2.0"), true));
test("rejects incompatible runtime", () => assert.equal(validateManifest(valid, {runtimeVersion:"2.0.0"}).valid, false));
