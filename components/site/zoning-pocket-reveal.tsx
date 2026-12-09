"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { DoubleSide, ExtrudeGeometry, LineBasicMaterial, LineDashedMaterial, LineSegments, MeshBasicMaterial, OrthographicCamera, Shape, ShapeGeometry, Vector3, type BufferGeometry, type Object3D } from "three";
import type { NetworkPocket } from "@/lib/skill5/pockets";
import type { PocketFit } from "@/lib/skill5/pocket-feasibility";
import type { ValidatedPlacement } from "@/lib/skill5/pocket-feasibility";
import { polygonAreaSqFt, polygonCentroid, type ZoneKind, type ZonePoint } from "@/lib/skill5/zoning";

const TEAL = "#49d7de";
const ORANGE = "#c77e5f";
const WHITE = "#f2f2ee";
const STEP = 0.09;

export type ZoningRevealFace = {
  pocket: NetworkPocket;
  fit: PocketFit;
};

export type AssignedRegion = {
  id: string;
  name: string;
  kind: ZoneKind;
  points: readonly ZonePoint[];
  baseFt: number;
  heightFt: number;
};

export type ZoningReveal = {
  mode: "detect" | "assess" | "assign" | "pockets";
  faces: readonly ZoningRevealFace[];
  visible: Record<PocketFit, boolean>;
  selectedId: string | null;
  placements: readonly ValidatedPlacement[];
  replay: number;
  /** Color language held while assignment fades the earlier stage. */
  paint: "detect" | "assess" | "pockets";
  fadeOut: boolean;
  assignment: {
    regions: readonly AssignedRegion[];
    visible: Record<ZoneKind, boolean>;
    extruded: boolean;
  } | null;
  onSelect: (id: string) => void;
};

const KIND_COLOR: Record<ZoneKind, string> = {
  lobby: ORANGE,
  gathering: TEAL,
  workspace: WHITE,
};

function outlinePositions(points: readonly { x: number; z: number }[], y: number) {
  const positions: number[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const from = points[index];
    const to = points[(index + 1) % points.length];
    positions.push(from.x, y, from.z, to.x, y, to.z);
  }
  return new Float32Array(positions);
}

