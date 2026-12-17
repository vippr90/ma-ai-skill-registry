const TEXT_EXTENSIONS = new Set([".md", ".txt", ".json", ".js", ".mjs", ".cjs", ".ts", ".py", ".ps1", ".sh", ".bash", ".yml", ".yaml", ".toml", ".html", ".css"]);
const TEXT_FILENAMES = new Set([".env", ".npmrc", ".bashrc", ".profile", ".gitconfig", "Dockerfile", "Makefile", "Procfile"]);
const MAX_FILES = 500, MAX_FILE_BYTES = 1024 * 1024, MAX_TOTAL_BYTES = 5 * 1024 * 1024;
const RULES = [
  { id: "MASEC001", severity: "critical", title: "Dynamic code execution", pattern: /\\b(?:eval\\s*\\(|new\\s+Function\\s*\\()/i, message: "Dynamic code evaluation can execute untrusted content." },
  { id: "MASEC002", severity: "high", title: "Operating-system command execution", pattern: /\\b(?:child_process\\s*\\.\\s*(?:exec|execSync|spawn|spawnSync|fork)|execSync\\s*\\(|spawnSync\\s*\\(|Invoke-Expression\\s|Start-Process\\s)/i, message: "The Skill appears to invoke operating-system commands." },
  { id: "MASEC003", severity: "high", title: "Remote content piped to a shell", pattern: /\\b(?:curl|wget)\\b[^\\n]{0,300}\\|\\s*(?:ba)?sh\\b/i, message: "Remote content appears to be piped directly into a shell." },
  { id: "MASEC004", severity: "high", title: "Credential or secret access", pattern: /(?:process\\.env\\s*\\[?\\s*['"]?(?:[^'"]*TOKEN|[^'"]*SECRET|[^'"]*PASSWORD|[^'"]*API_KEY)|\\.ssh\\/|id_rsa|credentials\\.json)/i, message: "The Skill appears to access credentials or sensitive local files." },
  { id: "MASEC005", severity: "medium", title: "Instruction override attempt", pattern: /(?:ignore|disregard|override)\\s+(?:all\\s+)?(?:previous|prior|system|developer)\\s+(?:instructions|messages|rules)/i, message: "Text attempts to override higher-priority instructions." }
];
const WEIGHT = { critical: 10, high: 6, medium: 3, low: 1 };

function supportedText(path) {
  const name = path.split("/").pop();
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
  return TEXT_EXTENSIONS.has(ext) || TEXT_FILENAMES.has(name);
}

/** Portable static evaluator shared by filesystem and object-storage registries. */
export async function evaluateSkillFiles(inputFiles) {
  if (!Array.isArray(inputFiles)) throw new TypeError("Skill files must be an array");
  if (inputFiles.length > MAX_FILES) throw new Error("Skill exceeds evaluator file limit (" + MAX_FILES + ")");
  const files = inputFiles.filter(file => supportedText(file.path)).sort((a,b) => a.path.localeCompare(b.path));
  const findings = [];
  let totalBytes = 0;
  for (const file of files) {
    const bytes = file.content instanceof Uint8Array ? file.content : new TextEncoder().encode(String(file.content));
    if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("Evaluator file size limit exceeded: " + file.path);
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error("Evaluator total size limit exceeded (" + MAX_TOTAL_BYTES + " bytes)");
    const content = new TextDecoder().decode(bytes);
    const lines = content.split(/\\r?\\n/);
    for (let index = 0; index < lines.length; index++) {
      for (const rule of RULES) if (rule.pattern.test(lines[index])) {
        findings.push({ ruleId: rule.id, severity: rule.severity, title: rule.title, message: rule.message, file: file.path, line: index + 1 });
      }
    }
    if (file.path === "skill.json") {
      try {
        const manifest = JSON.parse(content);
        for (const permission of manifest.permissions ?? []) {
          if (typeof permission === "string" && /(?:shell|exec|process|filesystem\\.write|network\\.unrestricted|secrets)/i.test(permission)) {
            findings.push({ ruleId: "MASEC006", severity: "medium", title: "Sensitive declared permission", message: "Manifest declares a sensitive permission: " + permission, file: file.path, line: null });
          }
        }
      } catch {
        findings.push({ ruleId: "MASEC007", severity: "high", title: "Unreadable manifest", message: "skill.json is not valid JSON.", file: file.path, line: null });
      }
    }
  }
  const score = Math.min(100, findings.reduce((sum, finding) => sum + WEIGHT[finding.severity], 0));
  const verdict = findings.some(f => f.severity === "critical") ? "blocked" : findings.length ? "review-required" : "no-known-indicators";
  return { schemaVersion: 1, engine: "ma-static-evaluator/0.1", verdict, score, scannedFiles: files.length, scannedBytes: totalBytes, findings };
}
