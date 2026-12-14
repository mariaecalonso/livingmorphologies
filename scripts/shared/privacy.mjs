/**
 * Review for keys, tokens, and private notes before they enter a package.
 * The professor checker remains the archive scan. This runs earlier, including on nested archives.
 */
import { execFileSync } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

export const SECRET_RE = /(sk-ant-[A-Za-z0-9_-]{20,}|sk-(proj-)?[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abpr]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

const TEXT = /\.(md|txt|json|js|mjs|ts|tsx|html|csv|yml|yaml)$/i;

export async function reviewTree(dir) {
  const hits = [];
  await walk(dir, hits);
  return { ok: hits.length === 0, hits };
}

async function walk(dir, hits) {
  let entries = [];
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      await walk(full, hits);
      continue;
    }
    if (entry.name.endsWith(".zip")) {
      hits.push(...scanZip(full));
      continue;
    }
    if (!TEXT.test(entry.name)) continue;
    const info = await stat(full);
    if (info.size > 2_000_000) continue;
    const lines = (await readFile(full, "utf8")).split(/\r?\n/);
    lines.forEach((line, index) => {
      if (SECRET_RE.test(line)) hits.push(`${full}:${index + 1}`);
    });
  }
}

function scanZip(file) {
  let names = "";
  try {
    names = execFileSync("tar", ["-tf", file], { encoding: "utf8" });
  } catch {
    return [`${file}: zip could not be listed`];
  }
  const hits = [];
  for (const name of names.split(/\r?\n/).filter(Boolean)) {
    if (!TEXT.test(name)) continue;
    try {
      const body = execFileSync("tar", ["-xOf", file, name], { encoding: "utf8", maxBuffer: 2_000_000 });
      if (SECRET_RE.test(body)) hits.push(`${file}!${name}`);
    } catch {
      hits.push(`${file}!${name}: unreadable`);
    }
  }
  return hits;
}
