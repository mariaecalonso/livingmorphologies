/** Lightweight side-panel bundle — clusters + void only. Primary shell stays off this path. */

import { BufferAttribute, BufferGeometry, Vector3 } from "three";
import { loadEnclosureBodies } from "@/components/enclosure/warm-payloads";
import {
  terracottaCoverageColor,
  type ProgramAssignment,
} from "@/lib/enclosure/program-assignment";
import {
  degreeVolumesFromAssignment,
  paintVoidDegreeField,
} from "@/lib/enclosure/void-degree-field";
import type { AssemblySolid } from "@/components/site/cluster-assembly-layer";
import assignmentSeed from "@/data/skill5/enclosure-program-assignment-v1.json";

type PackedMesh = { positions: string; indices: string; normals?: string };
type DisplayBodies = { solids: PackedMesh[]; voidMesh: PackedMesh | null };

const ASSIGNMENT = assignmentSeed as unknown as ProgramAssignment;

export type DiagramBundle = {
  /** Full live cluster solids — same payload as the main Enclosure viewport. */
  clusters: BufferGeometry[];
  /** Fewer solids for small analysis canvases only. */
  clusterPreview: BufferGeometry[];
  voidSolid: AssemblySolid | null;
  /** Per-void-vertex enclosure coverage 0–1 for terracotta degree shading. */
  voidCoverage: Float32Array | null;
  voidMesh: BufferGeometry | null;
  primary: BufferGeometry;
  /** Degree map geometry is the void with terracotta vertex colors (analysis preview). */
  degree: BufferGeometry;
  finalSecondary: BufferGeometry | null;
  center: Vector3;
  radius: number;
  guidePoints: Vector3[];
  areaSqFt: number | null;
  primaryPositions: Float32Array;
  primaryIndices: Uint32Array;
};

/** Bump when the live bundle shape changes so warm caches rebuild. */
const BUNDLE_VERSION = "bodies-only-v1";
let bundleWarm: Promise<DiagramBundle> | null = null;
let bundleVersion: string | null = null;

function decodeF32(value: string) {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function decodeU32(value: string) {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function meshGeometry(
  positions: Float32Array,
  indices: Uint32Array,
  extras?: {
    normals?: Float32Array;
    colors?: Float32Array;
    pore?: Float32Array;
    rim?: Float32Array;
    span?: Float32Array;
    cover?: Float32Array;
    age?: Float32Array;
    zoning?: Float32Array;
  },
) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(indices, 1));
  if (extras?.normals) geometry.setAttribute("normal", new BufferAttribute(extras.normals, 3));
  else geometry.computeVertexNormals();
  if (extras?.colors) geometry.setAttribute("color", new BufferAttribute(extras.colors, 3));
  if (extras?.pore) geometry.setAttribute("aPore", new BufferAttribute(extras.pore, 1));
  if (extras?.rim) geometry.setAttribute("aRim", new BufferAttribute(extras.rim, 1));
  if (extras?.span) geometry.setAttribute("aSpan", new BufferAttribute(extras.span, 1));
  if (extras?.cover) geometry.setAttribute("aCover", new BufferAttribute(extras.cover, 1));
  if (extras?.age) geometry.setAttribute("aAge", new BufferAttribute(extras.age, 1));
  if (extras?.zoning) geometry.setAttribute("aZoning", new BufferAttribute(extras.zoning, 1));
  return geometry;
}

