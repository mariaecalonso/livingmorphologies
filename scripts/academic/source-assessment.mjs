/**
 * Revision-specific source assessment. Does not write source.zip.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

const BULK = /\.(zip|7z|rar|tar|tgz|gz|bz2|xz|dmg|iso|bin|obj|stl|glb|gltf|fbx|3dm|ply|usdz|gif|mp4|mov|webm|avi|mkv|wav|mp3|psd|ai|tif|tiff|exr|hdr|pdf)$/i;

export function assessCommit(repo, commit = "HEAD") {
  const hash = execFileSync("git", ["-C", repo, "rev-parse", commit], { encoding: "utf8" }).trim();
  const tree = execFileSync("git", ["-C", repo, "ls-tree", "-r", "-l", hash], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const essential = essentialPaths(repo);
  let kept = 0;
  let keptBytes = 0;
  let excluded = 0;
  let excludedBytes = 0;
  const omittedEssential = [];
  for (const line of tree.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const file = line.slice(tab + 1);
    const size = Number(line.slice(0, tab).trim().split(/\s+/).at(-1)) || 0;
    const omit = size > 10_000_000 || BULK.test(file);
    if (omit) {
      excluded += 1;
      excludedBytes += size;
      if (essential.has(file)) omittedEssential.push({ path: file, bytes: size, restore: restoreFor(file) });
    } else {
      kept += 1;
      keptBytes += size;
    }
  }
  return {
    commit: hash,
    sourceZipWritten: false,
    keptFiles: kept,
    keptBytes,
    excludedFiles: excluded,
    excludedBytes,
    omittedEssential: omittedEssential.slice(0, 40),
    omittedEssentialCount: omittedEssential.length,
    duplication: "Models, images, and movies that are copied into 03_images, 04_movies, or 05_outputs stay out of source.zip.",
    offline: {
      staticExport: "A Next.js static export can serve pages that do not require the dev server, PowerPoint, or a fresh geometry crawl.",
      distOmission: "If the build exceeds 1 GB, the professor checker accepts DIST_NOT_INCLUDED.md instead of 08_source/dist.",
      notClaimed: "Offline Lab computation has not been tested and is not claimed.",
    },
  };
}

export async function hashFile(file) {
  const bytes = await readFile(file);
  return createHash("sha256").update(bytes).digest("hex");
}

function essentialPaths(repo) {
  const found = new Set();
  let text = "";
  try {
    text = execFileSync("git", ["-C", repo, "grep", "-h", "-I", "-e", "data/", "-e", "public/", "--", "*.ts", "*.tsx", "*.mjs", "*.js"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch { /* git grep exits 1 when nothing matches */ }
  for (const match of text.matchAll(/(?:data|public)\/[A-Za-z0-9_./+-]+\.[A-Za-z0-9]+/g)) found.add(match[0]);
  return found;
}

function restoreFor(file) {
  if (/\.(mp4|webm|mov|gif)$/i.test(file)) return "04_movies";
  if (/\.(png|jpe?g|webp|tif)$/i.test(file)) return "03_images";
  return "05_outputs";
}
