# MA-AI Remote Skill Catalog Format v1

## Purpose and trust boundary

A catalog is a small JSON index of Skill metadata. It is not an executable package manager. Catalog retrieval validates metadata and publisher signatures; it does not download or execute Skill packages.

The catalog's `packageDigest` is the Registry's canonical digest of the unpacked Skill directory, not the ZIP/TAR archive byte digest. `manifestDigest` is the digest of the canonical `skill.json` manifest. A host downloader must safely stage the package, then verify these directory digests before installation.

## Document shape

```json
{
  "schemaVersion": 1,
  "entries": [
    {
      "id": "ma.example.hello",
      "name": "Hello Skill",
      "version": "1.0.0",
      "description": "Example capability",
      "packageUrl": "https://raw.githubusercontent.com/ORG/REPO/main/hello.zip",
      "packageDigest": "<64 lowercase hexadecimal SHA-256 characters>",
      "manifestDigest": "<64 lowercase hexadecimal SHA-256 characters>",
      "attestation": {
        "schemaVersion": 1,
        "algorithm": "Ed25519",
        "keyId": "publisher-2026",
        "payload": {
          "keyId": "publisher-2026",
          "skillId": "ma.example.hello",
          "version": "1.0.0",
          "packageDigest": "<same packageDigest>",
          "manifestDigest": "<same manifestDigest>",
          "issuedAt": "2026-12-08T00:00:00.000Z"
        },
        "signature": "<base64 Ed25519 signature>"
      }
    }
  ]
}
```

Catalog v1 supports up to 1,000 entries. Skill IDs must be unique. Versions use the Registry's SemVer parser. URLs must be HTTPS, must not contain credentials/custom ports/fragments, and must use a host explicitly allowlisted by the host application. Redirects are rejected. Responses are size-limited and read with a bounded stream.

## Publisher workflow

1. Prepare a Skill directory containing a valid `skill.json` and the declared regular entry file.
2. Protect an Ed25519 private key outside the repository and build system logs.
3. Call `createCatalogEntry({ skillDirectory, packageUrl, keyId, privateKey })`.
4. Call `createCatalogDocument(entries)` to validate unique IDs and catalog structure.
5. Publish the JSON catalog and the corresponding package artifact separately over an allowlisted HTTPS host.

Example:

```js
import { createCatalogEntry, createCatalogDocument } from "ma-ai-skill-registry";
import { writeFile } from "node:fs/promises";

const entry = await createCatalogEntry({
  skillDirectory: "./skills/hello",
  packageUrl: "https://raw.githubusercontent.com/ORG/REPO/main/hello.zip",
  keyId: "publisher-2026",
  privateKey: process.env.MA_SKILL_PUBLISHER_PRIVATE_KEY
});
const catalog = createCatalogDocument([entry]);
await writeFile("./public/catalog.json", JSON.stringify(catalog, null, 2) + "\n");
```

## Host discovery and install workflow

1. Configure an application-owned `TrustStore` with trusted Ed25519 public keys obtained through an independently authenticated channel.
2. Call `fetchRemoteCatalog(url, { trustStore, allowedHosts })`.
3. Treat `publisher.status === "verified-metadata"` as proof only that the trusted key signed the listed Skill identity and digest claims. It is not a safety certification.
4. Compare with installed packages using `findCatalogUpdates(catalog, await registry.list())`. Unsigned or untrusted publisher records are marked for review.
5. If a human-authorized install is chosen, call `downloadAndInstallCatalogSkill({ registry, entry, trustStore, allowedHosts })` for a gzip-compressed POSIX ustar package. The helper enforces compressed/expanded size limits, file-count and per-file limits, path traversal checks, reserved-name checks, and rejects symlinks, hardlinks, devices, and unsupported tar extensions. It verifies canonical directory/manifest digests before Registry installation.
6. For other archive formats or a host-controlled downloader, stage the package safely and call `installCatalogSkill({ registry, entry, stagedDirectory, trustStore, allowedHosts })`.
7. Review the installed Skill and static-evaluation report. Enablement remains a separate explicit trust decision.

The Registry does not automatically download, install, enable, update, or execute Skills. No updater should silently replace an installed package.

## Security limitations

- Ed25519 proves control of a trusted signing key, not a legal identity or benign code.
- A compromised publisher key can sign malicious packages.
- Local Registry JSON state and trust receipts are not tamper-proof against a hostile local process.
- Static evaluation is heuristic and is not a sandbox.
- The built-in archive installer supports only gzip-compressed POSIX ustar. ZIP, PAX, GNU long-name, and other archive formats are rejected; hosts needing them must supply a separately reviewed extractor with strict resource and path limits.
- The current update checker reports candidates only; it does not install updates or roll back versions.
