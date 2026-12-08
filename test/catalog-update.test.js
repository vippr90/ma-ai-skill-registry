import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { gzipSync } from "node:zlib";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SkillRegistry,
  TrustStore,
  createCatalogEntry,
  downloadAndUpdateCatalogSkill
} from "../src/index.js";

function tarHeader(name, size) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  const octal = (value, offset, length) => header.write(value.toString(8).padStart(length - 1, "0") + "\0", offset, length, "ascii");
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  header.fill(0x20, 148, 156);
  header[156] = "0".charCodeAt(0);
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

function tarFile(name, value) {
  const data = Buffer.from(value);
  const padding = Buffer.alloc((512 - data.length % 512) % 512);
  return Buffer.concat([tarHeader(name, data.length), data, padding]);
}

function archiveFor(manifestText, skillText) {
  return gzipSync(Buffer.concat([
    tarFile("skill.json", manifestText),
    tarFile("SKILL.md", skillText),
    Buffer.alloc(1024)
  ]));
}

async function writeSkill(directory, version, skillText) {
  await fs.mkdir(directory, { recursive: true });
  const manifestText = JSON.stringify({
    schemaVersion: 1,
    id: "ma.catalog.update-demo",
    name: "Catalog Update Demo",
    version,
    description: "End-to-end signed update fixture",
    author: "MA Test",
    license: "MIT",
    entry: "SKILL.md",
    runtime: { name: "ma-ai", version: "*" },
    capabilities: [],
    permissions: [],
    tags: ["integration"]
  }, null, 2);
  await fs.writeFile(path.join(directory, "skill.json"), manifestText);
  await fs.writeFile(path.join(directory, "SKILL.md"), skillText);
  return { manifestText, skillText };
}

test("downloads, verifies and atomically updates an installed Skill; leaves it disabled", async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ma-catalog-update-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const oldSource = path.join(base, "old");
  const newSource = path.join(base, "new");
  await writeSkill(oldSource, "1.0.0", "# Version 1.0.0\n");
  const next = await writeSkill(newSource, "1.1.0", "# Version 1.1.0\n");
  const registry = new SkillRegistry(path.join(base, "registry"));
  const installed = await registry.install(oldSource);
  await registry.enable(installed.id, { trust: true, expectedDigest: installed.digest });

  const pair = generateKeyPairSync("ed25519");
  const trustStore = new TrustStore().addKey({ keyId: "catalog-update-publisher", publicKey: pair.publicKey });
  const entry = await createCatalogEntry({
    skillDirectory: newSource,
    packageUrl: "https://raw.githubusercontent.com/example/skills/main/update-demo.tar.gz",
    keyId: "catalog-update-publisher",
    privateKey: pair.privateKey,
    issuedAt: "2026-12-08T00:00:00.000Z"
  });
  const archive = archiveFor(next.manifestText, next.skillText);
  const result = await downloadAndUpdateCatalogSkill({
    registry,
    entry,
    trustStore,
    expectedCurrentDigest: installed.digest,
    fetchImpl: async () => new Response(archive)
  });

  assert.equal(result.previousVersion, "1.0.0");
  assert.equal(result.version, "1.1.0");
  assert.equal(result.enabled, false);
  const current = await registry.get(installed.id);
  assert.equal(current.version, "1.1.0");
  assert.equal(current.enabled, false);
  assert.equal(current.trustHistory.length, 1);
  assert.equal(current.updateHistory.length, 1);
  assert.equal((await fs.readFile(path.join(registry.root, installed.id, "SKILL.md"), "utf8")), "# Version 1.1.0\n");
  const provenance = await registry.getProvenance(installed.id);
  assert.equal(provenance.provenanceMatchesCurrent, true);
  assert.equal(provenance.trust.trustMatchesCurrent, false);
  assert.equal((await registry.verifyPublisherAttestation(installed.id, trustStore)).valid, true);
});

test("refuses an update whose archive bytes do not match the publisher-signed digest", async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ma-catalog-update-tamper-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const oldSource = path.join(base, "old");
  const newSource = path.join(base, "new");
  await writeSkill(oldSource, "1.0.0", "# Original\n");
  const next = await writeSkill(newSource, "1.1.0", "# Signed update\n");
  const registry = new SkillRegistry(path.join(base, "registry"));
  const installed = await registry.install(oldSource);
  const pair = generateKeyPairSync("ed25519");
  const trustStore = new TrustStore().addKey({ keyId: "catalog-update-publisher", publicKey: pair.publicKey });
  const entry = await createCatalogEntry({
    skillDirectory: newSource,
    packageUrl: "https://raw.githubusercontent.com/example/skills/main/update-demo.tar.gz",
    keyId: "catalog-update-publisher",
    privateKey: pair.privateKey
  });
  const tamperedArchive = archiveFor(next.manifestText, "# Tampered after signing\n");
  await assert.rejects(
    downloadAndUpdateCatalogSkill({
      registry,
      entry,
      trustStore,
      expectedCurrentDigest: installed.digest,
      fetchImpl: async () => new Response(tamperedArchive)
    }),
    /do not match the signed catalog digests/
  );
  assert.equal((await registry.get(installed.id)).version, "1.0.0");
  assert.equal((await fs.readFile(path.join(registry.root, installed.id, "SKILL.md"), "utf8")), "# Original\n");
});
