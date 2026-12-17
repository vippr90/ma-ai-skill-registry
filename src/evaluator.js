import { promises as fs } from "node:fs";
import path from "node:path";
import { evaluateSkillFiles } from "./evaluator-core.js";

async function walk(dir, relative = "", files = []) {
  const items = await fs.readdir(dir, { withFileTypes: true });
  items.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    const rel = relative ? relative + "/" + item.name : item.name;
    const full = path.join(dir, item.name);
    if (item.isSymbolicLink()) throw new Error("Evaluator refuses symbolic link: " + rel);
    if (item.name === ".git") continue;
    if (item.isDirectory()) await walk(full, rel, files);
    else if (item.isFile()) files.push({ full, path: rel });
    else throw new Error("Evaluator refuses unsupported filesystem entry: " + rel);
    if (files.length > 500) throw new Error("Skill exceeds evaluator file limit (500)");
  }
  return files;
}

/** Filesystem adapter; static inspection logic lives in the portable evaluator core. */
export async function evaluateSkillDirectory(directory) {
  const root = path.resolve(directory);
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Skill must be a real directory");
  const discovered = await walk(root);
  const files = [];
  for (const file of discovered) files.push({ path: file.path, content: await fs.readFile(file.full) });
  return evaluateSkillFiles(files);
}