function ease(value: number) {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

function faceColor(mode: ZoningReveal["mode"], fit: PocketFit) {
  if (mode === "detect") return TEAL;
  if (fit === "marginal") return ORANGE;
  if (fit === "unsuitable") return WHITE;
  return TEAL;
}

function fillTarget(mode: ZoningReveal["mode"], fit: PocketFit, selected: boolean) {
  if (fit === "remainder") return selected ? 0.08 : 0.03;
  if (mode === "detect") return selected ? 0.34 : 0.22;
  if (fit === "plausible") return selected ? 0.38 : 0.24;
  if (fit === "marginal") return selected ? 0.38 : 0.24;
  return 0;
}

function edgeTarget(mode: ZoningReveal["mode"], fit: PocketFit, selected: boolean) {
  if (selected) return 1;
  if (fit === "remainder") return 0.72;
  if (mode === "assess" && fit === "unsuitable") return 0.42;
  return 0.92;
}

function RevealedFace({
  face,
  mode,
  delay,
  shown,
  selected,
  fadeOut,
  listen,
  onSelect,
}: {
  face: ZoningRevealFace;
  mode: ZoningReveal["mode"];
  delay: number;
  shown: boolean;
  selected: boolean;
  fadeOut: boolean;
  listen: boolean;
  onSelect: (id: string) => void;
}) {
  const fill = useRef<MeshBasicMaterial>(null);
  const edge = useRef<LineBasicMaterial>(null);
  const dash = useRef<LineDashedMaterial>(null);
  const dashed = useRef<LineSegments>(null);
  const born = useRef<number | null>(null);
  const fade = useRef(fadeOut ? 0 : 1);
  const remainder = face.fit === "remainder";
  const geometry = useMemo(() => {
    const shape = new Shape();
    shape.moveTo(face.pocket.points[0].x, face.pocket.points[0].z);
    for (let index = 1; index < face.pocket.points.length; index += 1) shape.lineTo(face.pocket.points[index].x, face.pocket.points[index].z);
    shape.closePath();
    const next = new ShapeGeometry(shape);
    next.rotateX(Math.PI / 2);
    next.translate(0, remainder ? 0.22 : 0.4, 0);
    return next;
  }, [face.pocket.points, remainder]);
  const line = useMemo(() => outlinePositions(face.pocket.points, remainder ? 0.7 : 0.95), [face.pocket.points, remainder]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useLayoutEffect(() => {
    dashed.current?.computeLineDistances();
  }, [line]);
  useFrame((state, delta) => {
    if (born.current == null) born.current = state.clock.elapsedTime;
    const target = fadeOut ? 0 : 1;
    fade.current += (target - fade.current) * (1 - Math.exp(-delta * 2.4));
    if (Math.abs(fade.current - target) < 0.01) fade.current = target;
    const t = (shown ? ease((state.clock.elapsedTime - born.current - delay) / 0.28) : 0) * fade.current;
    const opacity = edgeTarget(mode, face.fit, selected) * t;
    if (fill.current) fill.current.opacity = fillTarget(mode, face.fit, selected) * t;
    if (edge.current) edge.current.opacity = opacity;
    if (dash.current) dash.current.opacity = opacity;
  });
  const color = selected ? WHITE : faceColor(mode, face.fit);
  return (
    <group>
      <mesh
        geometry={geometry}
        renderOrder={selected ? 6 : remainder ? 2 : 3}
        raycast={listen ? undefined : () => undefined}
        onPointerDown={listen ? (event) => {
          event.stopPropagation();
          onSelect(face.pocket.id);
        } : undefined}
      >
        <meshBasicMaterial ref={fill} color={faceColor(mode, face.fit)} transparent opacity={0} depthWrite={false} side={DoubleSide} />
      </mesh>
      <lineSegments ref={dashed} renderOrder={selected ? 7 : 4} raycast={() => undefined}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[line, 3]} />
        </bufferGeometry>
        {remainder ? (
          <lineDashedMaterial ref={dash} color={color} transparent opacity={0} dashSize={8} gapSize={5} />
        ) : (
          <lineBasicMaterial ref={edge} color={color} transparent opacity={0} />
        )}
      </lineSegments>
    </group>
  );
}

function reverseWinding(geometry: BufferGeometry) {
  const index = geometry.getIndex();
  if (!index) return;
  for (let cursor = 0; cursor < index.count; cursor += 3) {
    const first = index.getX(cursor);
    index.setX(cursor, index.getX(cursor + 2));
    index.setX(cursor + 2, first);
  }
  index.needsUpdate = true;
}

function flatGeometry(points: readonly ZonePoint[], y: number) {
  const shape = new Shape();
  shape.moveTo(points[0].x, points[0].z);
  for (let index = 1; index < points.length; index += 1) shape.lineTo(points[index].x, points[index].z);
  shape.closePath();
  const next = new ShapeGeometry(shape);
  next.rotateX(Math.PI / 2);
  next.translate(0, y, 0);
  return next;
}

function volumeGeometry(points: readonly ZonePoint[], baseFt: number, heightFt: number) {
  const shape = new Shape();
  shape.moveTo(points[0].x, points[0].z);
  for (let index = 1; index < points.length; index += 1) shape.lineTo(points[index].x, points[index].z);
  shape.closePath();
  const geometry = new ExtrudeGeometry(shape, { depth: Math.max(heightFt, 0.1), bevelEnabled: false });
  geometry.rotateX(Math.PI / 2);
  geometry.scale(1, -1, 1);
  reverseWinding(geometry);
  geometry.computeVertexNormals();
  geometry.translate(0, baseFt, 0);
  return geometry;
}

function PlacementMark({ placement, fadeOut }: { placement: ValidatedPlacement; fadeOut: boolean }) {
  const fill = useRef<MeshBasicMaterial>(null);
  const edge = useRef<LineBasicMaterial>(null);
  const fade = useRef(1);
  const geometry = useMemo(() => flatGeometry(placement.ring, 1.15), [placement.ring]);
  const line = useMemo(() => outlinePositions(placement.ring, 1.35), [placement.ring]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useFrame((_, delta) => {
    const target = fadeOut ? 0 : 1;
    fade.current += (target - fade.current) * (1 - Math.exp(-delta * 2.4));
    if (fill.current) fill.current.opacity = 0.2 * fade.current;
    if (edge.current) edge.current.opacity = fade.current;
  });
  return (
    <group>
      <mesh geometry={geometry} renderOrder={8} raycast={() => undefined}>
        <meshBasicMaterial ref={fill} color={WHITE} transparent opacity={0} depthWrite={false} side={DoubleSide} />
      </mesh>
      <lineSegments renderOrder={9} raycast={() => undefined}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[line, 3]} />
        </bufferGeometry>
        <lineBasicMaterial ref={edge} color={WHITE} transparent opacity={0} />
      </lineSegments>
    </group>
  );
}

function MeasureMarks({ points, fadeOut }: { points: readonly ZonePoint[]; fadeOut: boolean }) {
  const line = useMemo(() => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const point of points) {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    }
    const y = 1.6;
    const tick = 4;
    const positions = [
      minX, y, minZ, maxX, y, minZ,
      minX, y, minZ - tick, minX, y, minZ + tick,
      maxX, y, minZ - tick, maxX, y, minZ + tick,
      minX, y, minZ, minX, y, maxZ,
      minX - tick, y, minZ, minX + tick, y, minZ,
      minX - tick, y, maxZ, minX + tick, y, maxZ,
    ];
    return new Float32Array(positions);
  }, [points]);
  const edge = useRef<LineBasicMaterial>(null);
  const fade = useRef(1);
  useFrame((_, delta) => {
    const target = fadeOut ? 0 : 1;
    fade.current += (target - fade.current) * (1 - Math.exp(-delta * 2.4));
    if (edge.current) edge.current.opacity = 0.95 * fade.current;
  });
  return (
    <lineSegments renderOrder={9} raycast={() => undefined}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[line, 3]} />
      </bufferGeometry>
      <lineBasicMaterial ref={edge} color={WHITE} transparent opacity={0.95} />
    </lineSegments>
  );
}

