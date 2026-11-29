import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FINAL_CLUSTER_GENERATOR, type FinalClusterPairId } from "@/lib/skill4/final-cluster-pairs";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";

/** Curator shortlist for a physical catalogue. Not an assembly and not a production catalog. */
export const CLUSTER_PRINT_SELECTION_CONTRACT = "skill5-cluster-print-selection-v1";

export const PRINT_SELECTION_CATEGORIES = [
  { id: "workspace-workspace", mark: "W×W" },
  { id: "gathering-gathering", mark: "G×G" },
  { id: "lobby-lobby", mark: "L×L" },
  { id: "workspace-gathering", mark: "W×G" },
  { id: "lobby-gathering", mark: "L×G" },
  { id: "workspace-lobby", mark: "L×W" },
  { id: "mixed", mark: "L×W×G" },
] as const satisfies readonly { id: FinalClusterPairId; mark: string }[];

export type PrintSelectionCategoryId = (typeof PRINT_SELECTION_CATEGORIES)[number]["id"];

export type PrintClusterRecord = {
  id: string;
  tileCount: number;
  intent: string;
  names: string[];
  mix: { workspace: number; lobby: number; gathering: number };
  count: number;
};

export type PrintSelectionDocument = {
  contract: typeof CLUSTER_PRINT_SELECTION_CONTRACT;
  assemblyId: string | null;
  updatedAt: string;
  categories: Record<PrintSelectionCategoryId, string[]>;
};

type StoredCluster = {
  id?: string;
  tileCount?: number;
  intent?: string;
  names?: string[];
  typologyMix?: { workspace?: number; lobby?: number; gathering?: number };
  validated?: boolean;
  generator?: string;
};

const SELECTION_FILE = path.join(process.cwd(), "data", "skill5", "cluster-print-selection.json");
const SHORTLIST = 3;

let catalogCache: Map<PrintSelectionCategoryId, PrintClusterRecord[]> | null = null;

function readCatalog(pairId: PrintSelectionCategoryId): PrintClusterRecord[] {
  if (!catalogCache) catalogCache = new Map();
  const cached = catalogCache.get(pairId);
  if (cached) return cached;
  const file = path.join(process.cwd(), "data", "skill4", "final-clusters-pairs", `${pairId}.json`);
  const body = JSON.parse(readFileSync(file, "utf8")) as { clusters?: StoredCluster[] };
  const records = (body.clusters ?? [])
    .filter((item) => item.validated !== false && item.generator === FINAL_CLUSTER_GENERATOR && typeof item.id === "string")
    .map((item) => ({
      id: item.id as string,
      tileCount: item.tileCount ?? 0,
      intent: item.intent ?? "",
      names: item.names ?? [],
      mix: {
        workspace: item.typologyMix?.workspace ?? 0,
        lobby: item.typologyMix?.lobby ?? 0,
        gathering: item.typologyMix?.gathering ?? 0,
      },
      count: 0,
    }));
  catalogCache.set(pairId, records);
  return records;
}

