import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const INTEGRITY_FILE = ".ma-integrity.json";

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

/** Compute the exact package and manifest digests used by the local Registry. */
export async function computeSkillDigests(directory) {
  const root = path.resolve(directory);
  const entries = [];

  async function walk(current, relative = "") {
    const items = await fs.readdir(current, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const rel = relative ? `${relative}/${item.name}` : item.name;
      const full = path.join(current, item.name);
      if (item.isSymbolicLink()) throw new Error(`Symlinks are not allowed: ${rel}`);
      if (item.isDirectory()) await walk(full, rel);
      else if (item.isFile() && rel !== INTEGRITY_FILE) {
        entries.push({ rel, data: await fs.readFile(full) });
      } else if (!item.isFile()) {
        throw new Error(`Unsupported filesystem entry: ${rel}`);
      }
    }
  }

  const stat = await fs.lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Skill must be a real directory");
  await walk(root);

  const hash = createHash("sha256");
  for (const { rel, data } of entries) {
    hash.update(rel);
    hash.update("\0");
    hash.update(data);
    hash.update("\0");
  }
  const packageDigest = hash.digest("hex");
  const manifestDigest = sha256(await fs.readFile(path.join(root, "skill.json")));
  return { packageDigest, manifestDigest };
}
