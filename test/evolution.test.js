import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSkillEvolution } from "../src/evolution.js";

const good = {
  skillId: "ma.research-fusion",
  currentVersion: "1.0.0",
  candidateVersion: "1.1.0",
  benchmark: {
    verdict: "better",
    sampleSize: 2,
    comparisons: [
      { taskId: "research", accuracyDelta: 2, errorCountDelta: 0, latencyImprovement: 0.1, resourceImprovement: 0.08 },
      { taskId: "audit", accuracyDelta: 1, errorCountDelta: 0, latencyImprovement: 0.06, resourceImprovement: 0.05 }
    ]
  },
  qualityBefore: { score: 90 },
  qualityAfter: { score: 92 },
  securityBefore: { verdict: "no-known-indicators", score: 0 },
  securityAfter: { verdict: "no-known-indicators", score: 0 },
  changeSummary: "Clarified evidence reconciliation."
};

test("allows human review only when every supplied gate passes", () => {
  const result = evaluateSkillEvolution(good);
  assert.equal(result.decision, "eligible-for-review");
  assert.equal(result.rollbackTarget, "1.0.0");
  assert.equal(result.gates.humanReviewRequired, true);
  assert.equal(result.gates.automaticActivationAllowed, false);
  assert.equal(Object.isFrozen(result), true);
});

test("rejects benchmark regressions and identifies task-level revision targets", () => {
  const input = structuredClone(good);
  input.benchmark.verdict = "worse";
  input.benchmark.comparisons[0].accuracyDelta = -3;
  input.benchmark.comparisons[1].errorCountDelta = 1;
  const result = evaluateSkillEvolution(input);
  assert.equal(result.decision, "reject");
  assert.deepEqual(result.revisionTargets.map(item => item.taskId), ["research", "audit"]);
});

test("rejects quality regression even when benchmark improves", () => {
  const result = evaluateSkillEvolution({ ...good, qualityAfter: { score: 89 } });
  assert.equal(result.decision, "reject");
  assert.equal(result.gates.qualityNonRegression, false);
});

test("rejects a static-security regression or a blocked candidate", () => {
  const regression = evaluateSkillEvolution({
    ...good,
    securityAfter: { verdict: "review-required", score: 3 }
  });
  assert.equal(regression.decision, "reject");
  const blocked = evaluateSkillEvolution({
    ...good,
    securityBefore: { verdict: "review-required", score: 3 },
    securityAfter: { verdict: "blocked", score: 10 }
  });
  assert.equal(blocked.decision, "reject");
});

test("rejects rising static finding scores even when the verdict label stays the same", () => {
  const result = evaluateSkillEvolution({
    ...good,
    securityAfter: { verdict: "no-known-indicators", score: 1 }
  });
  assert.equal(result.decision, "reject");
  assert.equal(result.gates.securityNonRegression, false);
});

test("holds inconclusive benchmark evidence", () => {
  const result = evaluateSkillEvolution({
    ...good,
    benchmark: { ...good.benchmark, verdict: "inconclusive" }
  });
  assert.equal(result.decision, "hold");
});

test("requires a strictly newer semantic version and complete evidence", () => {
  assert.throws(() => evaluateSkillEvolution({ ...good, candidateVersion: "1.0.0" }), /newer/);
  assert.throws(() => evaluateSkillEvolution({ ...good, benchmark: { verdict: "better" } }), /complete/);
  assert.throws(() => evaluateSkillEvolution({ ...good, securityAfter: { verdict: "unknown", score: 0 } }), /recognized/);
});

test("does not claim to execute, rollback, publish or activate a Skill", () => {
  const result = evaluateSkillEvolution(good);
  assert.equal(result.gates.automaticMutationAllowed, false);
  assert.ok(result.limitations.some(item => item.includes("RollbackTarget")));
  assert.ok(result.limitations.some(item => item.includes("does not inspect or modify")));
});
