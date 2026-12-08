import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  TrustStore,
  createSkillAttestation,
  fetchRemoteCatalog
} from "../src/index.js";

const catalogUrl = "https://raw.githubusercontent.com/example/catalog/main/index.json";
const packageUrl = "https://raw.githubusercontent.com/example/skills/main/demo.zip";
const packageDigest = "a".repeat(64);
const manifestDigest = "b".repeat(64);

function response(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => headers[name.toLowerCase()] ?? null },
    text: async () => body
  };
}
function entry(overrides = {}) {
  return {
    id: "ma.demo.skill",
    name: "Demo Skill",
    version: "1.2.3",
    description: "A catalog fixture",
    packageUrl,
    packageDigest,
    manifestDigest,
    ...overrides
  };
}
function document(entries = [entry()]) {
  return JSON.stringify({ schemaVersion: 1, entries });
}

test("fetches and validates catalog metadata without downloading packages", async () => {
  let requested;
  const result = await fetchRemoteCatalog(catalogUrl, {
    fetchImpl: async (url, options) => {
      requested = { url, options };
      return response(document());
    }
  });
  assert.equal(result.count, 1);
  assert.equal(result.entries[0].id, "ma.demo.skill");
  assert.equal(result.entries[0].publisher.status, "not-provided");
  assert.equal(requested.url, catalogUrl);
  assert.equal(requested.options.redirect, "manual");
  assert.equal(requested.options.method, "GET");
});

test("verifies publisher attestation against catalog identity and digest claims", async () => {
  const pair = generateKeyPairSync("ed25519");
  const trustStore = new TrustStore().addKey({ keyId: "publisher", publicKey: pair.publicKey });
  const attestation = createSkillAttestation({
    keyId: "publisher",
    privateKey: pair.privateKey,
    skillId: "ma.demo.skill",
    version: "1.2.3",
    packageDigest,
    manifestDigest,
    issuedAt: "2026-12-08T00:00:00.000Z"
  });
  const result = await fetchRemoteCatalog(catalogUrl, {
    trustStore,
    fetchImpl: async () => response(document([entry({ attestation })]))
  });
  assert.equal(result.entries[0].publisher.status, "verified-metadata");
  assert.equal(result.entries[0].publisher.valid, true);
  assert.deepEqual(result.entries[0].attestation, attestation);
});

test("rejects a valid signature whose identity or digest claims do not match the catalog entry", async () => {
  const pair = generateKeyPairSync("ed25519");
  const trustStore = new TrustStore().addKey({ keyId: "publisher", publicKey: pair.publicKey });
  const attestation = createSkillAttestation({
    keyId: "publisher",
    privateKey: pair.privateKey,
    skillId: "ma.other.skill",
    version: "1.2.3",
    packageDigest,
    manifestDigest,
    issuedAt: "2026-12-08T00:00:00.000Z"
  });
  const result = await fetchRemoteCatalog(catalogUrl, {
    trustStore,
    fetchImpl: async () => response(document([entry({ attestation })]))
  });
  assert.equal(result.entries[0].publisher.status, "verification-failed");
  assert.equal(result.entries[0].publisher.valid, false);
});

test("marks unsigned or unverifiable publisher metadata as untrusted", async () => {
  const result = await fetchRemoteCatalog(catalogUrl, {
    fetchImpl: async () => response(document([entry({ attestation: { keyId: "unknown" } })]))
  });
  assert.equal(result.entries[0].publisher.status, "not-checked");
  assert.equal(result.entries[0].publisher.valid, false);
});

test("rejects catalog URLs that are not HTTPS or not allowlisted", async () => {
  const fetchImpl = async () => response(document());
  await assert.rejects(fetchRemoteCatalog("http://raw.githubusercontent.com/a.json", { fetchImpl }), /HTTPS/);
  await assert.rejects(fetchRemoteCatalog("https://evil.example/a.json", { fetchImpl }), /not allowlisted/);
});

test("rejects package URLs outside the explicit host allowlist", async () => {
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, {
      fetchImpl: async () => response(document([entry({ packageUrl: "https://evil.example/payload.zip" })]))
    }),
    /not allowlisted/
  );
});

