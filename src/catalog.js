import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { compareVersions, validateManifest } from "./manifest.js";
import { computeSkillDigests } from "./integrity.js";
import { createSkillAttestation } from "./attestation.js";

const DEFAULT_ALLOWED_HOSTS = ["raw.githubusercontent.com"];
const MAX_ENTRIES = 1000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

function validateHttpsUrl(value, allowedHosts, label) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError(`${label} must be an absolute HTTPS URL`); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) {
    throw new Error(`${label} must use HTTPS without credentials, custom ports, or fragments`);
  }
  if (!allowedHosts.has(url.hostname.toLowerCase())) {
    throw new Error(`${label} host is not allowlisted: ${url.hostname}`);
  }
  return url;
}

function validDigest(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

async function readBoundedBody(response, maxBytes) {
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          await reader.cancel("Catalog exceeds configured size limit");
          throw new Error("Catalog exceeds the configured size limit");
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }
    return Buffer.concat(chunks, total).toString("utf8");
  }
  const body = await response.text();
  if (Buffer.byteLength(body, "utf8") > maxBytes) {
    throw new Error("Catalog exceeds the configured size limit");
  }
  return body;
}

function validateEntry(entry, allowedHosts) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new TypeError("Catalog entry must be an object");
  if (typeof entry.id !== "string" || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(entry.id)) {
    throw new Error("Catalog entry has an invalid Skill ID");
  }
  if (typeof entry.name !== "string" || !entry.name.trim() || entry.name.length > 120) {
    throw new Error(`Catalog entry ${entry.id} has an invalid name`);
  }
  if (typeof entry.version !== "string") throw new Error(`Catalog entry ${entry.id} has no version`);
  compareVersions(entry.version, entry.version);
  if (typeof entry.description !== "string" || entry.description.length > 500) {
    throw new Error(`Catalog entry ${entry.id} has an invalid description`);
  }
  if (!validDigest(entry.packageDigest) || !validDigest(entry.manifestDigest)) {
    throw new Error(`Catalog entry ${entry.id} has invalid SHA-256 digests`);
  }
  const packageUrl = validateHttpsUrl(entry.packageUrl, allowedHosts, `Catalog entry ${entry.id} packageUrl`);
  if (entry.attestation !== undefined && (!entry.attestation || typeof entry.attestation !== "object" || Array.isArray(entry.attestation))) {
    throw new Error(`Catalog entry ${entry.id} has an invalid attestation`);
  }
  return { ...entry, packageUrl: packageUrl.href };
}

/**
 * Fetch and validate a remote metadata catalog. This function never downloads,
 * installs, imports, or executes a Skill package.
 */