function AssignedRegionBody({
  region,
  index,
  delay,
  shown,
  extruded,
  volumeRise,
}: {
  region: AssignedRegion;
  index: number;
  delay: number;
  shown: boolean;
  extruded: boolean;
  volumeRise: { current: number } | null;
}) {
  const fill = useRef<MeshBasicMaterial>(null);
  const edge = useRef<LineBasicMaterial>(null);
  const volume = useRef<MeshBasicMaterial>(null);
  const roof = useRef<LineBasicMaterial>(null);
  const body = useRef<Object3D>(null);
  const born = useRef<number | null>(null);
  const geometry = useMemo(() => flatGeometry(region.points, 0.5), [region.points]);
  const line = useMemo(() => outlinePositions(region.points, 1.05), [region.points]);
  const solid = useMemo(
    () => (extruded ? volumeGeometry(region.points, 0, region.heightFt) : null),
    [extruded, region.heightFt, region.points],
  );
  const crown = useMemo(() => (extruded ? outlinePositions(region.points, region.heightFt) : null), [extruded, region.heightFt, region.points]);
  useEffect(() => () => {
    geometry.dispose();
    solid?.dispose();
  }, [geometry, solid]);
  useFrame((state) => {
    if (born.current == null) born.current = state.clock.elapsedTime;
    const t = shown ? ease((state.clock.elapsedTime - born.current - delay) / 0.32) : 0;
    const rise = shown ? ease(Math.min(1, Math.max(0, ((volumeRise?.current ?? 0) - index * 0.011) / 0.64))) : 0;
    if (body.current) {
      body.current.position.y = region.baseFt;
      body.current.scale.y = Math.max(rise, 0.0001);
      body.current.visible = rise > 0.012;
    }
    if (fill.current) fill.current.opacity = (0.28 * (1 - rise) + 0.06 * rise) * t;
    if (edge.current) edge.current.opacity = (0.95 * (1 - rise * 0.72)) * t;
    if (volume.current) volume.current.opacity = 0.3 * t * rise;
    if (roof.current) roof.current.opacity = 0.9 * t * rise;
  });
  const color = KIND_COLOR[region.kind];
  return (
    <group>
      <mesh geometry={geometry} renderOrder={5} raycast={() => undefined}>
        <meshBasicMaterial ref={fill} color={color} transparent opacity={0} depthWrite={false} side={DoubleSide} />
      </mesh>
      {solid && crown ? (
        <group ref={body}>
          <mesh geometry={solid} renderOrder={8} raycast={() => undefined}>
            <meshBasicMaterial ref={volume} color={color} transparent opacity={0} depthWrite={false} side={DoubleSide} />
          </mesh>
          <lineSegments renderOrder={8} raycast={() => undefined}>
            <bufferGeometry>
              <bufferAttribute attach="attributes-position" args={[crown, 3]} />
            </bufferGeometry>
            <lineBasicMaterial ref={roof} color={color} transparent opacity={0} depthWrite={false} />
          </lineSegments>
        </group>
      ) : null}
      <lineSegments renderOrder={6} raycast={() => undefined}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[line, 3]} />
        </bufferGeometry>
        <lineBasicMaterial ref={edge} color={color} transparent opacity={0} depthWrite={false} />
      </lineSegments>
    </group>
  );
}

