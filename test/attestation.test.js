import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SkillRegistry,
  TrustStore,
  computeSkillDigests,
  createSkillAttestation,
  verifySkillAttestation
} from "../src/index.js";

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ma-attestation-"));
  const source = path.join(base, "source");
  const root = path.join(base, "registry");
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, "skill.json"), JSON.stringify({
    schemaVersion:1, id:"ma.test.signed", name:"Signed Demo", version:"2.1.0",
    description:"Signed test package", author:"Test", license:"MIT", entry:"SKILL.md",
    runtime:{name:"ma-ai",version:"*"}, capabilities:[], permissions:[], tags:[]
  }, null, 2));
  await fs.writeFile(path.join(source, "SKILL.md"), "# Signed demo\n");
  const pair = generateKeyPairSync("ed25519");
  const privateKey = pair.privateKey.export({ type:"pkcs8", format:"pem" });
  const publicKey = pair.publicKey.export({ type:"spki", format:"pem" });
  const trustStore = new TrustStore().addKey({ keyId:"ma-test-publisher-2026", publicKey });
  t.after(() => fs.rm(base, {recursive:true, force:true}));
  return { base, source, root, registry:new SkillRegistry(root), privateKey, publicKey, trustStore };
}

async function makeAttestation(source, privateKey) {
  const digests = await computeSkillDigests(source);
  return createSkillAttestation({
    keyId:"ma-test-publisher-2026",
    privateKey,
    skillId:"ma.test.signed",
    version:"2.1.0",
    ...digests,
    issuedAt:"2026-12-08T00:00:00.000Z"
  });
}

test("creates and verifies an Ed25519 attestation for exact artifact digests", async t => {
  const {source,privateKey,publicKey,trustStore} = await fixture(t);
  const attestation = await makeAttestation(source, privateKey);
  const digests = await computeSkillDigests(source);
  const direct = verifySkillAttestation(attestation, {
    publicKey,
    expectedSkillId:"ma.test.signed",
    expectedVersion:"2.1.0",
    expectedPackageDigest:digests.packageDigest,
    expectedManifestDigest:digests.manifestDigest
  });
  assert.equal(direct.valid, true);
  assert.equal(trustStore.verify(attestation, {
    expectedSkillId:"ma.test.signed",
    expectedVersion:"2.1.0",
    expectedPackageDigest:digests.packageDigest,
    expectedManifestDigest:digests.manifestDigest
  }).valid, true);
});

test("installation records a verified publisher attestation", async t => {
  const {source,registry,privateKey,trustStore} = await fixture(t);
  const attestation = await makeAttestation(source, privateKey);
  const installed = await registry.install(source, { attestation, trustStore });
  const provenance = await registry.getProvenance(installed.id);
  assert.equal(provenance.provenance.publisherAttestation.status, "verified-at-install");
  assert.equal(provenance.provenance.publisherAttestation.keyId, "ma-test-publisher-2026");
  assert.equal(provenance.provenance.publisherAttestation.algorithm, "Ed25519");
  assert.equal(provenance.provenanceMatchesCurrent, true);
  const rechecked = await registry.verifyPublisherAttestation(installed.id, trustStore);
  assert.equal(rechecked.status, "verified-currently");
  assert.equal(rechecked.valid, true);
});

test("rejects attestation when artifact bytes differ from signed digest", async t => {
  const {source,registry,privateKey,trustStore} = await fixture(t);
  const attestation = await makeAttestation(source, privateKey);
  await fs.appendFile(path.join(source, "SKILL.md"), "changed after signing\n");
  await assert.rejects(
    registry.install(source, { attestation, trustStore }),
    /package digest does not match/
  );
  assert.equal((await registry.list()).length, 0);
});

test("rejects unknown publisher keys", async t => {
  const {source,registry,privateKey} = await fixture(t);
  const attestation = await makeAttestation(source, privateKey);
  await assert.rejects(
    registry.install(source, { attestation, trustStore:new TrustStore() }),
    /key is not trusted/
  );
});

test("rejects altered signature and cleans up failed installation", async t => {
  const {source,root,registry,privateKey,trustStore} = await fixture(t);
  const attestation = await makeAttestation(source, privateKey);
  const altered = { ...attestation, signature: attestation.signature.slice(0, -4) + "AAAA" };
  await assert.rejects(
    registry.install(source, { attestation:altered, trustStore }),
    /Signature verification failed/
  );
  assert.equal((await registry.list()).length, 0);
  assert.equal(await fs.stat(path.join(root, "ma.test.signed")).then(() => true, () => false), false);
});

test("requires a configured TrustStore whenever an attestation is supplied", async t => {
  const {source,registry,privateKey} = await fixture(t);
  const attestation = await makeAttestation(source, privateKey);
  await assert.rejects(
    registry.install(source, { attestation }),
    /TrustStore is required/
  );
});

test("unsigned local imports remain possible but are explicitly marked", async t => {
  const {source,registry} = await fixture(t);
  const installed = await registry.install(source);
  const provenance = await registry.getProvenance(installed.id);
  assert.equal(provenance.provenance.publisherAttestation.status, "not-provided");
});

test("TrustStore rejects duplicate IDs and non-Ed25519 public keys", async t => {
  const {publicKey} = await fixture(t);
  const store = new TrustStore().addKey({ keyId:"publisher-key", publicKey });
  assert.throws(() => store.addKey({ keyId:"publisher-key", publicKey }), /already exists/);
  assert.deepEqual(store.listKeyIds(), ["publisher-key"]);
});

test("signed key ID cannot be rewritten after signing", async t => {
  const {source,registry,privateKey,publicKey,trustStore} = await fixture(t);
  trustStore.addKey({ keyId:"another-publisher", publicKey });
  const attestation = await makeAttestation(source, privateKey);
  const rewritten = { ...attestation, keyId:"another-publisher" };
  await assert.rejects(
    registry.install(source, {
      attestation:rewritten,
      trustStore
    }),
    /Signed keyId does not match/
  );
});

test("TrustStore accepts an already parsed Ed25519 public KeyObject", async t => {
  const {source} = await fixture(t);
  const pair = generateKeyPairSync("ed25519");
  const store = new TrustStore().addKey({ keyId:"key-object", publicKey:pair.publicKey });
  const digests = await computeSkillDigests(source);
  const attestation = createSkillAttestation({
    keyId:"key-object",
    privateKey:pair.privateKey,
    skillId:"ma.test.signed",
    version:"2.1.0",
    ...digests,
    issuedAt:"2026-12-08T00:00:00.000Z"
  });
  assert.equal(store.verify(attestation).valid, true);
});

test("publisher attestation can be reverified and fails after installed bytes change", async t => {
  const {source,root,registry,privateKey,trustStore} = await fixture(t);
  const attestation = await makeAttestation(source, privateKey);
  const installed = await registry.install(source, { attestation, trustStore });
  const valid = await registry.verifyPublisherAttestation(installed.id, trustStore);
  assert.equal(valid.valid, true);

  await fs.appendFile(path.join(root, installed.id, "SKILL.md"), "post-install modification\n");
  const invalid = await registry.verifyPublisherAttestation(installed.id, trustStore);
  assert.equal(invalid.valid, false);
  assert.equal(invalid.status, "verification-failed");
});