test("does not follow redirects", async () => {
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, { fetchImpl: async () => response("", { status: 302 }) }),
    /redirects are not followed/
  );
});

test("enforces response size limits", async () => {
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, {
      maxBytes: 10,
      fetchImpl: async () => response(document())
    }),
    /size limit/
  );
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, {
      maxBytes: 100,
      fetchImpl: async () => response("", { headers: { "content-length": "1000" } })
    }),
    /size limit/
  );
});

test("rejects unsupported schema, malformed entries and duplicate IDs", async () => {
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, { fetchImpl: async () => response(JSON.stringify({ schemaVersion: 2, entries: [] })) }),
    /Unsupported or invalid catalog schema/
  );
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, { fetchImpl: async () => response(document([entry(), entry()])) }),
    /Duplicate Skill ID/
  );
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, { fetchImpl: async () => response(document([entry({ packageDigest: "bad" })])) }),
    /invalid SHA-256/
  );
});

test("rejects invalid HTTP status and non-JSON responses", async () => {
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, { fetchImpl: async () => response("", { status: 503 }) }),
    /HTTP 503/
  );
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, { fetchImpl: async () => response("<html>not json</html>") }),
    /not valid JSON/
  );
});

test("rejects URL credentials, custom ports and fragments", async () => {
  const fetchImpl = async () => response(document());
  await assert.rejects(fetchRemoteCatalog("https://user:pass@raw.githubusercontent.com/a.json", { fetchImpl }), /credentials/);
  await assert.rejects(fetchRemoteCatalog("https://raw.githubusercontent.com:444/a.json", { fetchImpl }), /custom ports/);
  await assert.rejects(fetchRemoteCatalog("https://raw.githubusercontent.com/a.json#fragment", { fetchImpl }), /fragments/);
});


test("finds only newer versions and flags unsigned publishers for review", async () => {
  const { findCatalogUpdates } = await import("../src/index.js");
  const catalog = {
    schemaVersion: 1,
    entries: [
      { ...entry(), publisher: { status: "not-provided", valid: false } },
      { ...entry({ id: "ma.same.skill", version: "1.0.0" }), publisher: { status: "verified-metadata", valid: true } },
      { ...entry({ id: "ma.downgrade.skill", version: "1.0.0" }), publisher: { status: "verified-metadata", valid: true } }
    ]
  };
  const updates = findCatalogUpdates(catalog, [
    { id: "ma.demo.skill", version: "1.0.0" },
    { id: "ma.same.skill", version: "1.0.0" },
    { id: "ma.downgrade.skill", version: "2.0.0" }
  ]);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].availableVersion, "1.2.3");
  assert.equal(updates[0].publisherVerified, false);
  assert.equal(updates[0].requiresPublisherReview, true);
});

test("marks signed update metadata as publisher-verified but never installs it", async () => {
  const { findCatalogUpdates } = await import("../src/index.js");
  const updates = findCatalogUpdates({
    schemaVersion: 1,
    entries: [{ ...entry(), publisher: { status: "verified-metadata", valid: true } }]
  }, [{ id: "ma.demo.skill", version: "1.0.0" }]);
  assert.equal(updates[0].publisherVerified, true);
  assert.equal(updates[0].requiresPublisherReview, false);
});


test("aborts oversized streamed catalog bodies before buffering the full response", async () => {
  let cancelled = false;
  let index = 0;
  const chunks = [Buffer.from("x".repeat(60)), Buffer.from("y".repeat(60))];
  const streamedResponse = {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader() {
        return {
          async read() {
            if (index >= chunks.length) return { done: true };
            return { done: false, value: chunks[index++] };
          },
          async cancel() { cancelled = true; },
          releaseLock() {}
        };
      }
    }
  };
  await assert.rejects(
    fetchRemoteCatalog(catalogUrl, {
      maxBytes: 100,
      fetchImpl: async () => streamedResponse
    }),
    /size limit/
  );
  assert.equal(cancelled, true);
  assert.equal(index, 2);
});


