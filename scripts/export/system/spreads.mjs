/**
 * Final View spreads are rows of the morphology catalogue.
 * Their labels are read from that source. They are not a fixed list in the exporter.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

export const FINAL_VIEW_SOURCE = "components/final-morphology-catalogue.tsx";

export function discoverFinalViewSpreads(source) {
  const start = source.indexOf("const ROWS = [");
  if (start < 0) {
    return { ok: false, spreads: [], reason: "The Final View catalogue has no ROWS list, so its spreads cannot be covered." };
  }
  const slice = source.slice(start);
  const end = slice.indexOf("] as const");
  if (end < 0) {
    return { ok: false, spreads: [], reason: "The Final View ROWS list could not be closed, so its spreads cannot be covered." };
  }
  const body = slice.slice(0, end);
  const spreads = [];
  const blocks = body.split(/\{\s*id:/).slice(1);
  for (const block of blocks) {
    const label = block.match(/label:\s*"([^"]+)"/)?.[1];
    const idList = block.match(/ids:\s*\[([^\]]*)\]/)?.[1] ?? "";
    const ids = [...idList.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    if (!label) {
      return { ok: false, spreads: [], reason: "A Final View row has no label, so the spread list is incomplete." };
    }
    spreads.push({ label, ids });
  }
  if (!spreads.length) {
    return { ok: false, spreads: [], reason: "The Final View catalogue listed no spreads." };
  }
  return { ok: true, spreads, reason: "" };
}

export async function readFinalViewSpreads(root) {
  try {
    const source = await readFile(path.join(root, FINAL_VIEW_SOURCE), "utf8");
    return discoverFinalViewSpreads(source);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { ok: false, spreads: [], reason: "The Final View catalogue source is missing, so its spreads cannot be covered." };
    }
    throw error;
  }
}

/** Keep the catalogue index so a filtered capture still uses the authored file letter. */
export function selectedSpreadLabels(labels, filter) {
  const wanted = new Set(filter ?? []);
  return labels
    .map((label, index) => ({ label, index }))
    .filter((item) => item.label && (!wanted.size || wanted.has(item.label)));
}

export function spreadFilterFromEnv(env = process.env) {
  return (env.WORKFLOW_EXPORT_SPREADS ?? "").split("|").map((item) => item.trim()).filter(Boolean);
}

export function spreadOnlyFromEnv(env = process.env) {
  return env.WORKFLOW_EXPORT_SPREAD_ONLY === "1";
}
