import { NextResponse } from "next/server";
import { programColorBuffers } from "@/lib/enclosure/program-zoning-source";
import { loadEnclosureDisplayBodies } from "@/lib/enclosure/test-substrate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SOLID_DISPLAY_CELL_FT = 1.5;

/** Display weld. The placed meshes stay on disk; this only lightens the inspection drawing. */
function displaySolid(positions: Float32Array, indices: Uint32Array, colors?: Float32Array) {
  const map = new Map<string, number>();
  const remap = new Int32Array(positions.length / 3);
  const coords: number[] = [];
  const colorOut: number[] = [];
  const cell = SOLID_DISPLAY_CELL_FT;
  for (let index = 0; index < positions.length; index += 3) {
    const key = `${Math.round(positions[index] / cell)}:${Math.round(positions[index + 1] / cell)}:${Math.round(positions[index + 2] / cell)}`;
    let id = map.get(key);
    if (id == null) {
      id = coords.length / 3;
      coords.push(positions[index], positions[index + 1], positions[index + 2]);
      if (colors && colors.length === positions.length) colorOut.push(colors[index], colors[index + 1], colors[index + 2]);
      map.set(key, id);
    }
    remap[index / 3] = id;
  }
  const seen = new Set<string>();
  const triangles: number[] = [];
  for (let index = 0; index < indices.length; index += 3) {
    const a = remap[indices[index]];
    const b = remap[indices[index + 1]];
    const c = remap[indices[index + 2]];
    if (a === b || b === c || c === a) continue;
    const key = a < b && b < c ? `${a}:${b}:${c}` : [a, b, c].sort((left, right) => left - right).join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    triangles.push(a, b, c);
  }
  return {
    positions: Float32Array.from(coords),
    indices: Uint32Array.from(triangles),
    colors: colorOut.length === coords.length ? Float32Array.from(colorOut) : null,
  };
}

function packMesh(positions: Float32Array, indices: Uint32Array) {
  return {
    positions: Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).toString("base64"),
    indices: Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).toString("base64"),
  };
}

export async function GET() {
  try {
    const bodies = loadEnclosureDisplayBodies();
    const volumes = programColorBuffers();
    return NextResponse.json({
      solids: bodies.solids.map((solid, index) => {
        const ink = volumes.colors[index];
        const label = volumes.labels[index];
        const display = displaySolid(solid.positions, solid.indices, ink && ink.length === solid.positions.length ? ink : undefined);
        return {
          ...packMesh(display.positions, display.indices),
          programColor: display.colors ? Buffer.from(display.colors.buffer, display.colors.byteOffset, display.colors.byteLength).toString("base64") : null,
          occupancyId: label?.occupancyId ?? null,
          zoneId: label?.zoneId ?? null,
          zoneName: label?.name ?? null,
          zoneKind: label?.kind ?? null,
        };
      }),
      voidMesh: bodies.voidMesh ? packMesh(bodies.voidMesh.positions, bodies.voidMesh.indices) : null,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The enclosure display bodies could not be loaded.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
