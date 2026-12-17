# Skill Manifest v1

A Skill package is a directory with a UTF-8 JSON file named `skill.json` and the entry document declared by `entry`.

## Required fields

| Field | Type | Meaning |
|---|---|---|
| schemaVersion | integer | Must be `1` |
| id | string | Stable lowercase ID, e.g. `ma.vendor.skill-name` |
| name | string | Human-readable name, 1-120 chars |
| version | string | Semantic version |
| description | string | Short purpose, 1-500 chars |
| author | string | Publisher label |
| license | string | SPDX identifier or descriptive license |
| entry | string | Safe relative path to the skill instructions |
| runtime.name | string | Host runtime identifier |
| runtime.version | string | Supported simple SemVer range |
| capabilities | string[] | Declared capability labels |
| permissions | string[] | Requested permissions; informational until host policy evaluates them |
| tags | string[] | Discovery tags |

## Runtime range subset

The first implementation supports exact versions, `*`, `>`, `>=`, `<`, `<=`, `^`, `~`, whitespace-separated AND, and `||` OR. It is intentionally not a complete npm semver implementation.

## Example

See [examples/hello-skill/skill.json](../examples/hello-skill/skill.json).


## Quality guidance

The entry document should be executable as an operational procedure, even though the Registry itself does not execute it. Include clear purpose, activation conditions, required inputs, numbered steps, expected outputs, safety/permission boundaries, error handling, examples and explicit scope limits. The quality linter checks for these sections and returns improvement guidance; it is advisory and separate from security evaluation.
