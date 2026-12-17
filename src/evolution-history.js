import { compareVersions } from "./manifest.js";

const ID_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const SECURITY_VERDICTS = new Set(["no-known-indicators", "review-required", "blocked"]);
const OUTCOMES = new Set(["baseline", "eligible-for-review", "approved", "rejected", "held"]);

/**
 * Build an immutable, append-only version-history entry.
 * Approval is explicit metadata; this function never publishes or activates.
 */
export function createEvolutionHistoryEntry({
  skillId,
  version,
  digest,
  parentVersion = null,
  parentDigest = null,
  outcome,
  humanApproved = false,
  approvalRef = null,
  qualityScore,
  securityVerdict,
  createdAt
} = {}) {
  if (typeof skillId !== "string" || !ID_RE.test(skillId)) throw new TypeError("Invalid Skill ID");
  compareVersions(version, version);
  if (!DIGEST_RE.test(digest ?? "")) throw new TypeError("digest must be a SHA-256 hex value");
  if ((parentVersion === null) !== (parentDigest === null)) throw new TypeError("parentVersion and parentDigest must be supplied together");
  if (parentVersion !== null) {
    compareVersions(parentVersion, version);
    if (compareVersions(version, parentVersion) <= 0) throw new RangeError("version must be newer than its parent");
    if (!DIGEST_RE.test(parentDigest)) throw new TypeError("parentDigest must be a SHA-256 hex value");
  }
  if (!OUTCOMES.has(outcome)) throw new TypeError("Unknown evolution outcome");
  if (typeof humanApproved !== "boolean") throw new TypeError("humanApproved must be boolean");
  if (humanApproved && (outcome !== "approved" || typeof approvalRef !== "string" || !approvalRef.trim())) {
    throw new TypeError("Human approval requires outcome approved and a non-empty approvalRef");
  }
  if (!humanApproved && approvalRef !== null) throw new TypeError("approvalRef requires explicit human approval");
  if (typeof qualityScore !== "number" || !Number.isFinite(qualityScore) || qualityScore < 0 || qualityScore > 100) {
    throw new TypeError("qualityScore must be between 0 and 100");
  }
  if (!SECURITY_VERDICTS.has(securityVerdict)) throw new TypeError("Unknown static-security verdict");
  const timestamp = createdAt ?? new Date().toISOString();
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) throw new TypeError("createdAt must be a valid timestamp");
  return Object.freeze({
    schemaVersion: 1,
    skillId,
    version,
    digest,
    parentVersion,
    parentDigest,
    outcome,
    humanApproved,
    approvalRef: humanApproved ? approvalRef.trim() : null,
    qualityScore,
    securityVerdict,
    createdAt: new Date(timestamp).toISOString()
  });
}

/** Return a new history array; the supplied history and entries are never mutated. */
export function appendEvolutionHistory(history, entry) {
  validateEvolutionHistory(history);
  if (!entry || entry.schemaVersion !== 1) throw new TypeError("A schema v1 history entry is required");
  if (history.some(item => item.version === entry.version || item.digest === entry.digest)) {
    throw new Error("Duplicate version or package digest in evolution history");
  }
  const current = history.at(-1) ?? null;
  if (current) {
    if (entry.skillId !== current.skillId) throw new Error("History cannot mix Skill IDs");
    if (entry.parentVersion !== current.version || entry.parentDigest !== current.digest) {
      throw new Error("New history entry must link to the current history tip");
    }
  } else if (entry.parentVersion !== null || entry.parentDigest !== null) {
    throw new Error("The first history entry cannot have a parent");
  }
  return Object.freeze([...history, entry]);
}

