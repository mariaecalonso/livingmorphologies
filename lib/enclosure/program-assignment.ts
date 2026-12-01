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

/** Share of the pocket that stays open. Research is fully enclosed. */
export const OPENNESS_RANGES: { id: string; name: string; min: number; max: number }[] = [
  { id: "public-lobby", name: "Public Lobby", min: 0.85, max: 0.95 },
  { id: "private-staff-lobby", name: "Private Staff Lobby", min: 0.70, max: 0.85 },
  { id: "waterfront-gathering", name: "Waterfront Gathering", min: 0.80, max: 0.90 },
  { id: "indoor-public-gathering", name: "Indoor Public Gathering", min: 0.60, max: 0.80 },
  { id: "interdisciplinary-collaboration-hub", name: "Collaboration Hub", min: 0.50, max: 0.70 },
  { id: "public-exhibition-gallery", name: "Exhibition Gallery", min: 0.30, max: 0.50 },
  { id: "public-restaurant", name: "Public Restaurant", min: 0.50, max: 0.70 },
  { id: "staff-dining", name: "Staff Dining", min: 0.40, max: 0.60 },
  { id: "architecture-design-studio", name: "Architecture Design Studio", min: 0.35, max: 0.50 },
  { id: "product-design-studio", name: "Product Design Studio", min: 0.30, max: 0.45 },
  { id: "prototyping-fabrication-lab", name: "Digital Fabrication Lab", min: 0.10, max: 0.20 },
  { id: "biological-research-lab", name: "Biological Research Lab", min: 0, max: 0 },
];

/** Clusters without a named room keep their zoning category. */
export const CATEGORY_OPENNESS: { id: AssignmentKind; name: string; min: number; max: number }[] = [
  { id: "lobby", name: "Lobby, no named room", min: 0.78, max: 0.88 },
  { id: "gathering", name: "Gathering, no named room", min: 0.55, max: 0.75 },
  { id: "workspace", name: "Workspace, no named room", min: 0.30, max: 0.50 },
];

export function defaultOpenness(id: string) {
  const room = OPENNESS_RANGES.find((item) => item.id === id);
  if (room) return (room.min + room.max) / 2;
  const category = CATEGORY_OPENNESS.find((item) => item.id === id);
  if (category) return (category.min + category.max) / 2;
  return 0.7;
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
