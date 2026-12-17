const DEFAULTS = Object.freeze({
  accuracyTolerance: 1,
  minimumAccuracyGain: 1,
  minimumEfficiencyGain: 0.05
});

function finiteNonNegative(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${label} must be a finite non-negative number`);
  }
  return value;
}

function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function freezeDeepResult(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeDeepResult));
  if (value && typeof value === "object") {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, freezeDeepResult(item)])));
  }
  return value;
}

/**
 * Compare a composed Skill with its source Skills on identical, externally
 * executed benchmark tasks. This function evaluates supplied measurements only:
 * it does not run Skills, collect telemetry, or infer unmeasured performance.
 *
 * Baseline is the strongest source Skill per task (accuracy first, then fewer
 * errors, then lower latency, then lower resource use). This is deliberately
 * a demanding baseline; resourceUnits must use the same unit across all runs.
 */
export function evaluateSkillBenchmark({
  sourceSkillIds,
  compositeSkillId,
  tasks,
  thresholds = {}
} = {}) {
  if (!Array.isArray(sourceSkillIds) || sourceSkillIds.length < 2 ||
      sourceSkillIds.some(id => typeof id !== "string" || !id.trim()) ||
      new Set(sourceSkillIds).size !== sourceSkillIds.length) {
    throw new TypeError("At least two unique sourceSkillIds are required");
  }
  if (typeof compositeSkillId !== "string" || !compositeSkillId.trim() ||
      sourceSkillIds.includes(compositeSkillId)) {
    throw new TypeError("compositeSkillId must be distinct from source Skill IDs");
  }
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new TypeError("At least one benchmark task is required");
  }

  const limits = { ...DEFAULTS, ...thresholds };
  finiteNonNegative(limits.accuracyTolerance, "accuracyTolerance");
  finiteNonNegative(limits.minimumAccuracyGain, "minimumAccuracyGain");
  finiteNonNegative(limits.minimumEfficiencyGain, "minimumEfficiencyGain");
  if (limits.minimumEfficiencyGain >= 1) throw new RangeError("minimumEfficiencyGain must be below 1");

  const expectedIds = [...sourceSkillIds, compositeSkillId];
  const taskIds = new Set();
  const comparisons = tasks.map((task, index) => {
    if (!task || typeof task.id !== "string" || !task.id.trim() || taskIds.has(task.id)) {
      throw new TypeError(`task ${index + 1} must have a unique non-empty id`);
    }
    taskIds.add(task.id);
    if (!Array.isArray(task.runs)) throw new TypeError(`task ${task.id} must contain runs`);
    const byId = new Map();
    for (const run of task.runs) {
      if (!run || !expectedIds.includes(run.skillId) || byId.has(run.skillId)) {
        throw new TypeError(`task ${task.id} has an unknown or duplicate Skill run`);
      }
      const accuracy = finiteNonNegative(run.accuracy, "accuracy");
      if (accuracy > 100) throw new RangeError("accuracy must be between 0 and 100");
      byId.set(run.skillId, {
        skillId: run.skillId,
        accuracy,
        durationMs: finiteNonNegative(run.durationMs, "durationMs"),
        resourceUnits: finiteNonNegative(run.resourceUnits, "resourceUnits"),
        errorCount: finiteNonNegative(run.errorCount, "errorCount")
      });
    }
    if (byId.size !== expectedIds.length || expectedIds.some(id => !byId.has(id))) {
      throw new TypeError(`task ${task.id} must include exactly one run for every source and the composite Skill`);
    }

    const sourceRuns = sourceSkillIds.map(id => byId.get(id));
    sourceRuns.sort((a, b) =>
      b.accuracy - a.accuracy ||
      a.errorCount - b.errorCount ||
      a.durationMs - b.durationMs ||
      a.resourceUnits - b.resourceUnits
    );
    const baseline = sourceRuns[0];
    const composite = byId.get(compositeSkillId);
    return {
      taskId: task.id,
      baselineSkillId: baseline.skillId,
      baseline,
      composite,
      accuracyDelta: composite.accuracy - baseline.accuracy,
      errorDelta: composite.errorCount - baseline.errorCount,
      latencyImprovement: baseline.durationMs === 0
        ? (composite.durationMs === 0 ? 0 : -1)
        : (baseline.durationMs - composite.durationMs) / baseline.durationMs,
      resourceImprovement: baseline.resourceUnits === 0
        ? (composite.resourceUnits === 0 ? 0 : -1)
        : (baseline.resourceUnits - composite.resourceUnits) / baseline.resourceUnits
    };
  });

  const accuracyDelta = average(comparisons.map(item => item.accuracyDelta));
  const errorDelta = average(comparisons.map(item => item.errorDelta));
  const latencyImprovement = average(comparisons.map(item => item.latencyImprovement));
  const resourceImprovement = average(comparisons.map(item => item.resourceImprovement));
  const accuracyGain = accuracyDelta >= limits.minimumAccuracyGain;
  const accuracyAcceptable = accuracyDelta >= -limits.accuracyTolerance;
  const errorsAcceptable = errorDelta <= 0;
  const efficiencyGain =
    latencyImprovement >= limits.minimumEfficiencyGain ||
    resourceImprovement >= limits.minimumEfficiencyGain;

  let verdict = "inconclusive";
  if (accuracyAcceptable && errorsAcceptable && (accuracyGain || efficiencyGain)) {
    verdict = "better";
  } else if (!accuracyAcceptable || !errorsAcceptable ||
      (latencyImprovement < -limits.minimumEfficiencyGain &&
       resourceImprovement < -limits.minimumEfficiencyGain)) {
    verdict = "worse";
  }

  return freezeDeepResult({
    schemaVersion: 1,
    engine: "ma-skill-benchmark/0.1",
    verdict,
    recommendation: verdict === "better"
      ? "Keep the composition candidate for human review; repeat with more representative tasks before release."
      : verdict === "worse"
        ? "Do not promote the composition; retain the source Skills or revise the composition and benchmark again."
        : "Evidence is not decisive; add representative tasks or repeat measurements before deciding.",
    sampleSize: comparisons.length,
    thresholds: limits,
    summary: {
      meanAccuracyDelta: accuracyDelta,
      meanErrorCountDelta: errorDelta,
      meanLatencyImprovement: latencyImprovement,
      meanResourceImprovement: resourceImprovement
    },
    comparisons: comparisons.map(item => ({
      taskId: item.taskId,
      strongestSourceSkillId: item.baselineSkillId,
      accuracyDelta: item.accuracyDelta,
      errorCountDelta: item.errorDelta,
      latencyImprovement: item.latencyImprovement,
      resourceImprovement: item.resourceImprovement
    })),
    limitations: [
      "The benchmark compares supplied measurements only; it does not execute Skills or collect telemetry.",
      "The strongest source Skill is selected independently for each task, creating a demanding baseline.",
      "Resource units must be measured consistently across all Skills and tasks.",
      "Results depend on task representativeness, measurement quality and repeatability; they are not a safety certification.",
      "A positive result is a candidate for human review, not automatic publication or activation."
    ]
  });
}
