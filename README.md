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


## Deep security scanning

When a `skills/` directory is added or changed, GitHub Actions runs a separate static-only scan with NVIDIA SkillSpector. The workflow pins the scanner source to a reviewed commit, uses Python 3.13, disables LLM analysis, requires no model/API credentials, and preserves a JSON report as a workflow artifact. The existing in-process evaluator remains the fast first gate; SkillSpector is a second independent analyzer, not a safety certification. See [the workflow](.github/workflows/skillspector.yml).
