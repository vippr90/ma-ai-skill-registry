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
- Tampering after installation causes enable to fail.

## Limitations
- A digest proves byte consistency, not publisher identity, provenance, or safety.
- Trust confirmation is an application-level API flag, not cryptographic user authentication.
- The registry is not a sandbox and does not enforce declared permissions.
- Installed state is local JSON; concurrent writers and hostile local filesystem actors are outside v0.1's guarantees.
- The package format does not yet support signed attestations or remote catalog trust roots.

A host must independently authenticate the approver, review Skill content, enforce capabilities/permissions, and execute any future executable component in a separate sandbox.


Quality is evaluated separately from manifest validity and security. A complete Skill should document its purpose, activation conditions, inputs, steps, outputs, safety constraints, error handling, examples and scope limits. See the advisory quality linter in the README.
