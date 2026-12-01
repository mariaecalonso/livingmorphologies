import inputs from "@/data/skill5/site-inputs-v1.json";
import { SITE_ANALYSIS_GENERATED_CONTRACT, SITE_ANALYSIS_GENERATED_KEY } from "@/lib/skill5/site-analysis-bundle";

export type PedestrianCandidate = {
  id: string;
  title: string;
  label: string;
  role: "access" | "baywalk";
  /** Parcel-edge contact, or the southern end of the recorded Baywalk. Not a moved copy. */
  measuredX: number;
  measuredZ: number;
  sidewalkX: number | null;
  sidewalkZ: number | null;
  path: readonly { x: number; z: number }[];
  sidewalk: string | null;
  side: string | null;
  gapFeet: number | null;
  lengthFeet: number | null;
  parcelDistanceFeet: number | null;
  limitation: string;
};

type Quantity = { id?: string; value?: number };
type Setting = { id?: string; value?: string };
type PointRecord = { x?: number; z?: number; role?: string };
type RecordGeometry = {
  type?: string;
  from?: PointRecord;
  to?: PointRecord;
  paths?: PointRecord[][];
};
type InputRecord = {
  id?: string;
  kind?: string;
  title?: string;
  quantities?: Quantity[];
  geometry?: RecordGeometry;
  settings?: Setting[];
  reliability?: string;
  gaps?: string[];
};

const SEARCH_FEET = 30;

function quantity(record: InputRecord, id: string) {
  const value = record.quantities?.find((item) => item.id === id)?.value;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function setting(record: InputRecord, id: string) {
  const value = record.settings?.find((item) => item.id === id)?.value;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function point(value: PointRecord | undefined) {
  if (!value || typeof value.x !== "number" || typeof value.z !== "number") return null;
  if (!Number.isFinite(value.x) || !Number.isFinite(value.z)) return null;
  return { x: value.x, z: value.z, role: value.role ?? "" };
}

function limitation(record: InputRecord) {
  return [record.reliability, ...(record.gaps ?? [])].filter((item): item is string => typeof item === "string" && item.length > 0).join(" ");
}

function accessCandidate(record: InputRecord): PedestrianCandidate | null {
  if (record.kind !== "access" || typeof record.id !== "string" || typeof record.title !== "string") return null;
  const from = point(record.geometry?.from);
  const to = point(record.geometry?.to);
  const edge = to?.role === "parcel-edge" ? to : from?.role === "parcel-edge" ? from : to ?? from;
  if (!edge) return null;
  const sidewalk = from?.role === "sidewalk" ? from : null;
  const sidewalkName = setting(record, "sidewalk");
  return {
    id: record.id,
    title: record.title,
    label: sidewalkName ?? record.title,
    role: "access",
    measuredX: edge.x,
    measuredZ: edge.z,
    sidewalkX: sidewalk && (sidewalk.x !== edge.x || sidewalk.z !== edge.z) ? sidewalk.x : null,
    sidewalkZ: sidewalk && (sidewalk.x !== edge.x || sidewalk.z !== edge.z) ? sidewalk.z : null,
    path: [],
    sidewalk: sidewalkName,
    side: setting(record, "side"),
    gapFeet: quantity(record, "gap"),
    lengthFeet: null,
    parcelDistanceFeet: null,
    limitation: limitation(record),
  };
}

function baywalkCandidate(record: InputRecord): PedestrianCandidate | null {
  if (record.kind !== "baywalk" || typeof record.id !== "string" || typeof record.title !== "string") return null;
  const path = (record.geometry?.paths ?? []).flatMap((line) => line.map(point).filter((item): item is { x: number; z: number; role: string } => item !== null));
  if (path.length < 2) return null;
  const south = path.reduce((best, item) => item.z < best.z ? item : best, path[0]);
  return {
    id: record.id,
    title: record.title,
    label: "Baywalk",
    role: "baywalk",
    measuredX: south.x,
    measuredZ: south.z,
    sidewalkX: null,
    sidewalkZ: null,
    path,
    sidewalk: null,
    side: null,
    gapFeet: null,
    lengthFeet: quantity(record, "length"),
    parcelDistanceFeet: quantity(record, "parcelDistance"),
    limitation: limitation(record),
  };
}

function collectCandidates(records: readonly InputRecord[]) {
  const candidates: PedestrianCandidate[] = [];
  for (const record of records) {
    const access = accessCandidate(record);
    if (access) candidates.push(access);
    const baywalk = baywalkCandidate(record);
    if (baywalk) candidates.push(baywalk);
  }
  return candidates;
}

function frozenRecords() {
  const groups = (inputs as { groups?: { records?: InputRecord[] }[] }).groups ?? [];
  return groups.flatMap((group) => group.records ?? []);
}

function storedPedestrianRecords(): InputRecord[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SITE_ANALYSIS_GENERATED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      contract?: string;
      approved?: boolean;
      pedestrian?: { status?: string; records?: InputRecord[] };
    };
    if (parsed.contract !== SITE_ANALYSIS_GENERATED_CONTRACT || parsed.approved !== false) return null;
    if (parsed.pedestrian?.status !== "generated" || !Array.isArray(parsed.pedestrian.records)) return null;
    return parsed.pedestrian.records;
  } catch {
    return null;
  }
}

