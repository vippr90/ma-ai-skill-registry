import { compareVersions } from "./manifest.js";

const SECURITY_RANK = Object.freeze({
  "no-known-indicators": 0,
  "review-required": 1,
  blocked: 2
});

function requireScore(report, label) {
  if (!report || typeof report.score !== "number" ||
      !Number.isFinite(report.score) || report.score < 0 || report.score > 100) {
    throw new TypeError(`${label} must contain a score from 0 to 100`);
  }
  return report.score;
}

/**
 * Turn benchmark and review evidence into a conservative Skill revision decision.
 * This is a decision aid only: it never edits files, runs Skills, rolls back
 * storage, publishes, enables, or promotes a candidate.
 */
export function evaluateSkillEvolution({
  skillId,
  currentVersion,
  candidateVersion,
  benchmark,
  qualityBefore,
  qualityAfter,
  securityBefore,
  securityAfter,
  changeSummary = ""
} = {}) {
  if (typeof skillId !== "string" || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(skillId)) {
    throw new TypeError("skillId must be a valid lowercase Skill ID");
  }
  if (compareVersions(candidateVersion, currentVersion) <= 0) {
    throw new RangeError("candidateVersion must be newer than currentVersion");
  }
  if (!benchmark || !["better", "worse", "inconclusive"].includes(benchmark.verdict) ||
      !Array.isArray(benchmark.comparisons) || benchmark.comparisons.length === 0 ||
      benchmark.sampleSize !== benchmark.comparisons.length) {
    throw new TypeError("benchmark must contain a complete Skill Benchmark Engine result");
  }
  const beforeQuality = requireScore(qualityBefore, "qualityBefore");
  const afterQuality = requireScore(qualityAfter, "qualityAfter");
  if (!securityBefore || !Object.hasOwn(SECURITY_RANK, securityBefore.verdict) ||
      !securityAfter || !Object.hasOwn(SECURITY_RANK, securityAfter.verdict)) {
    throw new TypeError("security reports must contain a recognized static-evaluation verdict");
  }
  if (typeof changeSummary !== "string") throw new TypeError("changeSummary must be a string");

  const revisionTargets = benchmark.comparisons
    .filter(item => item && (
      item.accuracyDelta < 0 || item.errorCountDelta > 0 ||
      item.latencyImprovement < 0 || item.resourceImprovement < 0
    ))
    .map(item => ({
      taskId: item.taskId,
      issues: [
        ...(item.accuracyDelta < 0 ? ["accuracy regression"] : []),
        ...(item.errorCountDelta > 0 ? ["higher error count"] : []),
        ...(item.latencyImprovement < 0 ? ["higher latency"] : []),
        ...(item.resourceImprovement < 0 ? ["higher resource use"] : [])
      ]
    }));

  const securityScoreBefore = requireScore(securityBefore, "securityBefore");
  const securityScoreAfter = requireScore(securityAfter, "securityAfter");
  const qualityRegression = afterQuality < beforeQuality;
  const securityRegression =
    SECURITY_RANK[securityAfter.verdict] > SECURITY_RANK[securityBefore.verdict] ||
    securityScoreAfter > securityScoreBefore;
  const securityBlocked = securityAfter.verdict === "blocked";
  let decision = "hold";
  if (benchmark.verdict === "worse" || qualityRegression || securityRegression || securityBlocked) {
    decision = "reject";
  } else if (benchmark.verdict === "better") {
    decision = "eligible-for-review";
  }

  const recommendation = decision === "eligible-for-review"
    ? "Candidate meets the supplied benchmark, quality and static-security gates. Request human review; do not activate automatically."
    : decision === "reject"
      ? "Reject this candidate. Keep the current version available as the rollback target and revise the candidate before benchmarking again."
      : "Evidence is insufficient. Collect more representative benchmark measurements and repeat the quality and security reviews.";

  return Object.freeze({
    schemaVersion: 1,
    engine: "ma-skill-evolution/0.1",
    skillId,
    decision,
    currentVersion,
    candidateVersion,
    rollbackTarget: currentVersion,
    evidence: Object.freeze({
      benchmarkVerdict: benchmark.verdict,
      sampleSize: benchmark.sampleSize,
      qualityBefore: beforeQuality,
      qualityAfter: afterQuality,
      securityBefore: securityBefore.verdict,
      securityAfter: securityAfter.verdict,
      securityScoreBefore,
      securityScoreAfter
    }),
    revisionTargets: Object.freeze(revisionTargets.map(item => Object.freeze({
      taskId: item.taskId,
      issues: Object.freeze(item.issues)
    }))),
    changeSummary: changeSummary.trim(),
    recommendation,
    gates: Object.freeze({
      newerVersion: true,
      benchmarkImprovement: benchmark.verdict === "better",
      qualityNonRegression: !qualityRegression,
      securityNonRegression: !securityRegression,
      noCriticalSecurityBlock: !securityBlocked,
      humanReviewRequired: true,
      automaticMutationAllowed: false,
      automaticActivationAllowed: false
    }),
    limitations: Object.freeze([
      "The engine evaluates supplied reports only; it does not inspect or modify Skill files.",
      "Quality scores and static security scans are advisory and are not safety certifications.",
      "A benchmark improvement depends on representative tasks and reliable repeated measurements.",
      "RollbackTarget identifies the prior version; rollback itself must be performed by a separately authorized registry operation.",
      "Eligible-for-review is not approval, publication, installation, trust, or activation."
    ])
  });
}
