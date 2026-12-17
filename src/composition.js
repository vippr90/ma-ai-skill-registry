import { validateManifest } from "./manifest.js";

const ID_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

/**
 * Build a deterministic, non-executing composition proposal from Skill manifests.
 * This plans metadata only: it does not merge instructions, grant capabilities,
 * execute source Skills, or claim that the result performs better.
 */
export function planSkillComposition({
  skills,
  id,
  name,
  version,
  description,
  author = "MA Core",
  license = "MIT"
} = {}) {
  const errors = [];
  if (!Array.isArray(skills) || skills.length < 2) {
    throw new TypeError("At least two source Skills are required");
  }
  if (typeof id !== "string" || !ID_RE.test(id)) errors.push("composition id is invalid");
  if (typeof name !== "string" || !name.trim()) errors.push("composition name is required");
  if (typeof version !== "string" || !version.trim()) errors.push("composition version is required");
  if (typeof description !== "string" || !description.trim()) errors.push("composition description is required");

  const manifests = skills.map((skill, index) => {
    const manifest = skill?.manifest;
    const validation = validateManifest(manifest);
    if (!validation.valid) errors.push(`source ${index + 1} has invalid manifest: ${validation.errors.join("; ")}`);
    return manifest;
  });

  const sourceIds = manifests.map(manifest => manifest?.id).filter(Boolean);
  if (new Set(sourceIds).size !== sourceIds.length) errors.push("source Skill IDs must be unique");
  if (sourceIds.includes(id)) errors.push("composition ID must differ from every source Skill ID");

  const runtimes = manifests.map(manifest => manifest?.runtime).filter(Boolean);
  if (runtimes.length === skills.length && runtimes.some(runtime =>
    runtime.name !== runtimes[0].name || runtime.version !== runtimes[0].version
  )) errors.push("source Skills have incompatible runtime declarations");

  const permissionSets = manifests.map(manifest => manifest?.permissions ?? []);
  if (permissionSets.some(permissions => permissions.length > 0)) {
    errors.push("source Skills request permissions; automatic composition is blocked pending explicit security review");
  }

  const capabilities = [...new Set(manifests.flatMap(manifest =>
    Array.isArray(manifest?.capabilities) ? manifest.capabilities : []
  ))].sort();
  const tags = [...new Set(manifests.flatMap(manifest =>
    Array.isArray(manifest?.tags) ? manifest.tags : []
  ))].sort();

  if (errors.length) {
    return Object.freeze({
      status: "blocked",
      composable: false,
      errors: Object.freeze(errors),
      sourceSkillIds: Object.freeze(sourceIds)
    });
  }

  const runtime = runtimes[0];
  const manifest = Object.freeze({
    schemaVersion: 1,
    id,
    name,
    version,
    description,
    author,
    license,
    entry: "SKILL.md",
    runtime: Object.freeze({ name: runtime.name, version: runtime.version }),
    capabilities: Object.freeze(capabilities),
    permissions: Object.freeze([]),
    tags: Object.freeze(tags)
  });

  return Object.freeze({
    status: "requires-review",
    composable: true,
    manifest,
    sourceSkillIds: Object.freeze(sourceIds),
    provenance: Object.freeze(manifests.map(source => Object.freeze({
      id: source.id,
      version: source.version
    }))),
    plan: Object.freeze([
      "Review each source Skill's purpose and operational boundaries.",
      "Combine only complementary procedures; remove duplicated instructions.",
      "Retain the least-privilege capability set and do not inherit permissions.",
      "Run security and quality checks on the complete composed files.",
      "Benchmark source Skills and the composition on identical tasks before claiming improvement.",
      "Require human approval before publication or activation."
    ]),
    limitations: Object.freeze([
      "This deterministic planner evaluates metadata, not semantic compatibility.",
      "A quality score is structural guidance, not proof of task performance.",
      "The proposal does not execute, install, publish, or activate any Skill."
    ])
  });
}
