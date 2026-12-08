# Static Skill Evaluation

## Purpose
Provide a repeatable first-pass static review before a human enables a Skill. The evaluator does not execute, import, or install dependencies from the inspected package.

## Current checks
| Rule | Severity | Indicator |
|---|---|---|
| MASEC001 | Critical | Dynamic code evaluation |
| MASEC002 | High | Operating-system command execution |
| MASEC003 | High | Remote content piped to a shell |
| MASEC004 | High | Credential or sensitive local-file access |
| MASEC005 | Medium | Attempt to override higher-priority instructions |
| MASEC006 | Medium | Sensitive declared manifest permission |
| MASEC007 | High | Invalid JSON manifest |

## Limits
- Supported text files only; binary assets are not inspected.
- Maximum 500 scanned text files, 1 MiB per file, 5 MiB total.
- Heuristic patterns can miss obfuscated, indirect, encoded, generated, or runtime behavior.
- A clean report is not proof of safety and does not establish publisher identity or provenance.
- This is not a sandbox, malware scanner, dependency audit, or permission enforcement layer.

Always review the complete Skill and its provenance. Treat every finding as a lead to investigate, not as a final verdict. Never execute a Skill merely because the evaluator reports no-known-indicators.
