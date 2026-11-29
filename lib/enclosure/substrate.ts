/**
 * Enclosure growth reads this and nothing upstream of it.
 * A provider builds the outermost exterior and the lobby seeds.
 * The test provider uses placed clusters plus the habitable void.
 * The interpreted-building provider replaces that body later.
 * Growth does not know which provider ran.
 */

export const ENCLOSURE_SUBSTRATE_CONTRACT = "living-morphologies-enclosure-substrate-v1" as const;

export type SubstrateProviderId = "test-placed-clusters-and-habitable-void" | "interpreted-building";

export type SurfacePoint = { x: number; y: number; z: number };

/** Quad graph of the outermost exterior. Site feet, Y up. */
export type ExteriorSurface = {
  faceCount: number;
  /** Face centers, xyz. */
  centers: Float32Array;
  /** Outward unit normals, xyz per face. */
  normals: Float32Array;
  /** Square feet per face. */
  areas: Float32Array;
  /** Four neighbor face indices per face. -1 when the edge has no neighbor. */
  neighbors: Int32Array;
  /** Four corner positions per face, twelve floats, site feet. */
  corners: Float32Array;
};

export type GrowthSeedId = "public-lobby" | "private-lobby" | "experimental-lobby";

export type GrowthSeed = {
  id: GrowthSeedId;
  label: string;
  source: SurfacePoint;
  point: SurfacePoint;
  face: number;
  distanceFt: number;
};

export type EnclosureSubstrate = {
  contract: typeof ENCLOSURE_SUBSTRATE_CONTRACT;
  provider: SubstrateProviderId;
  provisional: boolean;
  assemblyId: string | null;
  note: string;
  cell: number;
  surface: ExteriorSurface;
  seeds: readonly GrowthSeed[];
  /**
   * Program openness per exterior face, before the roof rule.
   * 0 closes like workspace. 1 stays open like a lobby.
   * The test provider fills this from placed clusters. The interpreted
   * building provider fills it from that model when it takes over.
   */
  openness: Float32Array;
  /**
   * How far the exterior face is spanning the habitable void.
   * 0 sits on a cluster solid. 1 is void-backed. Values between are the blend.
   */
  span: Float32Array;
};

export type PackedSubstrate = {
  contract: typeof ENCLOSURE_SUBSTRATE_CONTRACT;
  provider: SubstrateProviderId;
  provisional: boolean;
  assemblyId: string | null;
  note: string;
  cell: number;
  faceCount: number;
  areaSqFt: number;
  centers: string;
  normals: string;
  areas: string;
  neighbors: string;
  corners: string;
  seeds: GrowthSeed[];
  /** Program openness per face. Absent on older cached payloads. */
  openness?: string;
  /** Solid-to-void span per face. Absent on older cached payloads. */
  span?: string;
};

export function surfaceArea(surface: ExteriorSurface) {
  let area = 0;
  for (let face = 0; face < surface.faceCount; face += 1) area += surface.areas[face];
  return area;
}