type Callout = { id: string; text: string; color: string; x: number; z: number; delay: number; active: boolean };

function boxesOverlap(ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number, gap: number) {
  return Math.abs(ax - bx) < (aw + bw) / 2 + gap && Math.abs(ay - by) < (ah + bh) / 2 + gap;
}

function seatCallout(px: number, py: number, w: number, h: number, placed: { x: number; y: number; w: number; h: number }[]) {
  const gap = Math.max(8, h * 0.22);
  const fits = (x: number, y: number) => !placed.some((box) => boxesOverlap(x, y, w, h, box.x, box.y, box.w, box.h, gap));
  if (fits(px, py)) return { x: px, y: py };
  for (let ring = 1; ring < 16; ring += 1) {
    const reach = h * 0.7 + ring * h * 0.55;
    for (let step = 0; step < 12; step += 1) {
      const turn = (step / 12) * Math.PI * 2 + ring;
      const x = px + Math.cos(turn) * reach;
      const y = py + Math.sin(turn) * reach;
      if (fits(x, y)) return { x, y };
    }
  }
  return { x: px, y: py - h * 2 };
}

function ZoningCallouts({
  items,
  root,
  volumeRise,
}: {
  items: readonly Callout[];
  root: RefObject<HTMLDivElement | null> | null;
  volumeRise: { current: number } | null;
}) {
  const { camera, gl } = useThree();
  const anchor = useRef<Object3D>(null);
  const nodes = useRef(new Map<string, HTMLSpanElement>());
  const fade = useRef(new Map<string, number>());
  const started = useRef(new Map<string, number>());
  const fitted = useRef<number | null>(null);
  const vector = useMemo(() => new Vector3(), []);
  useEffect(() => () => {
    root?.current?.replaceChildren();
    nodes.current.clear();
    fade.current.clear();
    started.current.clear();
  }, [root]);
  useFrame((state, delta) => {
    const host = root?.current;
    const pin = anchor.current;
    if (!host || !pin) return;
    const width = gl.domElement.clientWidth;
    const height = gl.domElement.clientHeight;
    let zoom = 1;
    if (camera instanceof OrthographicCamera) {
      const span = Math.abs(camera.right - camera.left) / Math.max(camera.zoom, 1e-4);
      if (fitted.current == null || span > fitted.current) fitted.current = span;
      zoom = fitted.current / Math.max(span, 1e-4);
    }
    const font = Math.min(48, Math.max(16, 20 * Math.min(zoom, 2.2)));
    const live = new Set(items.map((item) => item.id));
    for (const [id, el] of nodes.current) {
      if (live.has(id)) continue;
      el.remove();
      nodes.current.delete(id);
      fade.current.delete(id);
      started.current.delete(id);
    }
    const projected: { item: Callout; el: HTMLSpanElement; amount: number; x: number; y: number; w: number; h: number }[] = [];
    for (const item of items) {
      let el = nodes.current.get(item.id);
      if (!el) {
        el = document.createElement("span");
        el.className = "site-program-label";
        host.append(el);
        nodes.current.set(item.id, el);
      }
      if (el.textContent !== item.text) el.textContent = item.text;
      el.style.color = item.color;
      el.style.fontSize = `${font}px`;
      el.style.webkitTextStroke = `${Math.max(1, font * 0.045)}px rgba(0, 0, 0, 0.92)`;
      if (!started.current.has(item.id)) started.current.set(item.id, state.clock.elapsedTime);
      const ready = item.active && state.clock.elapsedTime - (started.current.get(item.id) ?? state.clock.elapsedTime) >= item.delay ? 1 : 0;
      const current = fade.current.get(item.id) ?? 0;
      const next = ready ? current + (1 - current) * (1 - Math.exp(-delta * 6)) : 0;
      fade.current.set(item.id, next);
      if (next < 0.02) {
        el.style.display = "none";
        continue;
      }
      pin.position.set(item.x, 6, item.z);
      pin.updateWorldMatrix(true, false);
      vector.setFromMatrixPosition(pin.matrixWorld);
      vector.project(camera);
      const x = (vector.x * 0.5 + 0.5) * width;
      const y = (-vector.y * 0.5 + 0.5) * height;
      if (vector.z > 1) {
        el.style.display = "none";
        continue;
      }
      el.style.display = "";
      projected.push({ item, el, amount: next, x, y, w: el.offsetWidth || font * item.text.length * 0.62, h: el.offsetHeight || font });
    }
    projected.sort((a, b) => a.item.id.localeCompare(b.item.id));
    const seated: { x: number; y: number; w: number; h: number }[] = [];
    for (const mark of projected) {
      const seat = seatCallout(mark.x, mark.y, mark.w, mark.h, seated);
      seated.push({ x: seat.x, y: seat.y, w: mark.w, h: mark.h });
      const lift = volumeRise?.current ?? 0;
      mark.el.style.opacity = (mark.amount * (1 - lift)).toFixed(3);
      mark.el.style.left = `${seat.x}px`;
      mark.el.style.top = `${seat.y}px`;
    }
  });
  return <object3D ref={anchor} />;
}

