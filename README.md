# MA-AI Skill Registry

A zero-runtime-dependency Node.js library for validating, cataloguing, installing, and managing trusted MA-AI Skills.

> **Security boundary:** a valid manifest or SHA-256 digest does not make code safe. Skills are data packages until a human explicitly reviews and enables them. This registry does not execute skill code and is not a sandbox.

## Requirements
- Node.js 20+
- No runtime dependencies

## Quick start
```bash
npm test
```

Create a package directory containing `skill.json`:
```json
{
  "schemaVersion": 1,
  "id": "ma.example.hello",
  "name": "Hello Skill",
  "version": "1.0.0",
  "description": "A minimal example skill.",
  "author": "MA",
  "license": "MIT",
  "entry": "SKILL.md",
  "runtime": { "name": "ma-ai", "version": ">=0.1.0" },
  "capabilities": ["text.read"],
  "permissions": [],
  "tags": ["example"]
}
```

Then use the API:
```js
import { SkillRegistry } from "ma-ai-skill-registry";
const registry = new SkillRegistry("./skills");
const result = await registry.install("./examples/hello");
console.log(result.id, result.digest);
await registry.enable(result.id, { trust: true, expectedDigest: result.digest });
```

## API
- `validateManifest(input, options?)` — validate manifest fields and semver constraints.
- `compareVersions(a, b)` — compare semantic versions.
- `SkillRegistry(root)` — local registry.
- `registry.install(sourceDir)` — validate and copy a package; refuses duplicate IDs.
- `registry.list()` / `registry.get(id)` — discover installed packages.
- `registry.enable(id, { trust: true, expectedDigest })` — explicit trust + integrity check.
- `registry.disable(id)` — disable without deleting.
- `registry.remove(id)` — remove an installed package.

## Design guarantees
- Strict IDs and relative entry paths; traversal and symlinks are rejected.
- Duplicate IDs are rejected rather than silently overwritten.
- Installed package digest is recomputed before enabling.
- Enable requires explicit `trust: true` and the digest the caller reviewed.
- Registry state is stored locally; no network access or code execution.

See [Manifest v1](docs/manifest-v1.md) and [Security model](docs/security.md).
