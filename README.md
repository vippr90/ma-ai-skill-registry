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
- `computeSkillDigests(directory)` — compute the Registry's canonical package and manifest SHA-256 digests for a publisher build/signing pipeline.
- `createSkillAttestation(options)` — create an Ed25519 signature over a Skill ID, version, package digest, manifest digest, and issue time.
- `verifySkillAttestation(attestation, options)` — verify a signature and optional expected artifact identity.
- `new TrustStore().addKey({ keyId, publicKey })` — application-owned allowlist of trusted Ed25519 publisher keys.
- `new SkillRegistry(root)` — local registry.
- `registry.install(sourceDir, { attestation?, trustStore? })` — validate/copy a package; if an attestation is supplied, require a trusted key and exact digest match.
- `registry.list()` / `registry.get(id)` — discover installed packages.
- `registry.verify(id)` / `registry.getProvenance(id)` — inspect package integrity, local import metadata, publisher attestation record, and trust receipts.
- `registry.verifyPublisherAttestation(id, trustStore)` — re-verify the recorded Ed25519 signature against the current installed bytes and an application-owned trusted key.
- `registry.enable(id, { trust: true, expectedDigest, acceptFindings? })` — explicit local trust + integrity check + static-evaluation gate; records a digest-bound approval receipt.
- `registry.disable(id)` / `registry.remove(id)` — lifecycle management.
- `fetchRemoteCatalog(url, options?)` — retrieve and verify remote catalog metadata only.
- `createCatalogEntry(options)` / `createCatalogDocument(entries)` — build signed publisher metadata from a local Skill directory.
- `findCatalogUpdates(catalog, installedSkills)` — compare catalog versions with local installations; reports candidates without installing.
- `installCatalogSkill({ registry, entry, stagedDirectory, trustStore })` — verify publisher signature and staged directory digests before installation.
- `downloadAndInstallCatalogSkill(options)` — download a signed `.tar.gz` package, safely extract bounded POSIX ustar entries, verify directory digests, and install disabled.
- `findCatalogUpdates(catalog, installedSkills)` — compare validated catalog metadata with installed versions; reports candidates and publisher-review status, but never installs.

## Remote catalog (v0.4)

```js
import { fetchRemoteCatalog, TrustStore } from "ma-ai-skill-registry";

const trustStore = new TrustStore().addKey({
  keyId: "publisher-2026",
  publicKey: process.env.MA_SKILL_PUBLISHER_PUBLIC_KEY
});

const catalog = await fetchRemoteCatalog(
  "https://raw.githubusercontent.com/ORG/REPO/main/catalog.json",
  { trustStore, allowedHosts: ["raw.githubusercontent.com"] }
);
console.log(catalog.entries);
```

Hosts can use `installCatalogSkill()` only after their downloader safely stages a package directory; the helper verifies the signed catalog record and canonical directory/manifest digests before calling Registry install. It never downloads or extracts an archive.\n\nPublishers can use `createCatalogEntry({ skillDirectory, packageUrl, keyId, privateKey })` to compute the canonical directory/manifest digests and sign a catalog record with Ed25519, then `createCatalogDocument(entries)` to validate the schema and reject duplicate Skill IDs. These helpers do not build or upload archives; publishers must host the corresponding package separately.

The catalog client retrieves metadata only. It never downloads, installs, imports, or executes a package. HTTPS URLs must use explicitly allowlisted hosts; redirects are rejected; responses are size-limited; schema, IDs, versions, and SHA-256 fields are validated; duplicate Skill IDs are rejected. Publisher signatures are checked against the host application TrustStore and the exact identity/digest claims in each catalog record. A `verified-metadata` result verifies signed digest claims only; the actual package bytes must still be downloaded and hashed by a future downloader before installation.

## Trust and provenance (v0.3)
Each new installation records the import method (`local-directory`), registry version, import time, package SHA-256, and manifest SHA-256. The absolute source path is intentionally not retained.

Each successful enable operation appends an approval receipt bound to the exact package and manifest digests, the evaluator engine/verdict/score, and a digest of its findings. `getProvenance()` checks whether these records still match the current installed bytes. Disabling a Skill revokes active enablement but preserves the historical approval receipt.

Publishers may optionally attach an Ed25519 attestation. The host application maintains the trusted public-key allowlist and passes a `TrustStore` during installation. A supplied but invalid or untrusted attestation causes installation to fail. Unsigned local imports remain possible and are explicitly labelled `not-provided`.

These local receipts are not signed attestations and do not establish publisher identity. A process able to modify the registry state file can rewrite local audit metadata. An Ed25519 publisher attestation proves that a trusted private key signed the stated artifact digests; it does not prove that the Skill is safe. Protect publisher private keys and distribute trusted public keys through an independently authenticated channel.

Older installations are reported as `legacy-unavailable`; provenance is never fabricated retroactively.

See [Manifest v1](docs/manifest-v1.md), [Remote catalog format](docs/catalog-format.md), [Security model](docs/security.md), and [Static evaluation](docs/static-evaluation.md).
