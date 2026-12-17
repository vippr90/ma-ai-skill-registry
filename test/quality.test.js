import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { evaluateSkillQuality } from "../src/quality.js";
import { validateManifest } from "../src/manifest.js";
import { evaluateSkillFiles } from "../src/evaluator-core.js";

const manifest = {
  id: "ma.demo", description: "A clear demonstration skill"
};

test("quality linter rewards operationally complete Skill instructions", () => {
  const entryContent = [
    "# Demo",
    "## Purpose",
    "Explain the goal and problem this Skill solves.",
    "## When to use",
    "Use only for the defined demonstration task.",
    "## Inputs",
    "Required source text and optional context.",
    "## Steps",
    "1. Validate input. 2. Process. 3. Check the result.",
    "## Outputs",
    "Return a structured report.",
    "## Safety and constraints",
    "Never access unrelated data; only use approved capabilities.",
    "## Error handling",
    "If input is missing, stop and explain the gap.",
    "## Examples",
    "Example input and expected output."
  ].join("\n");
  const report = evaluateSkillQuality({ manifest, entryContent });
  assert.equal(report.score, 100);
  assert.equal(report.verdict, "strong");
  assert.deepEqual(report.recommendations, []);
});

test("quality linter gives actionable improvements for vague Skills", () => {
  const report = evaluateSkillQuality({ manifest, entryContent: "# Hello\nDo the task." });
  assert.equal(report.verdict, "insufficient");
  assert.ok(report.recommendations.length >= 7);
  assert.ok(report.checks.some(check => check.id === "constraints" && !check.passed));
});

test("quality linter rejects invalid inputs", () => {
  assert.throws(() => evaluateSkillQuality({ manifest, entryContent: new Uint8Array() }), /UTF-8 entryContent/);
});


test("quality linter does not reward empty headings or an unstructured procedure", () => {
  const entryContent = [
    "# Weak skill",
    "## Purpose",
    "## When to use",
    "## Inputs",
    "## Steps",
    "Just do the thing.",
    "## Outputs",
    "## Safety and constraints",
    "## Error handling",
    "## Examples"
  ].join("\n");
  const report = evaluateSkillQuality({ manifest, entryContent });
  assert.equal(report.verdict, "insufficient");
  assert.equal(report.score, 0);
});


test("published hello example meets the Skill quality standard", async () => {
  const manifest = JSON.parse(await readFile(new URL("../examples/hello-skill/skill.json", import.meta.url), "utf8"));
  const entryContent = await readFile(new URL("../examples/hello-skill/SKILL.md", import.meta.url), "utf8");
  const report = evaluateSkillQuality({ manifest, entryContent });
  assert.equal(report.score, 100);
  assert.equal(report.verdict, "strong");
});


test("composite Research Scout + Evidence Auditor Skill is valid, complete and statically clean", async () => {
  const base = new URL("../examples/research-evidence-fusion/", import.meta.url);
  const compositeManifest = JSON.parse(await readFile(new URL("skill.json", base), "utf8"));
  const entryContent = await readFile(new URL("SKILL.md", base), "utf8");
  const researchModule = await readFile(new URL("modules/research-scout.md", base), "utf8");
  const auditModule = await readFile(new URL("modules/evidence-auditor.md", base), "utf8");
  assert.equal(validateManifest(compositeManifest).valid, true);
  assert.deepEqual(compositeManifest.capabilities, ["research.read", "sources.verify", "web.search"]);
  const quality = evaluateSkillQuality({ manifest: compositeManifest, entryContent });
  assert.equal(quality.score, 100);
  assert.equal(quality.verdict, "strong");
  assert.match(entryContent, /Feedback loop/i);
  assert.match(researchModule, /source ledger/i);
  assert.match(auditModule, /counter-evidence/i);
  const security = await evaluateSkillFiles([
    { path: "skill.json", content: new TextEncoder().encode(JSON.stringify(compositeManifest)) },
    { path: "SKILL.md", content: new TextEncoder().encode(entryContent) },
    { path: "modules/research-scout.md", content: new TextEncoder().encode(researchModule) },
    { path: "modules/evidence-auditor.md", content: new TextEncoder().encode(auditModule) }
  ]);
  assert.equal(security.verdict, "no-known-indicators");
});
