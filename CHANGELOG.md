# Changelog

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