export async function fetchRemoteCatalog(catalogUrl, {
  trustStore,
  allowedHosts = DEFAULT_ALLOWED_HOSTS,
  fetchImpl = globalThis.fetch,
  maxBytes = DEFAULT_MAX_BYTES,
  timeoutMs = 10_000
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("A Fetch-compatible fetchImpl is required");
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0 ||
      allowedHosts.some(host => typeof host !== "string" || !host.trim())) {
    throw new TypeError("allowedHosts must be a non-empty array of hostnames");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 10 * 1024 * 1024) {
    throw new RangeError("maxBytes must be between 1 byte and 10 MiB");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    throw new RangeError("timeoutMs must be between 1 and 60000");
  }

  const hostSet = new Set(allowedHosts.map(host => host.toLowerCase()));
  const source = validateHttpsUrl(catalogUrl, hostSet, "Catalog URL");
  const response = await fetchImpl(source.href, {
    method: "GET",
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error("Catalog redirects are not followed; use an explicitly allowlisted canonical URL");
  }
  if (!response.ok) throw new Error(`Catalog request failed with HTTP ${response.status}`);
  const declaredLength = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error("Catalog exceeds the configured size limit");
  }
  const body = await readBoundedBody(response, maxBytes);

  let document;
  try { document = JSON.parse(body); } catch { throw new Error("Catalog response is not valid JSON"); }
  if (!document || typeof document !== "object" || Array.isArray(document) || document.schemaVersion !== 1 ||
      !Array.isArray(document.entries) || document.entries.length > MAX_ENTRIES) {
    throw new Error("Unsupported or invalid catalog schema; expected schemaVersion 1 and at most 1000 entries");
  }

  const seen = new Set();
  const entries = document.entries.map(raw => {
    const entry = validateEntry(raw, hostSet);
    if (seen.has(entry.id)) throw new Error(`Duplicate Skill ID in catalog: ${entry.id}`);
    seen.add(entry.id);
    let publisher = { status: "not-provided", valid: false };
    if (entry.attestation !== undefined) {
      if (!trustStore || typeof trustStore.verify !== "function") {
        publisher = { status: "not-checked", valid: false, reason: "No application TrustStore was provided" };
      } else {
        const check = trustStore.verify(entry.attestation, {
          expectedSkillId: entry.id,
          expectedVersion: entry.version,
          expectedPackageDigest: entry.packageDigest,
          expectedManifestDigest: entry.manifestDigest
        });
        publisher = {
          status: check.valid ? "verified-metadata" : "verification-failed",
          valid: check.valid,
          keyId: check.keyId ?? null,
          reason: check.reason ?? null
        };
      }
    }
    return {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      description: entry.description,
      packageUrl: entry.packageUrl,
      packageDigest: entry.packageDigest,
      manifestDigest: entry.manifestDigest,
      attestation: entry.attestation ?? null,
      publisher
    };
  });

  return {
    schemaVersion: 1,
    sourceUrl: source.href,
    fetchedAt: new Date().toISOString(),
    count: entries.length,
    entries
  };
}


/**
 * Compare validated catalog metadata with installed registry records.
 * Returns candidates only; it never downloads or installs an update.
 */
export function findCatalogUpdates(catalog, installedSkills) {
  if (!catalog || catalog.schemaVersion !== 1 || !Array.isArray(catalog.entries)) {
    throw new TypeError("A validated schemaVersion 1 catalog is required");
  }
  if (!Array.isArray(installedSkills)) throw new TypeError("installedSkills must be an array");
  const installed = new Map();
  for (const item of installedSkills) {
    if (!item || typeof item.id !== "string" || typeof item.version !== "string") {
      throw new TypeError("Each installed Skill must include id and version");
    }
    installed.set(item.id, item);
  }
  return catalog.entries
    .filter(entry => {
      const current = installed.get(entry.id);
      return current && compareVersions(entry.version, current.version) > 0;
    })
    .map(entry => {
      const current = installed.get(entry.id);
      const publisherVerified = entry.publisher?.valid === true &&
        entry.publisher?.status === "verified-metadata";
      return {
        id: entry.id,
        name: entry.name,
        currentVersion: current.version,
        availableVersion: entry.version,
        publisherVerified,
        requiresPublisherReview: !publisherVerified,
        packageDigest: entry.packageDigest,
        manifestDigest: entry.manifestDigest,
        packageUrl: entry.packageUrl
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}


/**
 * Build one signed catalog record from a local Skill directory.
 * The URL is metadata only; this function does not create or upload an archive.
 */
export async function createCatalogEntry({
  skillDirectory,
  packageUrl,
  keyId,
  privateKey,
  allowedHosts = DEFAULT_ALLOWED_HOSTS,
  issuedAt
} = {}) {
  if (typeof skillDirectory !== "string" || !skillDirectory.trim()) {
    throw new TypeError("skillDirectory is required");
  }
  const hostSet = new Set(allowedHosts.map(host => host.toLowerCase()));
  const url = validateHttpsUrl(packageUrl, hostSet, "packageUrl");
  const directory = path.resolve(skillDirectory);
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("Skill source must be a real directory");
  }
  let manifest;
  try {
    manifest = JSON.parse(await fs.readFile(path.join(directory, "skill.json"), "utf8"));
  } catch {
    throw new Error("Skill source must contain a valid skill.json manifest");
  }
  const validation = validateManifest(manifest);
  if (!validation.valid) {
    throw new Error(`Invalid Skill manifest: ${validation.errors.join("; ")}`);
  }
  const entryPath = path.resolve(directory, manifest.entry);
  if (!entryPath.startsWith(directory + path.sep)) {
    throw new Error("Manifest entry is outside the Skill directory");
  }
  const entryStat = await fs.lstat(entryPath).catch(() => null);
  if (!entryStat || !entryStat.isFile() || entryStat.isSymbolicLink()) {
    throw new Error("Manifest entry file is missing or is not a regular file");
  }
  const digests = await computeSkillDigests(directory);
  const attestation = createSkillAttestation({
    keyId,
    privateKey,
    skillId: manifest.id,
    version: manifest.version,
    ...digests,
    ...(issuedAt ? { issuedAt } : {})
  });
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    packageUrl: url.href,
    packageDigest: digests.packageDigest,
    manifestDigest: digests.manifestDigest,
    attestation
  };
}

/** Validate and construct a schemaVersion 1 catalog document for publishing. */
export function createCatalogDocument(entries, { allowedHosts = DEFAULT_ALLOWED_HOSTS } = {}) {
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) {
    throw new TypeError("entries must be an array with at most 1000 records");
  }
  const hostSet = new Set(allowedHosts.map(host => host.toLowerCase()));
  const seen = new Set();
  const validated = entries.map(raw => {
    const entry = validateEntry(raw, hostSet);
    if (seen.has(entry.id)) throw new Error(`Duplicate Skill ID in catalog: ${entry.id}`);
    seen.add(entry.id);
    return entry;
  });
  return { schemaVersion: 1, entries: validated };
}


