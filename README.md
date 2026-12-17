# MA-AI Skill Registry

A zero-runtime-dependency Node.js library for validating, evaluating, cataloguing, installing, and managing MA-AI Skills.

> **Security boundary:** a valid manifest or SHA-256 digest does not make code safe. Skills remain disabled until a human explicitly reviews and enables them. The registry does not execute Skill code and is not a sandbox.

## Requirements
- Node.js 20+
- No runtime dependencies

## Quick start
Run `npm test`.

## Static evaluation (v0.2)
```js
import { evaluateSkillDirectory } from "ma-ai-skill-registry";
const report = await evaluateSkillDirectory("./my-skill");
console.log(report.verdict, report.findings);
```

The evaluator scans supported text files only, enforces file-count and size limits, and reports heuristic indicators such as dynamic evaluation, operating-system command execution, remote-download-to-shell patterns, credential access, instruction override attempts, and sensitive declared permissions.

Verdicts:
- `blocked`: critical indicator detected; do not enable.
- `review-required`: one or more indicators need human review.
- `no-known-indicators`: no configured patterns matched; **not** a safety certification.

The evaluator is static and heuristic. It does not resolve aliases, follow runtime data flow, inspect every binary or generated artifact, or prove that a Skill is safe. False positives and false negatives are possible. Findings must be reviewed in context.

## Registry API
- `validateManifest(input, options?)` — validate manifest fields and SemVer constraints.
- `compareVersions(a, b)` / `satisfies(version, range)` — SemVer helpers.
- `evaluateSkillDirectory(path)` — static heuristic report; never executes package content.
- `new SkillRegistry(root)` — local registry.
- `registry.install(sourceDir)` — validate and copy a package; refuses duplicate IDs.
- `registry.list()` / `registry.get(id)` — discover installed packages.
- `registry.enable(id, { trust: true, expectedDigest, acceptFindings? })` — explicit trust + integrity check + static-evaluation gate. Critical findings always block; `acceptFindings: true` is required to acknowledge non-critical findings after review.
- `registry.disable(id)` / `registry.remove(id)` — lifecycle management.

See [Manifest v1](docs/manifest-v1.md), [Security model](docs/security.md), and [Static evaluation](docs/static-evaluation.md).


## Cloud object-storage registry

The same manifest, static evaluator and trust lifecycle can run in a Cloudflare Worker:
- `R2SkillStorage(bucket)` adapts an existing R2 bucket binding; it creates no bucket and provisions no paid resource.
- `CloudSkillRegistry(storage)` stores immutable package objects under digest-addressed keys and writes the catalogue descriptor last.
- `install({ manifest, files })`, `list()`, `get(id)`, `verify(id)`, `evaluate(id)`, `enable(id, options)`, `disable(id)`, and `remove(id)` are available without Node filesystem APIs.
- Skills remain disabled after installation. Enabling requires explicit trust, matching SHA-256 integrity, and a static-evaluation review. This does not execute Skills or certify them as safe.

The object-storage adapter expects a bucket binding supplied by the host Worker. It does not create or configure an R2 bucket. R2 availability, account eligibility, and billing must be verified before binding a production bucket. Object storage does not provide a cross-object transaction; concurrent installs of the same Skill ID must be serialized by the caller until a transactional catalogue store is added.


## Skill quality lint (advisory)

`evaluateSkillQuality({ manifest, entryContent })` checks whether instructions are operationally complete: purpose, activation conditions, inputs, steps, outputs, safety boundaries, error handling, examples and scope limits. It returns a 0–100 score, a verdict (`strong`, `needs-improvement`, or `insufficient`), per-check results and concrete recommendations.

Cloud installs include an advisory quality snapshot. `loadEnabled()` recalculates quality from the integrity-verified entry file and returns the fresh report to the host. Quality does not grant trust or capabilities, does not override static security findings, and is not a safety certification. Low-quality Skills remain visible for human improvement rather than being silently discarded.


## Skill benchmark comparison

`evaluateSkillBenchmark({ sourceSkillIds, compositeSkillId, tasks, thresholds })` compares externally measured runs of source Skills and a composition on identical task IDs. Each task must include exactly one run per Skill with accuracy (0–100), duration in milliseconds, consistently measured resource units, and error count. The baseline selects the strongest source Skill per task (accuracy first, then errors, latency and resource use), so a composition must beat a demanding reference rather than a weak average.

The advisory verdict is `better`, `worse` or `inconclusive`. A positive verdict requires accuracy not to regress beyond tolerance, no increase in errors, and either a meaningful accuracy gain or a configured efficiency gain. The evaluator consumes supplied measurements only: it does not execute Skills, collect telemetry, certify safety, publish, or activate anything. Use representative tasks and repeat measurements before making a release decision.

## Skill evolution decision engine

`evaluateSkillEvolution({ skillId, currentVersion, candidateVersion, benchmark, qualityBefore, qualityAfter, securityBefore, securityAfter, changeSummary })` turns supplied benchmark, quality and static-security reports into a conservative revision decision. It requires a strictly newer semantic version, rejects benchmark or quality regressions and static-security regressions (including rising finding scores), and holds inconclusive evidence. Task-level regressions become targeted revision notes, while the current version is retained as the rollback target.

The only positive outcome is `eligible-for-review`; it is not approval or promotion. The engine does not edit Skill files, execute Skills, collect telemetry, perform rollback, publish, install, grant trust, or activate. Rollback remains a separately authorized registry operation. Quality and static security remain advisory rather than safety certifications.

## Skill evolution history and guarded rollback

- `createEvolutionHistoryEntry(input)` creates an immutable version record containing the package SHA-256 digest, parent version/digest, benchmark outcome, quality score, static-security verdict and explicit human-approval evidence.
- `appendEvolutionHistory(history, entry)` returns a new append-only history and rejects duplicate versions/digests, mixed Skill IDs and broken parent links.
- `validateEvolutionHistory(history)` checks the complete version chain.
- `planSkillRollback({ history, currentVersion, currentDigest, targetVersion, verifiedDigests, confirm })` creates a guarded rollback plan only when the target is older, explicitly human-approved and integrity-verified. It binds the plan to the expected current digest to detect concurrent changes.
- A plan is not an applied rollback: this module does not write registry descriptors, modify object storage, or enable/trust a Skill. The caller must re-check the current digest and re-verify the target immediately before any separately authorized apply. Restoring a version does not automatically reactivate it.
- The history helpers are storage-agnostic and currently operate on supplied records; durable history persistence and atomic descriptor switching require a transactional storage backend and are not enabled by this change.
