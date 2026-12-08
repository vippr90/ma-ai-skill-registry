import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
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