function extentsOf(positions: Float32Array) {
  if (positions.length < 3) return null;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function paintDegreeColors(field: Float32Array) {
  const colors = new Float32Array(field.length * 3);
  for (let i = 0, v = 0; i < field.length; i += 1, v += 3) {
    const [r, g, b] = terracottaCoverageColor(field[i] ?? 0);
    colors[v] = r;
    colors[v + 1] = g;
    colors[v + 2] = b;
  }
  return colors;
}

function yieldFrame() {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

async function buildBundle(): Promise<DiagramBundle> {
  const bodiesRaw = await loadEnclosureBodies<DisplayBodies>();
  await yieldFrame();

  const clusters: BufferGeometry[] = [];
  const clusterPreview: BufferGeometry[] = [];
  let allMinY = Infinity;
  let allMaxY = -Infinity;
  let allMinX = Infinity;
  let allMaxX = -Infinity;
  let allMinZ = Infinity;
  let allMaxZ = -Infinity;
  const absorb = (positions: Float32Array) => {
    const ext = extentsOf(positions);
    if (!ext) return;
    allMinX = Math.min(allMinX, ext.minX);
    allMinY = Math.min(allMinY, ext.minY);
    allMinZ = Math.min(allMinZ, ext.minZ);
    allMaxX = Math.max(allMaxX, ext.maxX);
    allMaxY = Math.max(allMaxY, ext.maxY);
    allMaxZ = Math.max(allMaxZ, ext.maxZ);
  };

  let solidIndex = 0;
  for (const solid of bodiesRaw.solids ?? []) {
    const positions = decodeF32(solid.positions);
    const indices = decodeU32(solid.indices);
    if (positions.length < 9 || indices.length < 3) continue;
    const geometry = meshGeometry(positions, indices);
    clusters.push(geometry);
    if (solidIndex < 12) clusterPreview.push(geometry);
    absorb(positions);
    solidIndex += 1;
    if (solidIndex % 8 === 0) await yieldFrame();
  }

  let voidSolid: AssemblySolid | null = null;
  let voidMesh: BufferGeometry | null = null;
  let voidCoverage: Float32Array | null = null;
  let primaryPositions = new Float32Array(0);
  let primaryIndices = new Uint32Array(0);
  let primary = new BufferGeometry();
  let degree = new BufferGeometry();

  if (bodiesRaw.voidMesh) {
    const positions = decodeF32(bodiesRaw.voidMesh.positions);
    const indices = decodeU32(bodiesRaw.voidMesh.indices);
    voidSolid = {
      id: "habitable-void",
      positions,
      indices,
      color: "#0f7377",
      opacity: 1,
    };
    await yieldFrame();
    const volumes = degreeVolumesFromAssignment(
      ASSIGNMENT.clusters ?? [],
      ASSIGNMENT.rooms ?? [],
      {},
    );
    voidCoverage = paintVoidDegreeField(positions, volumes);
    await yieldFrame();
    voidMesh = meshGeometry(positions, indices);
    degree = meshGeometry(positions, indices, {
      colors: paintDegreeColors(voidCoverage),
    });
    /** Side diagrams use the void as a stand-in until Play builds the primary shell. */
    primaryPositions = positions;
    primaryIndices = indices;
    primary = voidMesh;
    absorb(positions);
  }

  const center = new Vector3(
    (allMinX + allMaxX) * 0.5,
    (allMinY + allMaxY) * 0.5,
    (allMinZ + allMaxZ) * 0.5,
  );
  const radius = Math.max(allMaxX - allMinX, allMaxY - allMinY, allMaxZ - allMinZ) * 0.55 || 40;
  const guidePoints = [
    new Vector3(allMinX, allMinY, allMinZ),
    new Vector3(allMaxX, allMaxY, allMaxZ),
  ];

  return {
    clusters,
    clusterPreview,
    voidSolid,
    voidCoverage,
    voidMesh,
    primary,
    degree,
    finalSecondary: null,
    center,
    radius,
    guidePoints,
    areaSqFt: null,
    primaryPositions,
    primaryIndices,
  };
}

export function loadEnclosureDiagramBundle() {
  if (!bundleWarm || bundleVersion !== BUNDLE_VERSION) {
    bundleVersion = BUNDLE_VERSION;
    bundleWarm = buildBundle().catch((reason) => {
      bundleWarm = null;
      throw reason;
    });
  }
  return bundleWarm;
}