/**
 * Verify a staged directory against a signed catalog entry, then install it.
 * Downloading and safely extracting archives remain the host application's job.
 */
export async function installCatalogSkill({
  registry,
  entry,
  stagedDirectory,
  trustStore,
  allowedHosts = DEFAULT_ALLOWED_HOSTS
} = {}) {
  if (!registry || typeof registry.install !== "function") {
    throw new TypeError("A compatible SkillRegistry is required");
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new TypeError("A catalog entry is required");
  }
  if (!trustStore || typeof trustStore.verify !== "function") {
    throw new TypeError("A configured TrustStore is required");
  }
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0 ||
      allowedHosts.some(host => typeof host !== "string" || !host.trim())) {
    throw new TypeError("allowedHosts must be a non-empty array of hostnames");
  }
  const validated = validateEntry(entry, new Set(allowedHosts.map(host => host.toLowerCase())));
  const publisher = trustStore.verify(validated.attestation, {
    expectedSkillId: validated.id,
    expectedVersion: validated.version,
    expectedPackageDigest: validated.packageDigest,
    expectedManifestDigest: validated.manifestDigest
  });
  if (!publisher.valid) {
    throw new Error(`Catalog publisher attestation is not trusted: ${publisher.reason}`);
  }
  const actual = await computeSkillDigests(stagedDirectory);
  if (actual.packageDigest !== validated.packageDigest ||
      actual.manifestDigest !== validated.manifestDigest) {
    throw new Error("Staged Skill bytes do not match the signed catalog digests");
  }
  return registry.install(stagedDirectory, {
    attestation: validated.attestation,
    trustStore
  });
}


function readTarString(header, start, length) {
  const bytes = header.subarray(start, start + length);
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end === -1 ? bytes.length : end).toString("utf8");
}

function readTarOctal(header, start, length, label) {
  const raw = readTarString(header, start, length).trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw new Error(`Unsupported tar ${label} encoding`);
  return Number.parseInt(raw, 8);
}

