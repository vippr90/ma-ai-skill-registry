import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { compareVersions, validateManifest } from "./manifest.js";
import { evaluateSkillDirectory } from "./evaluator.js";
import { computeSkillDigests } from "./integrity.js";

const STATE_FILE = ".ma-registry.json";
const INTEGRITY_FILE = ".ma-integrity.json";
const ID_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const REGISTRY_VERSION = "0.5.0";

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, "utf8"));
}

async function exists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}

export class SkillRegistry {
  constructor(root, { runtimeVersion } = {}) {
    if (!root) throw new TypeError("Registry root is required");
    this.root = path.resolve(root);
    this.runtimeVersion = runtimeVersion;
  }

  async #ready() {
    await fs.mkdir(this.root, { recursive: true });
  }

  async #state() {
    await this.#ready();
    const file = path.join(this.root, STATE_FILE);
    if (!(await exists(file))) return { schemaVersion: 1, skills: {} };
    const state = await readJson(file);
    if (state.schemaVersion !== 1 || !state.skills || typeof state.skills !== "object") {
      throw new Error("Registry state is corrupt");
    }
    return state;
  }

  async #save(state) {
    const target = path.join(this.root, STATE_FILE);
    const temp = `${target}.tmp`;
    await fs.writeFile(temp, JSON.stringify(state, null, 2) + "\n", { flag: "w" });
    await fs.rename(temp, target);
  }

  async install(sourceDir, { attestation, trustStore } = {}) {
    await this.#ready();
    const source = path.resolve(sourceDir);
    const stat = await fs.lstat(source);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error("Skill source must be a real directory");
    }
    const manifestPath = path.join(source, "skill.json");
    const manifest = await readJson(manifestPath);
    const check = validateManifest(manifest, { runtimeVersion: this.runtimeVersion });
    if (!check.valid) throw new Error(`Invalid skill manifest: ${check.errors.join("; ")}`);
    const entryPath = path.resolve(source, manifest.entry);
    if (!entryPath.startsWith(source + path.sep) || !(await exists(entryPath))) {
      throw new Error("Manifest entry file is missing or outside package");
    }

    const state = await this.#state();
    if (state.skills[manifest.id]) throw new Error(`Skill already installed: ${manifest.id}`);
    const destination = path.join(this.root, manifest.id);
    if (await exists(destination)) throw new Error("Destination already exists; refusing to overwrite");

    await fs.cp(source, destination, {
      recursive: true,
      errorOnExist: true,
      force: false,
      dereference: false
    });

    try {
      const { packageDigest: digest, manifestDigest } = await computeSkillDigests(destination);
      let publisherAttestation = { status: "not-provided" };
      if (attestation !== undefined) {
        if (!trustStore || typeof trustStore.verify !== "function") {
          throw new Error("A configured TrustStore is required to verify publisher attestations");
        }
        const verification = await trustStore.verify(attestation, {
          expectedSkillId: manifest.id,
          expectedVersion: manifest.version,
          expectedPackageDigest: digest,
          expectedManifestDigest: manifestDigest
        });
        if (!verification.valid) {
          throw new Error(`Publisher attestation verification failed: ${verification.reason}`);
        }
        publisherAttestation = {
          status: "verified-at-install",
          algorithm: verification.algorithm,
          keyId: verification.keyId,
          issuedAt: verification.payload.issuedAt,
          attestation
        };
      }
      const installedAt = new Date().toISOString();
      await fs.writeFile(
        path.join(destination, INTEGRITY_FILE),
        JSON.stringify({ algorithm: "sha256", digest }, null, 2) + "\n"
      );
      state.skills[manifest.id] = {
        version: manifest.version,
        digest,
        enabled: false,
        trustedAt: null,
        installedAt,
        provenance: {
          schemaVersion: 1,
          sourceType: "local-directory",
          recordedAt: installedAt,
          registryVersion: REGISTRY_VERSION,
          packageDigest: digest,
          manifestDigest,
          publisherAttestation
        },
        trustHistory: []
      };
      await this.#save(state);
      return { id: manifest.id, version: manifest.version, digest, enabled: false };
    } catch (error) {
      await fs.rm(destination, { recursive: true, force: true });
      throw error;
    }
  }

  async list() {
    const state = await this.#state();
    return Object.entries(state.skills)
      .map(([id, value]) => ({ id, ...value }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async get(id) {
    if (typeof id !== "string" || !ID_RE.test(id)) throw new Error("Invalid skill ID");
    const state = await this.#state();
    if (!state.skills[id]) return null;
    const manifest = await readJson(path.join(this.root, id, "skill.json"));
    return { ...state.skills[id], manifest };
  }

  async verify(id) {
    const item = await this.get(id);
    if (!item) throw new Error(`Skill not installed: ${id}`);
    const directory = path.join(this.root, id);
    const { packageDigest: actual, manifestDigest } = await computeSkillDigests(directory);
    return {
      valid: actual === item.digest,
      expected: item.digest,
      actual,
      manifestDigest
    };
  }

  async getProvenance(id) {
    const item = await this.get(id);
    if (!item) throw new Error(`Skill not installed: ${id}`);
    const integrity = await this.verify(id);
    const provenance = item.provenance ?? null;
    const approvals = Array.isArray(item.trustHistory) ? item.trustHistory : [];
    const latestApproval = approvals.at(-1) ?? null;
    const provenanceAvailable = provenance?.schemaVersion === 1;
    const provenanceMatchesCurrent = Boolean(
      provenanceAvailable &&
      integrity.valid &&
      provenance.packageDigest === integrity.actual &&
      provenance.manifestDigest === integrity.manifestDigest
    );
    const trustMatchesCurrent = Boolean(
      item.enabled === true &&
      item.trustedAt &&
      latestApproval?.decision === "approved" &&
      latestApproval.packageDigest === integrity.actual &&
      latestApproval.manifestDigest === integrity.manifestDigest &&
      integrity.valid
    );

    return {
      skillId: id,
      status: provenanceAvailable ? "recorded" : "legacy-unavailable",
      provenance: provenanceAvailable ? provenance : null,
      provenanceMatchesCurrent,
      integrity,
      trust: {
        enabled: item.enabled === true,
        trustedAt: item.trustedAt ?? null,
        latestApproval,
        trustMatchesCurrent,
        historyCount: approvals.length
      }
    };
  }

  async verifyPublisherAttestation(id, trustStore) {
    if (!trustStore || typeof trustStore.verify !== "function") {
      throw new TypeError("A configured TrustStore is required");
    }
    const item = await this.get(id);
    if (!item) throw new Error(`Skill not installed: ${id}`);
    const recorded = item.provenance?.publisherAttestation;
    if (!recorded?.attestation) {
      return { status: "not-provided", valid: false, reason: "No publisher attestation was recorded" };
    }
    const integrity = await this.verify(id);
    const verification = await trustStore.verify(recorded.attestation, {
      expectedSkillId: item.manifest.id,
      expectedVersion: item.manifest.version,
      expectedPackageDigest: integrity.actual,
      expectedManifestDigest: integrity.manifestDigest
    });
    return {
      status: verification.valid && integrity.valid ? "verified-currently" : "verification-failed",
      valid: verification.valid && integrity.valid,
      reason: integrity.valid ? (verification.reason ?? null) : "Installed package integrity no longer matches its recorded digest",
      keyId: recorded.keyId,
      algorithm: recorded.algorithm,
      integrity
    };
  }

  async evaluate(id) {
    const item = await this.get(id);
    if (!item) throw new Error(`Skill not installed: ${id}`);
    return evaluateSkillDirectory(path.join(this.root, id));
  }

  async enable(id, { trust = false, expectedDigest, acceptFindings = false } = {}) {
    if (trust !== true) throw new Error("Explicit trust confirmation is required");
    if (typeof expectedDigest !== "string" || !/^[a-f0-9]{64}$/.test(expectedDigest)) {
      throw new Error("A reviewed SHA-256 expectedDigest is required");
    }

    const item = await this.get(id);
    if (!item) throw new Error(`Skill not installed: ${id}`);
    const check = await this.verify(id);
    if (!check.valid || check.actual !== expectedDigest) {
      throw new Error("Integrity verification failed; refusing to enable");
    }

    const evaluation = await this.evaluate(id);
    if (evaluation.verdict === "blocked") {
      throw new Error("Static evaluation blocked this Skill; critical indicators must be removed");
    }
    if (evaluation.verdict === "review-required" && acceptFindings !== true) {
      throw new Error("Static evaluation requires human review; pass acceptFindings: true only after reviewing the findings");
    }

    const state = await this.#state();
    const current = state.skills[id];
    if (!current) throw new Error(`Skill not installed: ${id}`);
    const approvedAt = new Date().toISOString();
    const receipt = {
      schemaVersion: 1,
      decision: "approved",
      approvedAt,
      packageDigest: check.actual,
      manifestDigest: check.manifestDigest,
      evaluator: {
        engine: evaluation.engine,
        verdict: evaluation.verdict,
        score: evaluation.score
      },
      findingsDigest: createHash("sha256").update(JSON.stringify(evaluation.findings)).digest("hex"),
      findingsAcknowledged: evaluation.verdict === "review-required" && acceptFindings === true
    };

    current.enabled = true;
    current.trustedAt = approvedAt;
    current.trustHistory = Array.isArray(current.trustHistory) ? current.trustHistory : [];
    current.trustHistory.push(receipt);
    await this.#save(state);
    return { id, enabled: true, digest: check.actual, evaluation, trustReceipt: receipt };
  }

  /**
   * Replace an installed Skill with a strictly newer, signed version.
   * The operation is digest-guarded, stages on the same filesystem, and
   * rolls back the package directory if the Registry state commit fails.
   * Updated Skills are always disabled and require a fresh trust decision.
   */
  async update(sourceDir, {
    expectedCurrentDigest,
    attestation,
    trustStore,
    acceptFindings = false
  } = {}) {
    if (typeof expectedCurrentDigest !== "string" || !/^[a-f0-9]{64}$/.test(expectedCurrentDigest)) {
      throw new Error("A reviewed expectedCurrentDigest is required for updates");
    }
    if (!attestation || !trustStore || typeof trustStore.verify !== "function") {
      throw new Error("A trusted publisher attestation and configured TrustStore are required for updates");
    }

    const source = path.resolve(sourceDir);
    const sourceStat = await fs.lstat(source);
    if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) {
      throw new Error("Update source must be a real directory");
    }

    const initialState = await this.#state();
    const initial = Object.entries(initialState.skills).find(([, item]) => item.digest === expectedCurrentDigest);
    if (!initial) throw new Error("No installed Skill matches expectedCurrentDigest");
    const [id, initialItem] = initial;
    if (!ID_RE.test(id)) throw new Error("Installed Registry state contains an invalid Skill ID");

    const destination = path.join(this.root, id);
    const currentIntegrity = await this.verify(id);
    if (!currentIntegrity.valid || currentIntegrity.actual !== expectedCurrentDigest) {
      throw new Error("Current installed Skill changed; refusing stale update");
    }

    const stage = path.join(this.root, `.ma-update-${randomUUID()}`);
    const backup = path.join(this.root, `.ma-backup-${randomUUID()}`);
    let backupCreated = false;
    let packageCommitted = false;

    try {
      await fs.cp(source, stage, {
        recursive: true,
        errorOnExist: true,
        force: false,
        dereference: false
      });
      const manifest = await readJson(path.join(stage, "skill.json"));
      const validation = validateManifest(manifest, { runtimeVersion: this.runtimeVersion });
      if (!validation.valid) throw new Error(`Invalid update manifest: ${validation.errors.join("; ")}`);
      if (manifest.id !== id) throw new Error("Update package Skill ID does not match the installed Skill");
      if (compareVersions(manifest.version, initialItem.version) <= 0) {
        throw new Error("Update version must be strictly newer than the installed version");
      }
      const entryPath = path.resolve(stage, manifest.entry);
      if (!entryPath.startsWith(stage + path.sep) || !(await exists(entryPath))) {
        throw new Error("Update manifest entry is missing or outside package");
      }

      const digests = await computeSkillDigests(stage);
      const publisher = await trustStore.verify(attestation, {
        expectedSkillId: manifest.id,
        expectedVersion: manifest.version,
        expectedPackageDigest: digests.packageDigest,
        expectedManifestDigest: digests.manifestDigest
      });
      if (!publisher.valid) {
        throw new Error(`Update publisher attestation verification failed: ${publisher.reason}`);
      }

      const evaluation = await evaluateSkillDirectory(stage);
      if (evaluation.verdict === "blocked") {
        throw new Error("Static evaluation blocked this update; critical indicators must be removed");
      }
      if (evaluation.verdict === "review-required" && acceptFindings !== true) {
        throw new Error("Static evaluation requires human review; acknowledge findings only after reviewing them");
      }

      await fs.writeFile(
        path.join(stage, INTEGRITY_FILE),
        JSON.stringify({ algorithm: "sha256", digest: digests.packageDigest }, null, 2) + "\n"
      );

      // Re-read state and bytes immediately before the swap to reject stale approvals.
      const state = await this.#state();
      const current = state.skills[id];
      if (!current || current.digest !== expectedCurrentDigest) {
        throw new Error("Installed Skill changed during update preparation; refusing commit");
      }
      const latestIntegrity = await this.verify(id);
      if (!latestIntegrity.valid || latestIntegrity.actual !== expectedCurrentDigest) {
        throw new Error("Installed Skill integrity changed during update preparation");
      }

      const updatedAt = new Date().toISOString();
      const nextState = { ...state, skills: { ...state.skills } };
      const previousVersion = current.version;
      const nextItem = {
        ...current,
        version: manifest.version,
        digest: digests.packageDigest,
        enabled: false,
        trustedAt: null,
        updatedAt,
        provenance: {
          schemaVersion: 1,
          sourceType: "remote-catalog-update",
          recordedAt: updatedAt,
          registryVersion: REGISTRY_VERSION,
          packageDigest: digests.packageDigest,
          manifestDigest: digests.manifestDigest,
          updatedFrom: {
            version: previousVersion,
            packageDigest: expectedCurrentDigest
          },
          publisherAttestation: {
            status: "verified-at-install",
            algorithm: publisher.algorithm,
            keyId: publisher.keyId,
            issuedAt: publisher.payload.issuedAt,
            attestation
          }
        },
        trustHistory: Array.isArray(current.trustHistory) ? current.trustHistory : [],
        updateHistory: [
          ...(Array.isArray(current.updateHistory) ? current.updateHistory : []),
          {
            fromVersion: previousVersion,
            toVersion: manifest.version,
            fromDigest: expectedCurrentDigest,
            toDigest: digests.packageDigest,
            updatedAt
          }
        ].slice(-100)
      };
      nextState.skills[id] = nextItem;

      await fs.rename(destination, backup);
      backupCreated = true;
      try {
        await fs.rename(stage, destination);
        packageCommitted = true;
        await this.#save(nextState);
      } catch (error) {
        if (packageCommitted) await fs.rm(destination, { recursive: true, force: true });
        if (backupCreated) {
          await fs.rename(backup, destination);
          backupCreated = false;
        }
        throw error;
      }

      let backupCleanupWarning = null;
      try {
        await fs.rm(backup, { recursive: true, force: true });
        backupCreated = false;
      } catch (error) {
        backupCleanupWarning = error.message;
      }
      return {
        id,
        version: manifest.version,
        previousVersion,
        digest: digests.packageDigest,
        enabled: false,
        evaluation,
        publisher: { status: "verified-at-install", keyId: publisher.keyId },
        backupCleanupWarning
      };
    } finally {
      await fs.rm(stage, { recursive: true, force: true });
      // A backup is retained only if a rollback itself failed; do not delete it
      // automatically because it may be the only recoverable prior package.
    }
  }

  async disable(id) {
    const state = await this.#state();
    if (!state.skills[id]) throw new Error(`Skill not installed: ${id}`);
    state.skills[id].enabled = false;
    state.skills[id].trustedAt = null;
    await this.#save(state);
    return { id, enabled: false };
  }

  async remove(id) {
    if (typeof id !== "string" || !ID_RE.test(id)) throw new Error("Invalid skill ID");
    const state = await this.#state();
    if (!state.skills[id]) return false;
    await fs.rm(path.join(this.root, id), { recursive: true, force: false });
    delete state.skills[id];
    await this.#save(state);
    return true;
  }
}
