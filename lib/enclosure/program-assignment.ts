/** Proposed room colors. Each stays in the lobby, gathering, or workspace family. */
export const ROOM_COLORS: Record<string, string> = {
  "public-lobby": "#c77e5f",
  "private-staff-lobby": "#8d5342",
  "waterfront-gathering": "#49d7de",
  "indoor-public-gathering": "#5d7c79",
  "public-restaurant": "#d4a574",
  "public-exhibition-gallery": "#8fb8b4",
  "interdisciplinary-collaboration-hub": "#c9b48a",
  "staff-dining": "#6e5848",
  "architecture-design-studio": "#7f96a8",
  "product-design-studio": "#b7c9d4",
  "prototyping-fabrication-lab": "#3e6278",
  "biological-research-lab": "#2c4a42",
};

export type AssignmentKind = "lobby" | "gathering" | "workspace";

export type AssignmentCluster = {
  occupancyId: string;
  zoneId: string;
  kinds: AssignmentKind[];
  roomId: string | null;
  reason: string;
  min: [number, number, number];
  max: [number, number, number];
  centroid: [number, number, number];
};

/**
 * Coverage needed on the enclosure (1 − open-area target).
 * Darker teal / denser secondary = higher coverage.
 */
export const ROOM_COVERAGE: Record<string, number> = {
  "public-lobby": 0.1,
  "private-staff-lobby": 0.23,
  "waterfront-gathering": 0.15,
  "indoor-public-gathering": 0.3,
  "interdisciplinary-collaboration-hub": 0.4,
  "public-exhibition-gallery": 0.6,
  "public-restaurant": 0.4,
  "staff-dining": 0.5,
  /** Workspaces: membrane fully closed over the room (no open network pockets). */
  "architecture-design-studio": 1,
  "product-design-studio": 1,
  "prototyping-fabrication-lab": 1,
  "biological-research-lab": 1,
};

/** Category defaults when a cluster has no named room. */
export const CATEGORY_COVERAGE: Record<AssignmentKind, number> = {
  lobby: 0.17,
  gathering: 0.35,
  workspace: 1,
};

/** Share of the pocket that stays open. Research is fully enclosed. Derived from ROOM_COVERAGE. */
export const OPENNESS_RANGES: { id: string; name: string; min: number; max: number }[] = [
  { id: "public-lobby", name: "Public Lobby", min: 0.9, max: 0.9 },
  { id: "private-staff-lobby", name: "Private Staff Lobby", min: 0.77, max: 0.77 },
  { id: "waterfront-gathering", name: "Waterfront Gathering", min: 0.85, max: 0.85 },
  { id: "indoor-public-gathering", name: "Indoor Public Gathering", min: 0.7, max: 0.7 },
  { id: "interdisciplinary-collaboration-hub", name: "Collaboration Hub", min: 0.6, max: 0.6 },
  { id: "public-exhibition-gallery", name: "Exhibition Gallery", min: 0.4, max: 0.4 },
  { id: "public-restaurant", name: "Public Restaurant", min: 0.6, max: 0.6 },
  { id: "staff-dining", name: "Staff Dining", min: 0.5, max: 0.5 },
  { id: "architecture-design-studio", name: "Architecture Design Studio", min: 0, max: 0 },
  { id: "product-design-studio", name: "Product Design Studio", min: 0, max: 0 },
  { id: "prototyping-fabrication-lab", name: "Digital Fabrication Lab", min: 0, max: 0 },
  { id: "biological-research-lab", name: "Biological Research Lab", min: 0, max: 0 },
];

/** Clusters without a named room keep their zoning category. */
export const CATEGORY_OPENNESS: { id: AssignmentKind; name: string; min: number; max: number }[] = [
  { id: "lobby", name: "Lobby, no named room", min: 0.83, max: 0.83 },
  { id: "gathering", name: "Gathering, no named room", min: 0.65, max: 0.65 },
  { id: "workspace", name: "Workspace, no named room", min: 0, max: 0 },
];

export function defaultCoverage(id: string) {
  if (Object.prototype.hasOwnProperty.call(ROOM_COVERAGE, id)) return ROOM_COVERAGE[id];
  if (id === "lobby" || id === "gathering" || id === "workspace") return CATEGORY_COVERAGE[id];
  return 0.3;
}

export function defaultOpenness(id: string) {
  return Math.max(0, Math.min(1, 1 - defaultCoverage(id)));
}

/** Teal coverage field: light = open, dark = enclosed. */
export function tealCoverageColor(coverage: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, coverage));
  // #58B5B3 → #0f7377
  return [
    0.345 + (0.059 - 0.345) * t,
    0.710 + (0.451 - 0.710) * t,
    0.702 + (0.467 - 0.702) * t,
  ];
}

/** Enclosure-degree on the void: light terracotta = open, dark = higher coverage. */
export function terracottaCoverageColor(coverage: number): [number, number, number] {
  // Stretch midtones so 10% / 57% / 100% rooms separate clearly.
  const t = Math.pow(Math.max(0, Math.min(1, coverage)), 0.85);
  // Pale sand → vivid terracotta → near-black chocolate.
  const light = [0.97, 0.86, 0.76];
  const mid = [0.86, 0.42, 0.28];
  const dark = [0.18, 0.07, 0.04];
  if (t < 0.5) {
    const u = t / 0.5;
    return [
      light[0] + (mid[0] - light[0]) * u,
      light[1] + (mid[1] - light[1]) * u,
      light[2] + (mid[2] - light[2]) * u,
    ];
  }
  const u = (t - 0.5) / 0.5;
  return [
    mid[0] + (dark[0] - mid[0]) * u,
    mid[1] + (dark[1] - mid[1]) * u,
    mid[2] + (dark[2] - mid[2]) * u,
  ];
}

export type ProgramAssignment = {
  contract: "enclosure-program-assignment-v1";
  status: "proposed";
  appliedToSecondary: false;
  assemblyId: string;
  emptyZones: number;
  rooms: { id: string; name: string; kind: AssignmentKind; color: string; count: number }[];
  clusters: AssignmentCluster[];
};
