/**
 * File dependencies for a workflow sheet.
 * Paths are taken from the inventory record and, for a Final View spread,
 * from the mounted solidified geometry named by the current selection.
 */
import { access } from "node:fs/promises";
import path from "node:path";

const FILE = /(?:components|lib|app|data|public)\/[A-Za-z0-9_./+-]+\.(?:tsx|json|jpeg|webp|webm|png|gif|svg|mp4|jsx|mjs|ts|js)(?![A-Za-z0-9])/g;

export function pathsIn(value) {
  return [...String(value ?? "").matchAll(FILE)].map((match) => match[0]);
}

export async function dependenciesForSheet(root, inventory, page, spread, selection) {
  const chapter = (inventory.chapters ?? []).find((item) => item.chapter === page.chapter);
  const record = (chapter?.pages ?? []).find((item) => item.title === page.title)
    ?? (chapter?.pages ?? []).find((item) => item.title === "Final View");
  const files = new Set(pathsIn(record?.sourceComponent));
  for (const asset of record?.assets ?? []) {
    for (const file of [...pathsIn(asset.sourceComponent), ...pathsIn(asset.dataSource), ...pathsIn(asset.source)]) files.add(file);
  }
  const gaps = [];
  const dependencies = [];
  for (const file of files) {
    if (await exists(root, file)) dependencies.push({ path: file, role: roleFor(file) });
    else gaps.push(file);
  }
  if (spread) {
    const mounted = (selection?.selections ?? []).filter((item) => spread.ids?.includes(item.archetypeId));
    if (!mounted.length) gaps.push(`No mounted geometry is selected for ${spread.label}.`);
    for (const item of mounted) {
      const file = `data/experiments/carved-mass-solidified/${item.archetypeId}-${item.candidateId}-${item.continuationId}.json`;
      if (await exists(root, file)) dependencies.push({ path: file, role: "geometry" });
      else gaps.push(file);
    }
  }
  const component = dependencies.some((item) => item.role === "component" || item.path.endsWith(".tsx"));
  if (!component && !spread) gaps.push("The page component was not resolved.");
  return {
    dependencies,
    coverage: gaps.length ? "partial" : "complete",
    gaps,
  };
}

function roleFor(file) {
  if (file.includes("carved-mass-solidified")) return "geometry";
  if (file.startsWith("data/") || file.endsWith(".json")) return "data-revision";
  if (file.startsWith("public/")) return "media";
  return "component";
}

async function exists(root, file) {
  try {
    await access(path.join(root, file));
    return true;
  } catch {
    return false;
  }
}
