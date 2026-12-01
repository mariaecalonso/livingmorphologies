"use client";

import { useEffect, useState } from "react";
import { drawPlacedMeshes, type PlacedMesh } from "@/lib/skill4/draw-placed";
import type { IsoMesh } from "@/lib/scan/isomesh";

const ROLES = ["small", "medium", "large", "cross"] as const;
const MATERIAL: [number, number, number] = [0.84, 0.84, 0.82];
const YAW = 0.85;
const PITCH = -0.55;

type Packed = { triangles: number; positions: string; normals: string; indices: string };

function unpack(packed: Packed): IsoMesh {
  const view = (value: string) => {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes.buffer;
  };
  return {
    triangles: packed.triangles,
    positions: new Float32Array(view(packed.positions)),
    normals: new Float32Array(view(packed.normals)),
    indices: new Uint32Array(view(packed.indices)),
  };
}

function frameOf(mesh: IsoMesh) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minX = Math.min(minX, mesh.positions[index]);
    minY = Math.min(minY, mesh.positions[index + 1]);
    minZ = Math.min(minZ, mesh.positions[index + 2]);
    maxX = Math.max(maxX, mesh.positions[index]);
    maxY = Math.max(maxY, mesh.positions[index + 1]);
    maxZ = Math.max(maxZ, mesh.positions[index + 2]);
  }
  return {
    lookAt: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    span: Math.max(maxX - minX, maxY - minY, maxZ - minZ),
  };
}

function placed(id: string, mesh: IsoMesh): PlacedMesh {
  return { id, mesh, translate: { x: 0, y: 0, z: 0 }, selected: false, plain: true, color: MATERIAL };
}

type Study = { id: string; note?: string; half: Packed; one: Packed; two: Packed };

function columnsOf(body: Study) {
  const wide = [
    { id: "half", label: "Stitched", mesh: unpack(body.half) },
    { id: "one", label: "1 blur", mesh: unpack(body.one) },
    { id: "two", label: "Compensated", mesh: unpack(body.two) },
  ];
  const close = wide.map((panel) => ({ id: `close-${panel.id}`, label: `Close · ${panel.label}`, mesh: panel.mesh }));
  return { wide, close };
}

export function DistanceFieldReview() {
  const [role, setRole] = useState<(typeof ROLES)[number]>("medium");
  const [body, setBody] = useState<Study | null>(null);

  useEffect(() => {
    let alive = true;
    setBody(null);
    void fetch(`/api/skill4/distance-field?role=${role}`)
      .then((response) => response.json())
      .then((next) => {
        if (alive) setBody(next);
      })
      .catch(() => {
        if (alive) setBody(null);
      });
    return () => {
      alive = false;
    };
  }, [role]);

  useEffect(() => {
    if (!body) return;
    let frame = 0;
    const draw = () => {
      const columns = columnsOf(body);
      const bounds = frameOf(columns.wide[0].mesh);
      let nearest = bounds.lookAt;
      let nearestDistance = Infinity;
      const mesh = columns.wide[0].mesh;
      for (let index = 0; index < mesh.positions.length; index += 90) {
        const x = mesh.positions[index];
        const y = mesh.positions[index + 1];
        const z = mesh.positions[index + 2];
        const distance = Math.hypot(x - bounds.lookAt.x, y - bounds.lookAt.y, z - bounds.lookAt.z);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = { x, y, z };
        }
      }
      const paint = (panel: { id: string; mesh: IsoMesh }, span: number, lookAt: { x: number; y: number; z: number }) => {
        const canvas = document.querySelector(`[data-distance-panel="${panel.id}"]`) as HTMLCanvasElement | null;
        if (!canvas || canvas.clientWidth < 8) return;
        drawPlacedMeshes(canvas, [placed(panel.id, panel.mesh)], YAW, PITCH, span, false, 4.6, false, 1, lookAt, false, false, undefined, 1, 900, [0, 0, 0, 1], "hybrid");
      };
      columns.wide.forEach((panel) => paint(panel, bounds.span, bounds.lookAt));
      columns.close.forEach((panel) => paint(panel, bounds.span * 0.22, nearest));
    };
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  }, [body]);

  return (
    <main className="hybrid-view" style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: "1.2rem", padding: "0.6rem 1.4rem 1rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "1.4rem" }}>
        <p className="hybrid-units">Same material, light, and camera</p>
        <p className="hybrid-units">{body ? `${body.id} · ${body.note ?? ""}` : "Loading the experimental reconstruction."}</p>
      </div>
      <div className="hybrid-layout-controls">
        {ROLES.map((item) => (
          <button key={item} type="button" data-active={item === role || undefined} onClick={() => setRole(item)}>{item}</button>
        ))}
      </div>
      {body ? (["wide", "close"] as const).map((row) => {
        const panels = columnsOf(body)[row];
        return (
          <div key={row} style={{ display: "grid", gridTemplateColumns: `repeat(${panels.length}, minmax(0, 1fr))`, gap: "0.8rem", flex: "1 1 auto", minHeight: 0 }}>
            {panels.map((panel) => (
              <div key={panel.id} style={{ display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, gap: "0.3rem" }}>
                <p className="hybrid-units">{panel.label}</p>
                <div className="hybrid-stage" style={{ flex: "1 1 auto", minHeight: "7rem" }}>
                  <canvas className="hybrid-stage-canvas" data-distance-panel={panel.id} />
                </div>
              </div>
            ))}
          </div>
        );
      }) : null}
    </main>
  );
}
