# Changelog

## 0.5.0 - 2026-12-08
- Add signed, digest-guarded Skill updates with staged verification, static-evaluation gates, atomic directory replacement, rollback on state-commit failure, and bounded update history.
- Updated packages are always disabled and require a fresh trust decision; previous approval receipts remain historical and do not authorize the new bytes.
- Add a signed remote catalog archive update pipeline using the bounded gzip/ustar extractor.
- Correct Registry provenance metadata to report the actual package release version.

## 0.4.0 - 2026-12-08
- Correct installation provenance to record the actual Registry package version (0.4.0).
- Add bounded HTTPS-only remote catalog metadata retrieval with host allowlists, redirect rejection, timeouts, and response size limits.
- Validate catalog schema, Skill IDs, SemVer, package URLs, SHA-256 digests, and duplicate IDs.
- Verify Ed25519 publisher attestations against host-owned TrustStore keys and exact catalog digest claims.
- Add signed catalog publishing helpers for local Skill directories and schema-validated catalog documents.
- Add staged-directory installation gated by trusted publisher signature and exact canonical digests.
- Add a bounded gzip/ustar downloader and extractor that rejects traversal, links, special files, reserved metadata paths, and oversized archives before installation.
- Add installed-version update discovery without automatic installation.
- Enforce catalog response size limits while streaming, before buffering oversized responses.
- Keep remote catalog discovery metadata-only; no package download, installation, import, or execution.

## 0.3.0 - 2026-12-08
- Record privacy-preserving installation provenance for new Skills.
- Add digest-bound trust approval receipts and preserve approval history across disable operations.
- Add provenance inspection with current-byte consistency checks and explicit legacy handling.
- Add canonical package/manifest digest helper and optional Ed25519 publisher attestations, with signed key-ID binding and re-verification against current installed bytes.
- Add an application-owned TrustStore; supplied attestations must verify against trusted keys and exact installed digests.
- Document that local receipts are not signed attestations or publisher identity proofs.

## 0.2.0 - 2026-12-08
- Add static-only Skill evaluator with bounded text-file scanning and heuristic risk findings.
- Add registry evaluation API and activation gate: critical indicators block; non-critical findings require explicit human acknowledgement.
- Document evaluator rules, limitations, and review requirements.

## 0.1.0
- Initial local Skill registry.
- Manifest validation and SemVer range subset.
- Install, list, inspect, verify, enable, disable, and remove lifecycle.
- SHA-256 integrity checks and explicit trust gate.
