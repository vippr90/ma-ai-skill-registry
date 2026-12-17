import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSkillBenchmark } from "../src/benchmark.js";

const run = (skillId, accuracy, durationMs, resourceUnits, errorCount = 0) =>
  ({ skillId, accuracy, durationMs, resourceUnits, errorCount });

const input = (compositeRuns, sourceRuns = null) => ({
  sourceSkillIds: ["ma.scout", "ma.audit"],
  compositeSkillId: "ma.fusion",
  tasks: [
    {
      id: "task-1",
      runs: sourceRuns ?? [
        run("ma.scout", 90, 1000, 10),
        run("ma.audit", 94, 1200, 12),
        compositeRuns[0]
      ]
    },
    {
      id: "task-2",
      runs: [
        run("ma.scout", 85, 900, 9),
        run("ma.audit", 88, 1100, 11),
        compositeRuns[1]
      ]
    }
  ]
});

test("marks a composition better only when accuracy and errors hold while efficiency improves", () => {
  const result = evaluateSkillBenchmark(input([
    run("ma.fusion", 94, 900, 9),
    run("ma.fusion", 88, 800, 8)
  ]));
  assert.equal(result.verdict, "better");
  assert.equal(result.sampleSize, 2);
  assert.ok(result.summary.meanLatencyImprovement >= 0.05);
  assert.equal(Object.isFrozen(result), true);
});

test("uses the strongest source per task rather than averaging weak baselines", () => {
  const result = evaluateSkillBenchmark(input([
    run("ma.fusion", 93, 900, 9),
    run("ma.fusion", 87, 800, 8)
  ]));
  assert.deepEqual(result.comparisons.map(item => item.strongestSourceSkillId), ["ma.audit", "ma.audit"]);
  assert.equal(result.verdict, "better");
});

test("marks a composition worse when accuracy falls beyond tolerance", () => {
  const result = evaluateSkillBenchmark(input([
    run("ma.fusion", 80, 500, 5),
    run("ma.fusion", 80, 500, 5)
  ]));
  assert.equal(result.verdict, "worse");
});

test("marks a composition worse when error count increases", () => {
  const result = evaluateSkillBenchmark(input([
    run("ma.fusion", 94, 700, 7, 1),
    run("ma.fusion", 88, 700, 7, 1)
  ]));
  assert.equal(result.verdict, "worse");
});

test("keeps inconclusive results when no meaningful gain is measured", () => {
  const result = evaluateSkillBenchmark(input([
    run("ma.fusion", 94, 1190, 11.9),
    run("ma.fusion", 88, 1090, 10.9)
  ]));
  assert.equal(result.verdict, "inconclusive");
});

test("requires identical task coverage and exactly one run per Skill", () => {
  const data = input([run("ma.fusion", 94, 900, 9), run("ma.fusion", 88, 800, 8)]);
  data.tasks[0].runs.pop();
  assert.throws(() => evaluateSkillBenchmark(data), /exactly one run/);
});

test("rejects duplicate task IDs, invalid metrics and colliding Skill IDs", () => {
  const duplicate = input([run("ma.fusion", 94, 900, 9), run("ma.fusion", 88, 800, 8)]);
  duplicate.tasks[1].id = "task-1";
  assert.throws(() => evaluateSkillBenchmark(duplicate), /unique/);

  const invalid = input([run("ma.fusion", 101, 900, 9), run("ma.fusion", 88, 800, 8)]);
  assert.throws(() => evaluateSkillBenchmark(invalid), /between 0 and 100/);

  assert.throws(() => evaluateSkillBenchmark({
    sourceSkillIds: ["ma.same", "ma.same"],
    compositeSkillId: "ma.same",
    tasks: []
  }), /unique sourceSkillIds/);
});

test("rejects incomparable threshold settings", () => {
  const data = input([run("ma.fusion", 94, 900, 9), run("ma.fusion", 88, 800, 8)]);
  assert.throws(() => evaluateSkillBenchmark({ ...data, thresholds: { minimumEfficiencyGain: 1 } }), /below 1/);
});
