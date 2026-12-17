const ID_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function compareVersions(a, b) {
  const pa = parseVersion(a), pb = parseVersion(b);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  if (pa[3] === pb[3]) return 0;
  if (pa[3] === null) return 1;
  if (pb[3] === null) return -1;
  return pa[3] < pb[3] ? -1 : pa[3] > pb[3] ? 1 : 0;
}
function parseVersion(value) {
  if (typeof value !== "string" || !VERSION_RE.test(value)) throw new TypeError(`Invalid semantic version: ${value}`);
  const m = value.match(VERSION_RE);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? null];
}
function validRange(range) {
  if (range === "*" || range === undefined) return true;
  if (typeof range !== "string" || !range.trim()) return false;
  return range.split(/\s*\|\|\s*/).every(part =>
    part.trim().split(/\s+/).every(token => /^(\^|~|>=|<=|>|<|=)?\d+\.\d+\.\d+$/.test(token))
  );
}
function safeEntry(entry) {
  if (typeof entry !== "string" || !entry.trim()) return false;
  const normalized = entry.replaceAll("\\", "/");
  return !normalized.startsWith("/") && !/^[A-Za-z]:/.test(normalized) && !normalized.split("/").some(part => part === ".." || part === "." || part === "") &&
    !normalized.includes("\0");
}

export function validateManifest(input, { runtimeVersion } = {}) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, errors: ["Manifest must be a JSON object"] };
  if (input.schemaVersion !== 1) errors.push("schemaVersion must equal 1");
  if (typeof input.id !== "string" || !ID_RE.test(input.id)) errors.push("id must be lowercase dot/dash-separated alphanumeric text");
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 120) errors.push("name must be 1-120 characters");
  try { parseVersion(input.version); } catch { errors.push("version must be valid SemVer"); }
  if (typeof input.description !== "string" || !input.description.trim() || input.description.length > 500) errors.push("description must be 1-500 characters");
  if (typeof input.author !== "string" || !input.author.trim()) errors.push("author is required");
  if (typeof input.license !== "string" || !input.license.trim()) errors.push("license is required");
  if (!safeEntry(input.entry)) errors.push("entry must be a safe relative file path");
  if (!input.runtime || typeof input.runtime.name !== "string" || !input.runtime.name.trim()) errors.push("runtime.name is required");
  if (input.runtime && !validRange(input.runtime.version)) errors.push("runtime.version must be a supported simple SemVer range");
  if (runtimeVersion && input.runtime?.version && input.runtime.version !== "*" && !satisfies(runtimeVersion, input.runtime.version)) errors.push("runtime version is incompatible");
  for (const field of ["capabilities", "permissions", "tags"]) {
    if (!Array.isArray(input[field]) || input[field].some(v => typeof v !== "string" || !v.trim()) || new Set(input[field]).size !== input[field].length) {
      errors.push(`${field} must be an array of unique non-empty strings`);
    }
  }
  return { valid: errors.length === 0, errors };
}

export function satisfies(version, range) {
  try {
    parseVersion(version);
    if (range === "*" || range === undefined) return true;
    return range.split(/\s*\|\|\s*/).some(group => group.trim().split(/\s+/).every(token => {
      const m = token.match(/^(\^|~|>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/);
      if (!m) return false;
      const op = m[1] || "=", target = m[2], cmp = compareVersions(version, target);
      if (op === ">=") return cmp >= 0;
      if (op === "<=") return cmp <= 0;
      if (op === ">") return cmp > 0;
      if (op === "<") return cmp < 0;
      if (op === "^") { const [a,b] = target.split(".").map(Number); const [x,y] = version.split(".").map(Number); return cmp >= 0 && (a > 0 ? x === a : b > 0 ? x === 0 && y === b : x === 0 && y === 0); }
      if (op === "~") { const [a,b] = target.split(".").map(Number); const [x,y] = version.split(".").map(Number); return cmp >= 0 && x === a && y === b; }
      return cmp === 0;
    }));
  } catch { return false; }
}