/** Validate the append-only parent chain and reject duplicate or malformed records. */
export function validateEvolutionHistory(history) {
  if (!Array.isArray(history)) throw new TypeError("history must be an array");
  const versions = new Set(), digests = new Set();
  let previous = null;
  for (const entry of history) {
    if (!entry || entry.schemaVersion !== 1 || typeof entry.skillId !== "string" ||
        !ID_RE.test(entry.skillId) || !DIGEST_RE.test(entry.digest ?? "")) {
      throw new TypeError("Malformed evolution history entry");
    }
    compareVersions(entry.version, entry.version);
    if (versions.has(entry.version) || digests.has(entry.digest)) throw new Error("Evolution history contains duplicate versions or digests");
    if (previous) {
      if (entry.skillId !== previous.skillId ||
          entry.parentVersion !== previous.version ||
          entry.parentDigest !== previous.digest ||
          compareVersions(entry.version, previous.version) <= 0) {
        throw new Error("Evolution history chain is broken");
      }
    } else if (entry.parentVersion !== null || entry.parentDigest !== null) {
      throw new Error("First history entry must not have a parent");
    }
    if (!OUTCOMES.has(entry.outcome) ||
        typeof entry.humanApproved !== "boolean" ||
        (entry.humanApproved && (entry.outcome !== "approved" || typeof entry.approvalRef !== "string" || !entry.approvalRef.trim())) ||
        (!entry.humanApproved && entry.approvalRef !== null) ||
        typeof entry.qualityScore !== "number" || !Number.isFinite(entry.qualityScore) ||
        entry.qualityScore < 0 || entry.qualityScore > 100 ||
        !SECURITY_VERDICTS.has(entry.securityVerdict) ||
        !Number.isFinite(Date.parse(entry.createdAt))) {
      throw new TypeError("Evolution history entry has invalid review or quality metadata");
    }
    versions.add(entry.version);
    digests.add(entry.digest);
    previous = entry;
  }
  return Object.freeze({
    valid: true,
    skillId: previous?.skillId ?? null,
    count: history.length,
    currentVersion: previous?.version ?? null,
    currentDigest: previous?.digest ?? null
  });
}

/**
 * Produce a guarded rollback plan. It never changes a descriptor or storage.
 * The target must be human-approved and independently integrity-verified.
 */
export function planSkillRollback({
  history,
  currentVersion,
  currentDigest,
  targetVersion,
  verifiedDigests = [],
  confirm = false
} = {}) {
  const summary = validateEvolutionHistory(history);
  if (!summary.count) throw new Error("Cannot plan rollback from empty history");
  if (summary.currentVersion !== currentVersion || summary.currentDigest !== currentDigest) {
    throw new Error("Current version changed; refresh history before planning rollback");
  }
  if (!Array.isArray(verifiedDigests) || verifiedDigests.some(value => !DIGEST_RE.test(value))) {
    throw new TypeError("verifiedDigests must contain SHA-256 hex values");
  }
  const current = history.at(-1);
  const target = history.find(item => item.version === targetVersion);
  if (!target) throw new Error("Rollback target is not in the recorded history");
  if (target.version === current.version) throw new Error("Rollback target is already current");
  if (compareVersions(target.version, current.version) >= 0) throw new Error("Rollback target must be older than current version");
  if (target.humanApproved !== true || target.outcome !== "approved") {
    throw new Error("Rollback target lacks explicit human approval");
  }
  if (!verifiedDigests.includes(target.digest)) throw new Error("Rollback target package has not passed current integrity verification");
  if (typeof confirm !== "boolean") throw new TypeError("confirm must be boolean");

  return Object.freeze({
    schemaVersion: 1,
    action: "restore-version-descriptor",
    status: confirm ? "ready-for-separately-authorized-apply" : "confirmation-required",
    skillId: current.skillId,
    from: Object.freeze({ version: current.version, digest: current.digest }),
    to: Object.freeze({ version: target.version, digest: target.digest }),
    expectedCurrentDigest: current.digest,
    requiresExplicitConfirmation: true,
    confirmed: confirm,
    storageMutationPerformed: false,
    activationPerformed: false,
    limitations: Object.freeze([
      "This is a plan only; it does not write a registry descriptor or modify object storage.",
      "The caller must re-check expectedCurrentDigest immediately before any separately authorized apply.",
      "The target package must be re-verified at apply time; a prior verification can become stale.",
      "Restoring a version does not automatically enable or trust it."
    ])
  });
}
