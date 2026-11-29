"use client";

import { useEffect, useMemo } from "react";
import { BufferAttribute, BufferGeometry, DoubleSide, MeshBasicMaterial } from "three";
import type { AccessMark, FlowLine, WalkView } from "./pedestrian-reading";
import type { SiteRoad, XZ } from "@/lib/skill5/site-model";

const WALK_Y = 7.2;
const FLOW = "#49d7de";
const PRIMARY_HALF = 5.4;
const SECONDARY_HALF = 3.2;

export type RoadSummary = {
  count: number;
  feet: number;
  local: { count: number; feet: number };
  causeway: { count: number; feet: number };
  expressway: { count: number; feet: number };
  ramp: { count: number; feet: number };
  elevated: number;
  deckSamples: number;
  deckVertices: number;
};

function lengthOf(path: readonly XZ[]) {
  let length = 0;
  for (let index = 1; index < path.length; index += 1) length += Math.hypot(path[index][0] - path[index - 1][0], path[index][1] - path[index - 1][1]);
  return length;
}

function tally(roads: readonly SiteRoad[], kind: SiteRoad["kind"]) {
  const chosen = roads.filter((road) => road.kind === kind);
  return { count: chosen.length, feet: chosen.reduce((sum, road) => sum + lengthOf(road.path), 0) };
}

export function roadSummary(roads: readonly SiteRoad[]): RoadSummary {
  let deckSamples = 0;
  let deckVertices = 0;
  for (const road of roads) {
    if (!road.elevated) continue;
    deckVertices += road.deckFeet?.length ?? road.path.length;
    deckSamples += road.deckFeet?.filter((value) => typeof value === "number").length ?? 0;
  }
  return {
    count: roads.length,
    feet: roads.reduce((sum, road) => sum + lengthOf(road.path), 0),
    local: tally(roads, "local"),
    causeway: tally(roads, "causeway"),
    expressway: tally(roads, "expressway"),
    ramp: tally(roads, "ramp"),
    elevated: roads.filter((road) => road.elevated).length,
    deckSamples,
    deckVertices,
  };
}

function ribbonGeometry(lines: readonly FlowLine[], half: number) {
  const positions: number[] = [];
  for (const line of lines) {
    const dx = line.bx - line.ax;
    const dz = line.bz - line.az;
    const span = Math.hypot(dx, dz) || 1;
    const px = (-dz / span) * half;
    const pz = (dx / span) * half;
    positions.push(
      line.ax + px, WALK_Y, line.az + pz,
      line.ax - px, WALK_Y, line.az - pz,
      line.bx + px, WALK_Y, line.bz + pz,
      line.ax - px, WALK_Y, line.az - pz,
      line.bx - px, WALK_Y, line.bz - pz,
      line.bx + px, WALK_Y, line.bz + pz,
    );
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  return geometry;
}

function FlowRibbon({ lines, half, opacity }: { lines: readonly FlowLine[]; half: number; opacity: number }) {
  const geometry = useMemo(() => ribbonGeometry(lines, half), [lines, half]);
  const material = useMemo(() => new MeshBasicMaterial({ color: FLOW, transparent: true, opacity, side: DoubleSide, depthWrite: false, toneMapped: false }), [opacity]);
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);
  if (lines.length === 0) return null;
  return <mesh geometry={geometry} material={material} renderOrder={8} frustumCulled={false} raycast={() => null} />;
}

export function MovementLayer({
  view,
  flows,
  access,
}: {
  view: WalkView;
  flows: readonly FlowLine[];
  access: readonly AccessMark[];
}) {
  const primary = useMemo(() => flows.filter((line) => line.rank === "primary"), [flows]);
  const secondary = useMemo(() => flows.filter((line) => line.rank === "secondary"), [flows]);
  return (
    <>
      {view === "movement" ? <FlowRibbon lines={secondary} half={SECONDARY_HALF} opacity={0.7} /> : null}
      {view === "movement" ? <FlowRibbon lines={primary} half={PRIMARY_HALF} opacity={0.96} /> : null}
      {view === "access" ? access.map((mark) => {
        const primary = mark.rank !== "secondary";
        const outer = primary ? 12 : 8;
        const inner = primary ? 8 : 5.6;
        const dot = primary ? 4.6 : 2.6;
        return (
          <group key={`${mark.x.toFixed(1)}:${mark.z.toFixed(1)}`} position={[mark.x, WALK_Y, mark.z]} rotation={[-Math.PI / 2, 0, 0]}>
            <mesh renderOrder={8}>
              <ringGeometry args={[inner, outer, 40]} />
              <meshBasicMaterial color="#f4f4f0" side={DoubleSide} depthWrite={false} toneMapped={false} transparent opacity={primary ? 1 : 0.8} />
            </mesh>
            <mesh position={[0, 0, 0.2]} renderOrder={8}>
              <circleGeometry args={[dot, 28]} />
              <meshBasicMaterial color={FLOW} side={DoubleSide} depthWrite={false} toneMapped={false} transparent opacity={primary ? 1 : 0.72} />
            </mesh>
          </group>
        );
      }) : null}
    </>
  );
}