test("creates a signed catalog entry from a local Skill and validates a publishable document", async t => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createCatalogEntry, createCatalogDocument } = await import("../src/index.js");
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ma-catalog-publish-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  await fs.writeFile(path.join(base, "skill.json"), JSON.stringify({
    schemaVersion: 1,
    id: "ma.publisher.demo",
    name: "Publisher Demo",
    version: "1.0.0",
    description: "A signed catalog fixture",
    author: "MA",
    license: "MIT",
    entry: "SKILL.md",
    runtime: { name: "ma-ai", version: "*" },
    capabilities: [],
    permissions: [],
    tags: ["demo"]
  }, null, 2));
  await fs.writeFile(path.join(base, "SKILL.md"), "# Publisher demo\n");
  const pair = generateKeyPairSync("ed25519");
  const entry = await createCatalogEntry({
    skillDirectory: base,
    packageUrl: "https://raw.githubusercontent.com/example/skills/main/publisher-demo.zip",
    keyId: "publisher",
    privateKey: pair.privateKey,
    issuedAt: "2026-12-08T00:00:00.000Z"
  });
  const catalog = createCatalogDocument([entry]);
  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.entries[0].id, "ma.publisher.demo");
  const trustStore = new TrustStore().addKey({ keyId: "publisher", publicKey: pair.publicKey });
  const loaded = await fetchRemoteCatalog(catalogUrl, {
    trustStore,
    fetchImpl: async () => response(JSON.stringify(catalog))
  });
  assert.equal(loaded.entries[0].publisher.status, "verified-metadata");
  assert.equal(loaded.entries[0].publisher.valid, true);
});

test("catalog document builder rejects duplicate Skill IDs", async () => {
  const { createCatalogDocument } = await import("../src/index.js");
  const duplicate = entry();
  assert.throws(() => createCatalogDocument([duplicate, duplicate]), /Duplicate Skill ID/);
});


test("installs only a staged directory whose bytes match a trusted signed catalog entry", async t => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createCatalogEntry, installCatalogSkill } = await import("../src/index.js");
  const { SkillRegistry } = await import("../src/index.js");
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ma-catalog-install-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, "source");
  const registryRoot = path.join(base, "registry");
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, "skill.json"), JSON.stringify({
    schemaVersion: 1,
    id: "ma.publisher.install",
    name: "Install Fixture",
    version: "1.0.0",
    description: "A staged install fixture",
    author: "MA",
    license: "MIT",
    entry: "SKILL.md",
    runtime: { name: "ma-ai", version: "*" },
    capabilities: [],
    permissions: [],
    tags: ["test"]
  }, null, 2));
  await fs.writeFile(path.join(source, "SKILL.md"), "# Install fixture\n");
  const pair = generateKeyPairSync("ed25519");
  const trustStore = new TrustStore().addKey({ keyId: "publisher", publicKey: pair.publicKey });
  const entry = await createCatalogEntry({
    skillDirectory: source,
    packageUrl: "https://raw.githubusercontent.com/example/skills/main/install.zip",
    keyId: "publisher",
    privateKey: pair.privateKey,
    issuedAt: "2026-12-08T00:00:00.000Z"
  });
  const registry = new SkillRegistry(registryRoot);
  const installed = await installCatalogSkill({ registry, entry, stagedDirectory: source, trustStore });
  assert.equal(installed.id, "ma.publisher.install");
  assert.equal(installed.enabled, false);
  const provenance = await registry.getProvenance(installed.id);
  assert.equal(provenance.provenance.publisherAttestation.status, "verified-at-install");
});