function safeTarSegments(rawName) {
  if (typeof rawName !== "string" || !rawName || rawName.includes("\0") || rawName.includes("\\")) {
    throw new Error("Unsafe archive path");
  }
  if (rawName.startsWith("/") || /^[A-Za-z]:/.test(rawName)) throw new Error("Absolute archive paths are not allowed");
  const name = rawName.endsWith("/") ? rawName.slice(0, -1) : rawName;
  const segments = name.split("/");
  if (!segments.length || segments.some(part =>
    !part || part === "." || part === ".." || /[<>:"|?*]/.test(part) ||
    /[. ]$/.test(part) || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(part)
  )) {
    throw new Error(`Unsafe archive path: ${rawName}`);
  }
  const normalized = segments.join("/");
  if (normalized.toLowerCase() === ".ma-integrity.json" ||
      normalized.toLowerCase() === ".ma-registry.json") {
    throw new Error("Archive contains a reserved Registry metadata path");
  }
  return segments;
}

async function readBoundedBytes(response, maxBytes) {
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          await reader.cancel("Skill archive exceeds configured size limit");
          throw new Error("Skill archive exceeds the configured size limit");
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }
    return Buffer.concat(chunks, total);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new Error("Skill archive exceeds the configured size limit");
  return bytes;
}

