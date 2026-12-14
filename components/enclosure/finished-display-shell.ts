"use client";

/**
 * The finished Enclosure display shell: polished primary membrane plus pocket tubes.
 * Same path the Enclosure lab draws after a warm load. Consolidation only reads the mesh.
 */
import assignmentSeed from "@/data/skill5/enclosure-program-assignment-v1.json";
import zoningSeed from "@/data/skill5/enclosure-program-zoning-v1.json";
import { loadEnclosureSubstrate } from "@/components/enclosure/warm-payloads";
import {
  cacheFromEnvelope,
  envelopeFromCache,
  readDisplayShellCache,
  writeDisplayShellCache,
} from "@/lib/enclosure/display-shell-cache";
import {
  encloseDisplayedNetworkChunked,
  polishDisplayedEnclosureChunked,
  prepareDisplayedEnclosureQuick,
  sealDisplayedPores,
  unifyEnclosureWithTubes,
  writeShellNormals,
} from "@/lib/enclosure/display-shell";
import { buildSecondaryEnclosure, type RoomVolume } from "@/lib/enclosure/derived-enclosure";
import { createGrowth, finishGrowthImmediate } from "@/lib/enclosure/growth";
import {
  CATEGORY_OPENNESS,
  ROOM_COVERAGE,
  defaultOpenness,
  type ProgramAssignment,
} from "@/lib/enclosure/program-assignment";
import type { ProgramSample } from "@/lib/enclosure/program-zoning";
import { DISPLAY_POLISH_ID, loadPrimaryShell, SHELL_BUILD_ID } from "@/lib/enclosure/primary-shell-client";
import type { PorousEnvelope } from "@/lib/enclosure/porous-envelope";
import { NETWORK_THICKNESS_FT, seatNetworkMembraneThickness, solidifyDualMembrane } from "@/lib/enclosure/solidify-membrane";
import type { ExteriorSurface, PackedSubstrate } from "@/lib/enclosure/substrate";

export type FinishedDisplayShell = {
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
};

const ASSIGNMENT_SEED = assignmentSeed as unknown as ProgramAssignment;

function yieldFrame() {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
  });
}

function decodeBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function decodeF32(value: string) {
  const bytes = decodeBytes(value);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function decodeI32(value: string) {
  const bytes = decodeBytes(value);
  return new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function unpackSurface(packed: PackedSubstrate): ExteriorSurface {
  return {
    faceCount: packed.faceCount,
    centers: decodeF32(packed.centers),
    normals: decodeF32(packed.normals),
    areas: decodeF32(packed.areas),
    neighbors: decodeI32(packed.neighbors),
    corners: decodeF32(packed.corners),
  };
}

function unpackSpan(packed: PackedSubstrate, faceCount: number) {
  if (!packed.span) return new Float32Array(faceCount);
  const field = decodeF32(packed.span);
  return field.length === faceCount ? field : new Float32Array(faceCount);
}

function unpackOpenness(packed: PackedSubstrate, faceCount: number) {
  if (!packed.openness) return new Float32Array(faceCount).fill(0.45);
  const field = decodeF32(packed.openness);
  return field.length === faceCount ? field : new Float32Array(faceCount).fill(0.45);
}

function samplesFromZoningFile(): ProgramSample[] {
  const pockets = (zoningSeed as { pockets?: Array<{
    x: number;
    y: number;
    z: number;
    programs?: string[];
    occupancyIds?: string[];
  }> }).pockets ?? [];
  const out: ProgramSample[] = [];
  for (const pocket of pockets) {
    const kind = pocket.programs?.[0];
    if (kind !== "lobby" && kind !== "workspace" && kind !== "gathering") continue;
    out.push({
      x: pocket.x,
      y: pocket.y,
      z: pocket.z,
      kind,
      occupancyId: pocket.occupancyIds?.[0] ?? "",
    });
  }
  return out;
}

function defaultOpennessMap() {
  const next: Record<string, number> = {};
  for (const id of Object.keys(ROOM_COVERAGE)) next[id] = defaultOpenness(id);
  for (const item of CATEGORY_OPENNESS) next[item.id] = defaultOpenness(item.id);
  return next;
}

function detachOpenPores(env: PorousEnvelope) {
  const open = new Float32Array(env.pore);
  env.basePore = new Float32Array(open);
  env.pore = new Float32Array(open);
  return open;
}

async function polishedShell(surface: ExteriorSurface, packed: PackedSubstrate, span: Float32Array, onStatus: (text: string) => void) {
  const hit = await readDisplayShellCache(SHELL_BUILD_ID, DISPLAY_POLISH_ID, "polished");
  if (hit) {
    const next = envelopeFromCache(hit);
    const poreBase = next.basePore.length === next.pore.length ? new Float32Array(next.basePore) : detachOpenPores(next);
    next.basePore = new Float32Array(poreBase);
    next.pore.set(poreBase);
    sealDisplayedPores(next.positions, next.pore, next.span, [], poreBase);
    return next;
  }

  onStatus("Building the enclosure…");
  const growth = createGrowth(surface, packed.seeds, unpackOpenness(packed, surface.faceCount), span);
  finishGrowthImmediate(growth);
  const built = await loadPrimaryShell({
    surface: growth.surface,
    openness: growth.openness,
    span,
    seeds: growth.seeds.map((seed) => seed.point),
  });
  if (!built) throw new Error("The updated enclosure could not be built.");
  await yieldFrame();
  const quick = prepareDisplayedEnclosureQuick(built);
  await yieldFrame();
  const next = solidifyDualMembrane({
    ...built,
    positions: quick.positions,
    normals: quick.normals,
  });
  const poreBase = detachOpenPores(next);
  sealDisplayedPores(next.positions, next.pore, next.span, [], poreBase);
  await writeDisplayShellCache(cacheFromEnvelope(
    { ...next, pore: poreBase, basePore: poreBase },
    SHELL_BUILD_ID,
    DISPLAY_POLISH_ID,
    "base",
  ));
  onStatus("Smoothing the enclosure…");
  await polishDisplayedEnclosureChunked(next.positions, next.indices, next.span, next.normals, yieldFrame);
  seatNetworkMembraneThickness(next.positions, next.normals, next.span, next.basis, NETWORK_THICKNESS_FT, next.rim);
  writeShellNormals(next.positions, next.indices, next.normals);
  next.pore.set(poreBase);
  await encloseDisplayedNetworkChunked(next.positions, next.normals, next.indices, next.pore, next.span, yieldFrame, []);
  seatNetworkMembraneThickness(next.positions, next.normals, next.span, next.basis, NETWORK_THICKNESS_FT, next.rim);
  writeShellNormals(next.positions, next.indices, next.normals);
  next.basePore = new Float32Array(poreBase);
  next.pore.set(poreBase);
  sealDisplayedPores(next.positions, next.pore, next.span, [], poreBase);
  await writeDisplayShellCache(cacheFromEnvelope(
    { ...next, pore: poreBase, basePore: poreBase },
    SHELL_BUILD_ID,
    DISPLAY_POLISH_ID,
    "polished",
  ));
  return next;
}

export async function loadFinishedDisplayShell(onStatus: (text: string) => void): Promise<FinishedDisplayShell> {
  onStatus("Reading the enclosure…");
  const packed = await loadEnclosureSubstrate<PackedSubstrate>();
  const surface = unpackSurface(packed);
  const span = unpackSpan(packed, surface.faceCount);
  const shell = await polishedShell(surface, packed, span, onStatus);
  const openPore = shell.basePore.length === shell.pore.length ? shell.basePore : shell.pore;
  const samples = samplesFromZoningFile();
  const assignment = ASSIGNMENT_SEED;
  const openness = defaultOpennessMap();
  const volumes: RoomVolume[] = (assignment.clusters ?? []).map((cluster) => ({
    key: cluster.roomId ?? cluster.kinds[0] ?? "unassigned",
    min: cluster.min,
    max: cluster.max,
  }));
  onStatus("Seating the enclosure tubes…");
  await yieldFrame();
  const tubes = buildSecondaryEnclosure(
    { ...shell, pore: openPore },
    samples,
    packed.seeds.map((seed) => seed.point),
    volumes,
    openness,
    null,
  );
  if (tubes.positions.length < 9) {
    return { positions: shell.positions, indices: shell.indices, normals: shell.normals };
  }
  const merged = unifyEnclosureWithTubes({ ...shell, pore: openPore }, tubes);
  return { positions: merged.target, indices: merged.indices, normals: merged.normals };
}