/**
 * All four analysis layers for Site Integration.
 * A live browser record is preferred. The frozen file is the fallback.
 * Neither source is approved, and neither source supplies weights.
 */
export function readSiteIntegrationInputs(): {
  source: "live" | "frozen";
  approved: false;
  weighted: false;
  sun: unknown;
  wind: unknown;
  views: unknown;
  pedestrian: unknown;
  limitation: string;
} {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(SITE_ANALYSIS_GENERATED_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          contract?: string;
          approved?: boolean;
          sun?: unknown;
          wind?: unknown;
          views?: unknown;
          pedestrian?: unknown;
        };
        if (parsed.contract === SITE_ANALYSIS_GENERATED_CONTRACT && parsed.approved === false && parsed.sun && parsed.wind && parsed.views && parsed.pedestrian) {
          return {
            source: "live",
            approved: false,
            weighted: false,
            sun: parsed.sun,
            wind: parsed.wind,
            views: parsed.views,
            pedestrian: parsed.pedestrian,
            limitation: "Live generated record. Not approved and not weighted.",
          };
        }
      }
    } catch {
      // Fall through to the frozen file.
    }
  }
  const groups = (inputs as { groups?: { study?: string; records?: unknown[] }[] }).groups ?? [];
  const of = (study: string) => groups.filter((group) => group.study === study);
  return {
    source: "frozen",
    approved: false,
    weighted: false,
    sun: { status: "fallback", note: "Frozen solar positions. Exposure grids are not in this file.", groups: of("Sun + Shadows") },
    wind: { status: "fallback", note: "Frozen airport directions. Not a local airflow field.", groups: of("Wind") },
    views: { status: "fallback", note: "Frozen sightline and road records.", groups: [...of("Views + Road Proximity"), ...of("Views + Noise")] },
    pedestrian: { status: "fallback", note: "Frozen access and Baywalk records.", groups: [...of("Pedestrian Mobility + Baywalk"), ...of("Pedestrian Mobility")] },
    limitation: "The live browser record is missing or invalid, so this is the frozen file. Exposure grids are not in that file.",
  };
}

/**
 * Pedestrian access contacts and the named Baywalk.
 * A generated browser dataset is used when it is present and valid.
 * Otherwise the frozen site-input file remains the source.
 */
export function pedestrianCandidates(): PedestrianCandidate[] {
  const live = storedPedestrianRecords();
  const fromLive = live ? collectCandidates(live) : [];
  if (fromLive.length > 0) return fromLive;
  return collectCandidates(frozenRecords());
}

/**
 * First open cell within 30 ft of a boundary contact, walking toward the parcel centroid.
 * The measured coordinate is not changed. A line with no parcel contact is not resolved.
 */
export function resolveCandidate(
  candidate: PedestrianCandidate,
  inside: (x: number, z: number) => boolean,
  cellFeet: number,
  towardX: number,
  towardZ: number,
): { x: number; z: number } | null {
  if (candidate.role !== "access") return null;
  if (inside(candidate.measuredX, candidate.measuredZ)) {
    return { x: candidate.measuredX, z: candidate.measuredZ };
  }
  const dx = towardX - candidate.measuredX;
  const dz = towardZ - candidate.measuredZ;
  const length = Math.hypot(dx, dz);
  if (length < 1e-6) return null;
  const step = Math.max(0.5, cellFeet * 0.5);
  for (let distance = step; distance <= SEARCH_FEET; distance += step) {
    const x = candidate.measuredX + (dx / length) * distance;
    const z = candidate.measuredZ + (dz / length) * distance;
    if (inside(x, z)) return { x, z };
  }
  return null;
}