async function gunzipBounded(compressed, maxExpandedBytes) {
  const gunzip = createGunzip();
  const stream = Readable.from([compressed]).pipe(gunzip);
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.byteLength;
    if (total > maxExpandedBytes) {
      gunzip.destroy();
      throw new Error("Expanded Skill archive exceeds the configured size limit");
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

async function extractSafeTar(tarBytes, destination, {
  maxFiles,
  maxFileBytes,
  maxExpandedBytes
}) {
  let offset = 0;
  let fileCount = 0;
  let extractedBytes = 0;
  let ended = false;
  const seen = new Set();

  while (offset + 512 <= tarBytes.length) {
    const header = tarBytes.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) {
      if (offset + 1024 > tarBytes.length ||
          !tarBytes.subarray(offset + 512, offset + 1024).every(byte => byte === 0)) {
        throw new Error("Tar archive is missing its two-block end marker");
      }
      if (!tarBytes.subarray(offset + 1024).every(byte => byte === 0)) {
        throw new Error("Unexpected data after tar end marker");
      }
      ended = true;
      break;
    }

    const storedChecksum = readTarOctal(header, 148, 8, "checksum");
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 32 : header[i];
    if (checksum !== storedChecksum) throw new Error("Tar header checksum mismatch");

    const magic = readTarString(header, 257, 6);
    if (magic !== "ustar") throw new Error("Only POSIX ustar archives are supported");
    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const rawName = prefix ? `${prefix}/${name}` : name;
    const type = header[156] === 0 ? "0" : String.fromCharCode(header[156]);
    const size = readTarOctal(header, 124, 12, "size");
    const segments = safeTarSegments(rawName);
    const relative = segments.join("/");
    const key = relative.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate archive path: ${relative}`);
    seen.add(key);
    fileCount++;
    if (fileCount > maxFiles) throw new Error("Skill archive contains too many entries");

    const target = path.resolve(destination, ...segments);
    if (!target.startsWith(destination + path.sep)) throw new Error("Archive path escapes staging directory");

    if (type === "5") {
      if (size !== 0) throw new Error("Tar directory entry must have zero size");
      await fs.mkdir(target, { recursive: true });
    } else if (type === "0") {
      if (size > maxFileBytes) throw new Error(`Archive file exceeds per-file size limit: ${relative}`);
      extractedBytes += size;
      if (extractedBytes > maxExpandedBytes) throw new Error("Expanded Skill archive exceeds the configured size limit");
      const dataStart = offset + 512;
      const dataEnd = dataStart + size;
      if (dataEnd > tarBytes.length) throw new Error("Truncated tar file payload");
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, tarBytes.subarray(dataStart, dataEnd), { flag: "wx", mode: 0o600 });
    } else {
      throw new Error(`Unsupported tar entry type: ${type}`);
    }

    offset += 512 + Math.ceil(size / 512) * 512;
    if (offset > tarBytes.length) throw new Error("Truncated tar archive");
  }
  if (!ended) throw new Error("Tar archive is missing its end marker");
}

async function stageSignedCatalogArchive({
  entry,
  trustStore,
  allowedHosts = DEFAULT_ALLOWED_HOSTS,
  fetchImpl = globalThis.fetch,
  maxArchiveBytes = 10 * 1024 * 1024,
  maxExpandedBytes = 5 * 1024 * 1024,
  maxFiles = 500,
  maxFileBytes = 1024 * 1024,
  timeoutMs = 15_000
} = {}) {
  if (!trustStore || typeof trustStore.verify !== "function") throw new TypeError("A configured TrustStore is required");
  if (typeof fetchImpl !== "function") throw new TypeError("A Fetch-compatible fetchImpl is required");
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0 ||
      allowedHosts.some(host => typeof host !== "string" || !host.trim())) {
    throw new TypeError("allowedHosts must be a non-empty array of hostnames");
  }
  if (!Number.isSafeInteger(maxArchiveBytes) || maxArchiveBytes < 1 || maxArchiveBytes > 50 * 1024 * 1024) {
    throw new RangeError("maxArchiveBytes must be between 1 byte and 50 MiB");
  }
  if (!Number.isSafeInteger(maxExpandedBytes) || maxExpandedBytes < 1 || maxExpandedBytes > 50 * 1024 * 1024) {
    throw new RangeError("maxExpandedBytes must be between 1 byte and 50 MiB");
  }
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > 5000) throw new RangeError("maxFiles must be between 1 and 5000");
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 || maxFileBytes > maxExpandedBytes) {
    throw new RangeError("maxFileBytes must be positive and no greater than maxExpandedBytes");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    throw new RangeError("timeoutMs must be between 1 and 60000");
  }

  const validated = validateEntry(entry, new Set(allowedHosts.map(host => host.toLowerCase())));
  const publisher = trustStore.verify(validated.attestation, {
    expectedSkillId: validated.id,
    expectedVersion: validated.version,
    expectedPackageDigest: validated.packageDigest,
    expectedManifestDigest: validated.manifestDigest
  });
  if (!publisher.valid) throw new Error(`Catalog publisher attestation is not trusted: ${publisher.reason}`);

  const response = await fetchImpl(validated.packageUrl, {
    method: "GET",
    headers: { accept: "application/gzip, application/octet-stream" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error("Skill archive redirects are not followed");
  }
  if (!response.ok) throw new Error(`Skill archive request failed with HTTP ${response.status}`);
  const declaredLength = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxArchiveBytes) {
    throw new Error("Skill archive exceeds the configured size limit");
  }
  const compressed = await readBoundedBytes(response, maxArchiveBytes);
  const tarBytes = await gunzipBounded(compressed, maxExpandedBytes);
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), "ma-skill-stage-"));
  try {
    await extractSafeTar(tarBytes, stage, { maxFiles, maxFileBytes, maxExpandedBytes });
    const actual = await computeSkillDigests(stage);
    if (actual.packageDigest !== validated.packageDigest ||
        actual.manifestDigest !== validated.manifestDigest) {
      throw new Error("Downloaded Skill bytes do not match the signed catalog digests");
    }
    return { stage, validated, publisher };
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Download a signed catalog artifact, safely unpack a bounded ustar.gz package,
 * verify its canonical directory digests, and install it disabled.
 */
export async function downloadAndInstallCatalogSkill(options = {}) {
  const { registry } = options;
  if (!registry || typeof registry.install !== "function") throw new TypeError("A compatible SkillRegistry is required");
  const { stage, validated } = await stageSignedCatalogArchive(options);
  try {
    return await registry.install(stage, {
      attestation: validated.attestation,
      trustStore: options.trustStore
    });
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

/**
 * Download and verify a signed catalog update, then atomically replace the
 * installed version using the Registry's expected-digest guarded update API.
 * The updated Skill is always disabled and requires a fresh trust decision.
 */
export async function downloadAndUpdateCatalogSkill(options = {}) {
  const { registry, expectedCurrentDigest, acceptFindings = false } = options;
  if (!registry || typeof registry.update !== "function") throw new TypeError("A compatible SkillRegistry update() API is required");
  if (typeof expectedCurrentDigest !== "string" || !validDigest(expectedCurrentDigest)) {
    throw new TypeError("A reviewed expectedCurrentDigest is required");
  }
  const { stage, validated } = await stageSignedCatalogArchive(options);
  try {
    return await registry.update(stage, {
      expectedCurrentDigest,
      attestation: validated.attestation,
      trustStore: options.trustStore,
      acceptFindings
    });
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}