function boundsOf(points: readonly ZonePoint[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minZ = Math.min(minZ, point.z);
    maxZ = Math.max(maxZ, point.z);
  }
  return { minX, maxX, minZ, maxZ };
}

/** Draws detected faces, their assessment, and the saved designer regions. */
export function ZoningPocketReveal({
  reveal,
  labelRoot = null,
  volumeRise = null,
}: {
  reveal: ZoningReveal;
  labelRoot?: RefObject<HTMLDivElement | null> | null;
  volumeRise?: { current: number } | null;
}) {
  const rooms = reveal.faces.filter((face) => face.fit !== "remainder" && face.pocket.points.length >= 3);
  const remainder = reveal.faces.filter((face) => face.fit === "remainder" && face.pocket.points.length >= 3);
  const ordered = [...remainder, ...rooms];
  const selected = reveal.faces.find((face) => face.pocket.id === reveal.selectedId) ?? null;
  const callouts = useMemo(() => {
    const notes: Callout[] = [];
    if (reveal.mode === "assess" && selected && !reveal.fadeOut) {
      const box = boundsOf(selected.pocket.points);
      const center = polygonCentroid(selected.pocket.points);
      notes.push({
        id: `${selected.pocket.id}-area`,
        text: `${Math.round(polygonAreaSqFt(selected.pocket.points)).toLocaleString("en-US")} ft²`,
        color: WHITE,
        x: center.x,
        z: center.z,
        delay: 0,
        active: true,
      });
      notes.push({
        id: `${selected.pocket.id}-east`,
        text: `${Math.round(box.maxX - box.minX)} ft east`,
        color: WHITE,
        x: (box.minX + box.maxX) / 2,
        z: box.minZ,
        delay: 0,
        active: true,
      });
      notes.push({
        id: `${selected.pocket.id}-north`,
        text: `${Math.round(box.maxZ - box.minZ)} ft north`,
        color: WHITE,
        x: box.minX,
        z: (box.minZ + box.maxZ) / 2,
        delay: 0,
        active: true,
      });
    }
    if (reveal.assignment) {
      reveal.assignment.regions.forEach((region, index) => {
        const center = polygonCentroid(region.points);
        notes.push({
          id: region.id,
          text: region.name,
          color: KIND_COLOR[region.kind],
          x: center.x,
          z: center.z,
          delay: index * 0.08,
          active: reveal.assignment?.visible[region.kind] ?? false,
        });
      });
    }
    return notes;
  }, [reveal.assignment, reveal.fadeOut, reveal.mode, selected]);
  return (
    <group key={reveal.replay} name="zoning-pocket-reveal">
      {ordered.map((face, index) => (
        <RevealedFace
          key={face.pocket.id}
          face={face}
          mode={reveal.mode === "assign" ? reveal.paint : reveal.mode}
          delay={index * STEP}
          shown={reveal.mode === "detect" || reveal.visible[face.fit]}
          selected={reveal.mode === "assess" && reveal.selectedId === face.pocket.id}
          fadeOut={reveal.fadeOut}
          listen={reveal.mode === "assess"}
          onSelect={reveal.onSelect}
        />
      ))}
      {reveal.placements.map((placement) => (
        <PlacementMark key={placement.id} placement={placement} fadeOut={reveal.fadeOut} />
      ))}
      {(reveal.mode === "assess" || reveal.fadeOut) && selected ? <MeasureMarks points={selected.pocket.points} fadeOut={reveal.fadeOut} /> : null}
      {reveal.assignment ? reveal.assignment.regions.map((region, index) => (
        <AssignedRegionBody
          key={region.id}
          region={region}
          index={index}
          delay={index * 0.08}
          shown={reveal.assignment?.visible[region.kind] ?? false}
          extruded={reveal.assignment?.extruded ?? false}
          volumeRise={volumeRise}
        />
      )) : null}
      <ZoningCallouts items={callouts} root={labelRoot ?? null} volumeRise={reveal.mode === "assign" ? volumeRise : null} />
    </group>
  );
}
