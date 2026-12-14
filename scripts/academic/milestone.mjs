/**
 * Document one historical revision from the files at that commit.
 * A worktree is described and is not created unless --isolate is passed.
 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export async function describeMilestone(repo, commit, outDir) {
  const hash = execFileSync("git", ["-C", repo, "rev-parse", commit], { encoding: "utf8" }).trim();
  const subject = execFileSync("git", ["-C", repo, "log", "-1", "--format=%s", hash], { encoding: "utf8" }).trim();
  const date = execFileSync("git", ["-C", repo, "log", "-1", "--format=%cs", hash], { encoding: "utf8" }).trim();
  const siteMap = show(repo, hash, "lib/site-map.ts");
  const pages = list(repo, hash, "app");
  const labs = pages.filter((file) => file.startsWith("app/lab/") && file.endsWith("/page.tsx"));
  const record = {
    commit: hash,
    date,
    subject,
    siteMapPresent: siteMap != null,
    homeLabels: siteMap ? [...siteMap.matchAll(/label:\s*"([^"]+)"/g)].map((match) => match[1]).slice(0, 20) : [],
    labPages: labs.map((file) => `/${file.slice(4, -"/page.tsx".length)}`),
    discovery: "This revision's own files. The current surface registry was not applied.",
    worktree: "Not created. Pass --isolate to add a temporary worktree, then remove it.",
  };
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, `${hash.slice(0, 8)}.json`);
  await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

function show(repo, hash, file) {
  try {
    return execFileSync("git", ["-C", repo, "show", `${hash}:${file}`], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    return null;
  }
}

function list(repo, hash, prefix) {
  try {
    return execFileSync("git", ["-C", repo, "ls-tree", "-r", "--name-only", hash, prefix], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
      .split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}