function a07Counts(): { assemblyId: string | null; counts: Map<string, number> } {
  const assembly = selectedClusterAssembly();
  const counts = new Map<string, number>();
  for (const occupancy of assembly?.occupancy ?? []) {
    const key = `${occupancy.programId}:${occupancy.finishedClusterId}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return { assemblyId: assembly?.assemblyId ?? null, counts };
}

function scoreAgainst(candidate: PrintClusterRecord, picked: readonly PrintClusterRecord[]) {
  if (picked.length === 0) return 0;
  const newIntent = picked.every((item) => item.intent !== candidate.intent) ? 4 : 0;
  const newSize = picked.every((item) => item.tileCount !== candidate.tileCount) ? 3 : 0;
  return newIntent + newSize;
}

function extremes(group: PrintClusterRecord[], count: number) {
  const bySize = [...group].sort((a, b) => a.tileCount - b.tileCount || a.id.localeCompare(b.id));
  if (count === 1) return [bySize[0]];
  const chosen = [bySize[0]];
  const largest = bySize[bySize.length - 1];
  if (largest.id !== chosen[0].id) chosen.push(largest);
  return chosen.slice(0, count);
}

function diverse(pool: PrintClusterRecord[], picked: PrintClusterRecord[], count: number) {
  const chosen = [...picked];
  const rest = pool.filter((item) => !chosen.some((kept) => kept.id === item.id));
  const added: PrintClusterRecord[] = [];
  while (added.length < count && rest.length > 0) {
    let bestIndex = 0;
    let bestScore = -1;
    for (let index = 0; index < rest.length; index += 1) {
      const score = scoreAgainst(rest[index], chosen);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
    const [next] = rest.splice(bestIndex, 1);
    chosen.push(next);
    added.push(next);
  }
  return added;
}

export function recommendPrintClusters(records: PrintClusterRecord[]) {
  // Count decides the rank. Equal counts stay in production-catalogue order,
  // so a frequency tie and a catalogue supplement prefer the earlier cluster.
  const ranked = [...records].sort((a, b) => b.count - a.count);
  const picks: PrintClusterRecord[] = [];
  let index = 0;
  while (picks.length < SHORTLIST && index < ranked.length) {
    const count = ranked[index].count;
    const group: PrintClusterRecord[] = [];
    while (index < ranked.length && ranked[index].count === count) {
      group.push(ranked[index]);
      index += 1;
    }
    const room = SHORTLIST - picks.length;
    if (group.length <= room) picks.push(...group);
    else if (count > 0) picks.push(...extremes(group, room));
    else picks.push(...diverse(group, picks, room));
  }
  return picks.slice(0, SHORTLIST);
}

export function printSelectionCatalog() {
  const { assemblyId, counts } = a07Counts();
  const categories = PRINT_SELECTION_CATEGORIES.map((category) => {
    const records = readCatalog(category.id).map((record) => ({
      ...record,
      count: counts.get(`${category.id}:${record.id}`) ?? 0,
    }));
    const recommended = recommendPrintClusters(records);
    const ranked = [...records].sort((a, b) => b.count - a.count);
    return {
      ...category,
      ranked: ranked.map((record) => ({
        ...record,
        source: record.count > 0 ? "a07" as const : "catalogue" as const,
      })),
      recommended: recommended.map((record) => record.id),
    };
  });
  return { assemblyId, categories, saved: readPrintSelection() };
}

export function readPrintSelection(): PrintSelectionDocument | null {
  if (!existsSync(SELECTION_FILE)) return null;
  try {
    const body = JSON.parse(readFileSync(SELECTION_FILE, "utf8")) as PrintSelectionDocument;
    if (body.contract !== CLUSTER_PRINT_SELECTION_CONTRACT) return null;
    return body;
  } catch {
    return null;
  }
}

export function writePrintSelection(categories: Record<string, string[]>) {
  const catalog = printSelectionCatalog();
  const next = {} as PrintSelectionDocument["categories"];
  for (const category of catalog.categories) {
    const requested = categories[category.id];
    if (!Array.isArray(requested) || requested.length < 1 || requested.length > SHORTLIST) {
      throw new Error(`${category.mark} needs one to three clusters.`);
    }
    const known = new Set(category.ranked.map((record) => record.id));
    const unique = [...new Set(requested)];
    if (unique.length !== requested.length || unique.some((id) => !known.has(id))) {
      throw new Error(`${category.mark} contains a cluster that is not in the production catalogue.`);
    }
    next[category.id] = unique;
  }
  const document: PrintSelectionDocument = {
    contract: CLUSTER_PRINT_SELECTION_CONTRACT,
    assemblyId: catalog.assemblyId,
    updatedAt: new Date().toISOString(),
    categories: next,
  };
  writeFileSync(SELECTION_FILE, `${JSON.stringify(document, null, 2)}\n`);
  return document;
}
