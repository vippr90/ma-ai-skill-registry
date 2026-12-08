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

The evaluator scans supported text files, enforces file-count and size limits, and reports heuristic indicators such as dynamic evaluation, operating-system command execution, remote-download-to-shell patterns, credential access, instruction override attempts, and sensitive declared permissions.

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
- `registry.install(sourceDir)` — validate and copy a package; refuses duplicate IDs; records privacy-preserving local-import provenance.
- `registry.list()` / `registry.get(id)` — discover installed packages.
- `registry.verify(id)` — compare the installed package digest and report the current manifest digest.
- `registry.getProvenance(id)` — inspect import metadata, current digest consistency, and trust receipts; legacy records are explicitly reported as unavailable.
- `registry.enable(id, { trust: true, expectedDigest, acceptFindings? })` — explicit trust + integrity check + static-evaluation gate; records a digest-bound approval receipt.
- `registry.disable(id)` / `registry.remove(id)` — lifecycle management.

## Trust and provenance (v0.3)
Each new installation records the import method (`local-directory`), registry version, import time, package SHA-256, and manifest SHA-256. The absolute source path is intentionally not retained.

Each successful enable operation appends an approval receipt bound to the exact package and manifest digests, the evaluator engine/verdict/score, and a digest of its findings. `getProvenance()` checks whether these records still match the current installed bytes. Disabling a Skill revokes active enablement but preserves the historical approval receipt.

These records are local metadata, **not signed attestations**. A process or user able to modify the registry state file can forge or rewrite them. They establish an auditable local history, not publisher identity or cryptographic non-repudiation. Older installations are reported as `legacy-unavailable`; provenance is never fabricated retroactively.

See [Manifest v1](docs/manifest-v1.md), [Security model](docs/security.md), and [Static evaluation](docs/static-evaluation.md).