test("rejects staged package bytes that differ from signed catalog digests", async t => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createCatalogEntry, installCatalogSkill, SkillRegistry } = await import("../src/index.js");
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ma-catalog-tamper-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, "source");
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, "skill.json"), JSON.stringify({
    schemaVersion: 1, id: "ma.publisher.tamper", name: "Tamper Fixture", version: "1.0.0",
    description: "A tamper fixture", author: "MA", license: "MIT", entry: "SKILL.md",
    runtime: { name: "ma-ai", version: "*" }, capabilities: [], permissions: [], tags: []
  }));
  await fs.writeFile(path.join(source, "SKILL.md"), "# Original\n");
  const pair = generateKeyPairSync("ed25519");
  const trustStore = new TrustStore().addKey({ keyId: "publisher", publicKey: pair.publicKey });
  const entry = await createCatalogEntry({
    skillDirectory: source,
    packageUrl: "https://raw.githubusercontent.com/example/skills/main/tamper.zip",
    keyId: "publisher",
    privateKey: pair.privateKey
  });
  await fs.appendFile(path.join(source, "SKILL.md"), "tampered\n");
  const registry = new SkillRegistry(path.join(base, "registry"));
  await assert.rejects(
    installCatalogSkill({ registry, entry, stagedDirectory: source, trustStore }),
    /do not match the signed catalog digests/
  );
  assert.equal((await registry.list()).length, 0);
});


test("publisher cannot sign a Skill whose manifest entry file is missing", async t => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createCatalogEntry } = await import("../src/index.js");
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ma-catalog-missing-entry-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  await fs.writeFile(path.join(base, "skill.json"), JSON.stringify({
    schemaVersion: 1, id: "ma.publisher.missing", name: "Missing Entry", version: "1.0.0",
    description: "Missing entry fixture", author: "MA", license: "MIT", entry: "SKILL.md",
    runtime: { name: "ma-ai", version: "*" }, capabilities: [], permissions: [], tags: []
  }));
  const pair = generateKeyPairSync("ed25519");
  await assert.rejects(createCatalogEntry({
    skillDirectory: base,
    packageUrl: "https://raw.githubusercontent.com/example/skills/main/missing.zip",
    keyId: "publisher",
    privateKey: pair.privateKey
  }), /entry file is missing/);
});


function tarHeader(name, size, type = "0") {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  const octal = (value, offset, length) => {
    header.write(value.toString(8).padStart(length - 1, "0") + "\0", offset, length, "ascii");
  };
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

function tarFile(name, content, type = "0") {
  const data = Buffer.from(content);
  const header = tarHeader(name, type === "5" ? 0 : data.length, type);
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, type === "5" ? Buffer.alloc(0) : data, padding]);
}

function tarGzip(entries) {
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

async function signedFixture(t, id = "ma.archive.demo") {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createCatalogEntry, computeSkillDigests } = await import("../src/index.js");
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ma-archive-installer-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, "source");
  await fs.mkdir(source);
  const manifest = {
    schemaVersion: 1, id, name: "Archive Demo", version: "1.0.0",
    description: "Safe archive fixture", author: "MA", license: "MIT", entry: "SKILL.md",
    runtime: { name: "ma-ai", version: "*" }, capabilities: [], permissions: [], tags: ["test"]
  };
  const manifestText = JSON.stringify(manifest, null, 2);
  const skillText = "# Archive Demo\n";
  await fs.writeFile(path.join(source, "skill.json"), manifestText);
  await fs.writeFile(path.join(source, "SKILL.md"), skillText);
  const pair = generateKeyPairSync("ed25519");
  const trustStore = new TrustStore().addKey({ keyId: "archive-publisher", publicKey: pair.publicKey });
  const entry = await createCatalogEntry({
    skillDirectory: source,
    packageUrl: "https://raw.githubusercontent.com/example/skills/main/archive-demo.tar.gz",
    keyId: "archive-publisher",
    privateKey: pair.privateKey,
    issuedAt: "2026-12-08T00:00:00.000Z"
  });
  const archive = tarGzip([
    tarFile("skill.json", manifestText),
    tarFile("SKILL.md", skillText)
  ]);
  return { base, source, entry, trustStore, archive, pair, manifestText, skillText };
}

