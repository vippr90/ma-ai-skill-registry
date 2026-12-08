# Security model

## Threat assumptions
A Skill package may be malformed, accidentally dangerous, or actively hostile. Its manifest is untrusted input. Registry installation copies files but never evaluates or executes them.

## Controls
- IDs are constrained to a safe character set and used as one directory component.
- Entry paths must be relative and cannot contain dot segments; resolved entry must remain within the source package.
- Symbolic links and unsupported filesystem entries are rejected while computing integrity.
- Duplicate IDs and existing destinations are not overwritten.
- SHA-256 is computed over sorted relative file paths and file bytes.
- Enabling requires explicit `trust: true`, a caller-supplied reviewed digest, and a fresh integrity check.
- Static evaluation blocks critical indicators and requires explicit acknowledgement for non-critical findings.
- New installs record the import type, package digest, manifest digest, and registry version without storing the absolute source path.
- Successful trust decisions append a receipt bound to the approved package and manifest digests and the evaluator report.
- Provenance inspection compares recorded digests and the latest trust receipt with current installed bytes.
- Optional publisher attestations use Ed25519 signatures over the Skill ID, version, package digest, manifest digest, and issue timestamp.
- A host-owned `TrustStore` controls which publisher public keys are accepted. If an attestation is supplied at install time, an unknown key, invalid signature, or digest/identity mismatch causes installation to fail.
- The signed payload binds the key ID as well as the Skill ID, version, package digest, manifest digest, and issue time. The public attestation is retained and can be re-verified against current bytes with `verifyPublisherAttestation(id, trustStore)`.

## Limitations
- A digest proves byte consistency, not safety.
- Local provenance and trust receipts are unsigned JSON metadata. A hostile local process or user with write access can rewrite them.
- An Ed25519 attestation proves possession/use of a trusted signing key for the stated artifact; it does not prove publisher legal identity, benign behavior, or safe permissions.
- Trust confirmation is an application-level API flag, not cryptographic user authentication.
- The registry is not a sandbox and does not enforce declared permissions.
- Concurrent writers and hostile local filesystem actors remain outside the guarantees of this local registry.
- Existing installations created before v0.3 have no recorded provenance; the API reports this as `legacy-unavailable` rather than inventing history.
- The static evaluator is heuristic and can produce false positives and false negatives.
- Key rotation, revocation distribution, transparency logs, and remote trust-root management are not implemented. The application must distribute and protect trusted public keys independently.

A host must independently authenticate the approver, review Skill content, enforce capabilities/permissions, and execute any future executable component in a separate sandbox. Protect publisher private keys offline or in a dedicated signing service; never commit private keys to the repository.
