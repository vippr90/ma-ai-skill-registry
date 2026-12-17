import test from "node:test";
import assert from "node:assert/strict";
import {
  createEvolutionHistoryEntry,
  appendEvolutionHistory,
  validateEvolutionHistory,
  planSkillRollback
} from "../src/evolution-history.js";

const digest = n => String(n).repeat(64);
const first = () => createEvolutionHistoryEntry({
  skillId: "ma.research-fusion", version: "1.0.0", digest: digest("a"),
  outcome: "approved", humanApproved: true, approvalRef: "review-001",
  qualityScore: 90, securityVerdict: "no-known-indicators",
  createdAt: "2026-12-01T00:00:00.000Z"
});
const second = () => createEvolutionHistoryEntry({
  skillId: "ma.research-fusion", version: "1.1.0", digest: digest("b"),
  parentVersion: "1.0.0", parentDigest: digest("a"),
  outcome: "approved", humanApproved: true, approvalRef: "review-002",
  qualityScore: 94, securityVerdict: "no-known-indicators",
  createdAt: "2026-12-02T00:00:00.000Z"
});

test("creates immutable approved history records with explicit reviewer evidence", () => {
  const entry = first();
  assert.equal(entry.humanApproved, true);
  assert.equal(entry.approvalRef, "review-001");
  assert.equal(Object.isFrozen(entry), true);
});

test("requires explicit approval evidence and valid package digests", () => {
  assert.throws(() => createEvolutionHistoryEntry({
    ...first(), humanApproved: true, approvalRef: null
  }), /approvalRef/);
  assert.throws(() => createEvolutionHistoryEntry({
    skillId: "ma.demo", version: "1.0.0", digest: "bad",
    outcome: "baseline", qualityScore: 90, securityVerdict: "no-known-indicators"
  }), /SHA-256/);
});

test("appends only a strictly linked newer version without mutating prior history", () => {
  const history = Object.freeze([first()]);
  const next = appendEvolutionHistory(history, second());
  assert.equal(history.length, 1);
  assert.equal(next.length, 2);
  assert.equal(validateEvolutionHistory(next).currentVersion, "1.1.0");
});

test("rejects broken parent links, duplicate versions and mixed Skill IDs", () => {
  const history = [first()];
  const wrongParent = createEvolutionHistoryEntry({
    ...second(), parentVersion: "0.9.0", parentDigest: digest("c")
  });
  assert.throws(() => appendEvolutionHistory(history, wrongParent), /link to the current/);
  assert.throws(() => appendEvolutionHistory(history, first()), /Duplicate/);
});

test("rejects mixed Skill IDs and malformed records at append time", () => {
  const mixed = createEvolutionHistoryEntry({
    skillId: "ma.other-skill", version: "1.1.0", digest: digest("b"),
    parentVersion: "1.0.0", parentDigest: digest("a"),
    outcome: "eligible-for-review", qualityScore: 90,
    securityVerdict: "no-known-indicators"
  });
  assert.throws(() => appendEvolutionHistory([first()], mixed), /chain is broken/);
  assert.throws(() => appendEvolutionHistory([first()], { schemaVersion: 1 }), /Malformed/);
});

test("detects tampered history chains", () => {
  const valid = [first(), second()];
  const broken = [valid[0], { ...valid[1], parentDigest: digest("c") }];
  assert.throws(() => validateEvolutionHistory(broken), /chain is broken/);
});

test("requires current state to match the history tip", () => {
  const history = [first(), second()];
  assert.throws(() => planSkillRollback({
    history, currentVersion: "1.1.0", currentDigest: digest("c"),
    targetVersion: "1.0.0", verifiedDigests: [digest("a")]
  }), /Current version changed/);
});

test("requires an approved and integrity-verified rollback target", () => {
  const pendingBase = createEvolutionHistoryEntry({
    skillId: "ma.research-fusion", version: "1.0.0", digest: digest("a"),
    outcome: "eligible-for-review", qualityScore: 90,
    securityVerdict: "no-known-indicators"
  });
  const approvedCurrent = createEvolutionHistoryEntry({
    skillId: "ma.research-fusion", version: "1.1.0", digest: digest("b"),
    parentVersion: "1.0.0", parentDigest: digest("a"),
    outcome: "approved", humanApproved: true, approvalRef: "review-002",
    qualityScore: 92, securityVerdict: "no-known-indicators"
  });
  const history = [pendingBase, approvedCurrent];
  assert.throws(() => planSkillRollback({
    history, currentVersion: "1.1.0", currentDigest: digest("b"),
    targetVersion: "1.0.0", verifiedDigests: [digest("a")]
  }), /explicit human approval/);
  assert.throws(() => planSkillRollback({
    history: [first(), second()], currentVersion: "1.1.0", currentDigest: digest("b"),
    targetVersion: "1.0.0", verifiedDigests: []
  }), /integrity verification/);
});

test("requires confirmation and produces a non-mutating guarded rollback plan", () => {
  const history = [first(), second()];
  const plan = planSkillRollback({
    history, currentVersion: "1.1.0", currentDigest: digest("b"),
    targetVersion: "1.0.0", verifiedDigests: [digest("a")]
  });
  assert.equal(plan.status, "confirmation-required");
  assert.equal(plan.storageMutationPerformed, false);
  const confirmed = planSkillRollback({
    history, currentVersion: "1.1.0", currentDigest: digest("b"),
    targetVersion: "1.0.0", verifiedDigests: [digest("a")], confirm: true
  });
  assert.equal(confirmed.status, "ready-for-separately-authorized-apply");
  assert.equal(confirmed.expectedCurrentDigest, digest("b"));
  assert.equal(confirmed.activationPerformed, false);
});

test("rejects rolling back to current or an unknown version", () => {
  const history = [first(), second()];
  assert.throws(() => planSkillRollback({
    history, currentVersion: "1.1.0", currentDigest: digest("b"),
    targetVersion: "1.1.0", verifiedDigests: [digest("b")]
  }), /already current/);
  assert.throws(() => planSkillRollback({
    history, currentVersion: "1.1.0", currentDigest: digest("b"),
    targetVersion: "0.8.0", verifiedDigests: [digest("a")]
  }), /not in the recorded history/);
});