test("downloads, safely extracts, verifies and installs a signed ustar.gz Skill", async t => {
  const { entry, trustStore, archive } = await signedFixture(t);
  const { SkillRegistry, downloadAndInstallCatalogSkill } = await import("../src/index.js");
  const base = await import("node:os").then(os => os.tmpdir());
  const registry = new SkillRegistry((await import("node:path")).join(base, "ma-archive-registry-" + process.pid));
  t.after(async () => {
    const fs = await import("node:fs/promises");
    await fs.rm(registry.root, { recursive: true, force: true });
  });
  const installed = await downloadAndInstallCatalogSkill({
    registry,
    entry,
    trustStore,
    fetchImpl: async () => new Response(archive, { status: 200 })
  });
  assert.equal(installed.id, "ma.archive.demo");
  assert.equal(installed.enabled, false);
  const provenance = await registry.getProvenance(installed.id);
  assert.equal(provenance.provenance.publisherAttestation.status, "verified-at-install");
  assert.equal((await registry.verify(installed.id)).valid, true);
});

test("rejects path traversal and symlink archive entries before installation", async t => {
  const { entry, trustStore, archive, manifestText, skillText } = await signedFixture(t, "ma.archive.traversal");
  const { SkillRegistry, downloadAndInstallCatalogSkill } = await import("../src/index.js");
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ma-archive-reject-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const registry = new SkillRegistry(path.join(root, "registry"));
  const traversal = tarGzip([
    tarFile("../outside.txt", "escape"),
    tarFile("skill.json", manifestText),
    tarFile("SKILL.md", skillText)
  ]);
  await assert.rejects(
    downloadAndInstallCatalogSkill({ registry, entry, trustStore, fetchImpl: async () => new Response(traversal) }),
    /Unsafe archive path/
  );
  const symlink = tarGzip([
    tarFile("link", "SKILL.md", "2"),
    tarFile("skill.json", manifestText),
    tarFile("SKILL.md", skillText)
  ]);
  await assert.rejects(
    downloadAndInstallCatalogSkill({ registry, entry, trustStore, fetchImpl: async () => new Response(symlink) }),
    /Unsupported tar entry type/
  );
  const reserved = tarGzip([
    tarFile("CON.txt", "reserved"),
    tarFile("skill.json", manifestText),
    tarFile("SKILL.md", skillText)
  ]);
  await assert.rejects(
    downloadAndInstallCatalogSkill({ registry, entry, trustStore, fetchImpl: async () => new Response(reserved) }),
    /Unsafe archive path/
  );
  assert.equal((await registry.list()).length, 0);
});

test("rejects unsigned or invalidly signed catalog entries before network access", async t => {
  const { entry, trustStore } = await signedFixture(t, "ma.archive.untrusted");
  let requests = 0;
  const altered = { ...entry, attestation: { ...entry.attestation, signature: "AAAA" } };
  const { SkillRegistry, downloadAndInstallCatalogSkill } = await import("../src/index.js");
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ma-archive-untrusted-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const registry = new SkillRegistry(path.join(root, "registry"));
  await assert.rejects(
    downloadAndInstallCatalogSkill({
      registry,
      entry: altered,
      trustStore,
      fetchImpl: async () => { requests++; return new Response("never"); }
    }),
    /not trusted/
  );
  assert.equal(requests, 0);
  assert.equal((await registry.list()).length, 0);
});

test("enforces compressed archive size limits and signed directory digest", async t => {
  const { entry, trustStore, archive, manifestText, skillText } = await signedFixture(t, "ma.archive.limits");
  const { SkillRegistry, downloadAndInstallCatalogSkill } = await import("../src/index.js");
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ma-archive-limits-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const registry = new SkillRegistry(path.join(root, "registry"));
  await assert.rejects(
    downloadAndInstallCatalogSkill({
      registry, entry, trustStore, maxArchiveBytes: 10,
      fetchImpl: async () => new Response(archive)
    }),
    /size limit/
  );
  const alteredArchive = tarGzip([
    tarFile("skill.json", manifestText),
    tarFile("SKILL.md", skillText + "tampered\n")
  ]);
  await assert.rejects(
    downloadAndInstallCatalogSkill({
      registry, entry, trustStore,
      fetchImpl: async () => new Response(alteredArchive)
    }),
    /do not match the signed catalog digests/
  );
  assert.equal((await registry.list()).length, 0);
});
