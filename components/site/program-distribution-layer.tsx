"use client";

import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, LineBasicMaterial, OrthographicCamera, Vector3, type Object3D } from "three";
import type { ArchitecturalRole, NetworkNodeKind } from "./site-network";
import { GraphicPresence } from "./strategy-analysis-layer";

/** Orange, teal, and white only. The three lobbies share orange and differ by shade and strength. */
export const PROGRAM_GROUPS = [
  { id: "public", label: "Public Lobby", color: "#c77e5f", point: 0.96, halo: 0.34, radius: 5.2, roles: ["primary-lobby"] },
  { id: "private", label: "Private Lobby", color: "#8d5342", point: 0.92, halo: 0.22, radius: 4.2, roles: ["private-lobby"] },
  { id: "experimental", label: "Experimental Lobby", color: "#e4cfc6", point: 0.5, halo: 0.16, radius: 5.2, roles: ["north-lobby"] },
  { id: "gathering", label: "Gathering", color: "#7db8b8", point: 0.94, halo: 0.3, radius: 5.2, roles: ["central-gathering", "north-gathering", "private-gathering"] },
  { id: "workspace", label: "Workspace", color: "#f2f2ee", point: 0.94, halo: 0.26, radius: 5.2, roles: ["workspace"] },
] as const;

export type ProgramGroupId = (typeof PROGRAM_GROUPS)[number]["id"];

export type ProgramVisibility = Record<ProgramGroupId, boolean>;

export const PROGRAM_VISIBLE: ProgramVisibility = {
  public: true,
  private: true,
  experimental: true,
  gathering: true,
  workspace: true,
};

export type ProgramDistributionPoint = {
  id: string;
  x: number;
  z: number;
  kind: NetworkNodeKind;
  role: ArchitecturalRole | null;
};

const PAPER = "#f2f2ee";

export function programGroup(role: ArchitecturalRole | null) {
  if (!role) return null;
  return PROGRAM_GROUPS.find((group) => (group.roles as readonly string[]).includes(role)) ?? null;
}

function ring(x: number, z: number, radius: number, y: number, into: number[]) {
  const steps = 20;
  for (let index = 0; index < steps; index += 1) {
    const a = (index / steps) * Math.PI * 2;
    const b = ((index + 1) / steps) * Math.PI * 2;
    into.push(x + Math.cos(a) * radius, y, z + Math.sin(a) * radius, x + Math.cos(b) * radius, y, z + Math.sin(b) * radius);
  }
}

function Lines({ positions, color, opacity }: { positions: Float32Array; color: string; opacity: number }) {
  const geometry = useMemo(() => {
    const next = new BufferGeometry();
    next.setAttribute("position", new BufferAttribute(positions, 3));
    return next;
  }, [positions]);
  const material = useMemo(() => new LineBasicMaterial({ color, transparent: true, opacity, depthTest: false }), [color, opacity]);
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);
  if (positions.length < 6) return null;
  return <lineSegments geometry={geometry} material={material} raycast={() => undefined} />;
}

type PlacedLabel = { id: string; text: string; color: string; at: [number, number]; active: boolean };

/** Nearby Workspace or Gathering points share one annotation. This distance is visual only. */
const GROUP_FEET = 150;
const GROUPED_LABELS = new Set<ProgramGroupId>(["workspace", "gathering"]);

function clusterPoints(points: { id: string; x: number; z: number }[]) {
  const parent = points.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  const join = (a: number, b: number) => {
    parent[find(a)] = find(b);
  };
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const dx = points[i].x - points[j].x;
      const dz = points[i].z - points[j].z;
      if (dx * dx + dz * dz <= GROUP_FEET * GROUP_FEET) join(i, j);
    }
  }
  const groups = new Map<number, { id: string; x: number; z: number }[]>();
  points.forEach((point, index) => {
    const key = find(index);
    const list = groups.get(key) ?? [];
    list.push(point);
    groups.set(key, list);
  });
  return [...groups.values()];
}

function labelAngle(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 33 + char.charCodeAt(0)) % 997;
  return (hash / 997) * Math.PI * 2;
}

function boxesOverlap(ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number, gap: number) {
  return Math.abs(ax - bx) < (aw + bw) / 2 + gap && Math.abs(ay - by) < (ah + bh) / 2 + gap;
}

/** Closest free spot around the point. Labels stay off the marker and off each other. */
function seatLabel(
  px: number,
  py: number,
  w: number,
  h: number,
  angle: number,
  placed: { x: number; y: number; w: number; h: number }[],
  markers: { x: number; y: number }[],
) {
  const gap = Math.max(10, h * 0.28);
  const fits = (x: number, y: number) => {
    if (boxesOverlap(x, y, w, h, px, py, 0, 0, 16)) return false;
    for (const marker of markers) {
      if (marker.x === px && marker.y === py) continue;
      if (boxesOverlap(x, y, w, h, marker.x, marker.y, 0, 0, 12)) return false;
    }
    return !placed.some((box) => boxesOverlap(x, y, w, h, box.x, box.y, box.w, box.h, gap));
  };
  for (let ring = 0; ring < 20; ring += 1) {
    const steps = ring === 0 ? 1 : 16;
    const reach = h * 0.65 + 8 + ring * (h * 0.42);
    for (let step = 0; step < steps; step += 1) {
      const turn = angle + (step / steps) * Math.PI * 2;
      const x = px + Math.cos(turn) * (reach + w * 0.02);
      const y = py + Math.sin(turn) * reach;
      if (fits(x, y)) return { x, y };
    }
  }
  return { x: px + Math.cos(angle) * (w + h), y: py + Math.sin(angle) * (w + h) };
}

function ProgramLabels({ labels, markers, root, strength = 1 }: { labels: readonly PlacedLabel[]; markers: readonly [number, number][]; root: RefObject<HTMLDivElement | null>; strength?: number }) {
  const { camera, gl } = useThree();
  const anchor = useRef<Object3D>(null);
  const nodes = useRef(new Map<string, HTMLSpanElement>());
  const fade = useRef(new Map<string, number>());
  const fitted = useRef<number | null>(null);
  const vector = useMemo(() => new Vector3(), []);
  useEffect(() => () => {
    const host = root.current;
    if (host) host.replaceChildren();
    nodes.current.clear();
    fade.current.clear();
  }, [root]);
  useFrame((_, delta) => {
    const host = root.current;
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
    // Sheet pixels, redrawn at each zoom so the glyphs stay crisp instead of scaling a picture.
    const font = Math.min(96, Math.max(28, 44 * zoom));
    const stroke = Math.max(1, font * 0.035);
    const live = new Set(labels.map((label) => label.id));
    for (const [id, el] of nodes.current) {
      if (live.has(id)) continue;
      el.remove();
      nodes.current.delete(id);
      fade.current.delete(id);
    }
    const projected: { label: PlacedLabel; el: HTMLSpanElement; amount: number; x: number; y: number; w: number; h: number }[] = [];
    for (const label of labels) {
      let el = nodes.current.get(label.id);
      if (!el) {
        el = document.createElement("span");
        el.className = "site-program-label";
        el.dataset.text = label.text;
        el.textContent = label.text.toUpperCase();
        host.append(el);
        nodes.current.set(label.id, el);
      } else if (el.dataset.text !== label.text) {
        el.dataset.text = label.text;
        el.textContent = label.text.toUpperCase();
      }
      el.style.color = label.color;
      el.style.fontSize = `${font}px`;
      el.style.webkitTextStroke = `${stroke}px rgba(0, 0, 0, 0.9)`;
      const current = fade.current.get(label.id) ?? (label.active ? 1 : 0);
      const target = label.active ? 1 : 0;
      const next = current + (target - current) * (1 - Math.exp(-delta * 7));
      const amount = Math.abs(next - target) < 0.012 ? target : next;
      fade.current.set(label.id, amount);
      if (amount < 0.01) {
        el.style.display = "none";
        continue;
      }
      pin.position.set(label.at[0], 8, label.at[1]);
      pin.updateWorldMatrix(true, false);
      vector.setFromMatrixPosition(pin.matrixWorld);
      vector.project(camera);
      const x = (vector.x * 0.5 + 0.5) * width;
      const y = (-vector.y * 0.5 + 0.5) * height;
      const onSheet = vector.z < 1 && x > -width && y > -height && x < width * 2 && y < height * 2;
      if (!onSheet) {
        el.style.display = "none";
        continue;
      }
      el.style.display = "";
      const boxW = el.offsetWidth || font * label.text.length * 0.7;
      const boxH = el.offsetHeight || font;
      projected.push({ label, el, amount, x, y, w: boxW, h: boxH });
    }
    const markerPixels = markers.flatMap(([mx, mz]) => {
      pin.position.set(mx, 8, mz);
      pin.updateWorldMatrix(true, false);
      vector.setFromMatrixPosition(pin.matrixWorld);
      vector.project(camera);
      const x = (vector.x * 0.5 + 0.5) * width;
      const y = (-vector.y * 0.5 + 0.5) * height;
      if (vector.z > 1) return [];
      return [{ x, y }];
    });
    const room = projected.map((item) => {
      let nearest = Infinity;
      for (const other of projected) {
        if (other === item) continue;
        nearest = Math.min(nearest, Math.hypot(item.x - other.x, item.y - other.y));
      }
      return { item, nearest };
    });
    room.sort((a, b) => b.nearest - a.nearest || a.item.label.id.localeCompare(b.item.label.id));
    const seated: { x: number; y: number; w: number; h: number }[] = [];
    for (const { item } of room) {
      if (item.amount < 0.35) {
        item.el.style.opacity = (item.amount * strength).toFixed(3);
        item.el.style.left = `${item.x}px`;
        item.el.style.top = `${item.y}px`;
        continue;
      }
      const seat = seatLabel(item.x, item.y, item.w, item.h, labelAngle(item.label.id), seated, markerPixels);
      seated.push({ x: seat.x, y: seat.y, w: item.w, h: item.h });
      item.el.style.opacity = (item.amount * strength).toFixed(3);
      item.el.style.left = `${seat.x}px`;
      item.el.style.top = `${seat.y}px`;
    }
  });
  return <object3D ref={anchor} />;
}

/** Role halos mark the stored assignment. They are not a growth or influence field. */
export function ProgramDistributionLayer({
  points,
  shown,
  visible,
  labelRoot,
  labelStrength = 1,
}: {
  points: readonly ProgramDistributionPoint[];
  shown: boolean;
  visible: ProgramVisibility;
  labelRoot?: RefObject<HTMLDivElement | null> | null;
  labelStrength?: number;
}) {
  const marks = useMemo(() => {
    const byRole = new Map<ProgramGroupId, { color: string; point: number; haloOpacity: number; core: number[]; halo: number[]; labels: { id: string; text: string; color: string; at: [number, number] }[] }>();
    const open: number[] = [];
    for (const point of points) {
      const group = programGroup(point.role);
      if (!group) {
        ring(point.x, point.z, 4, 3.6, open);
        continue;
      }
      const entry = byRole.get(group.id) ?? { color: group.color, point: group.point, haloOpacity: group.halo, core: [], halo: [], labels: [] as { id: string; text: string; color: string; at: [number, number] }[] };
      ring(point.x, point.z, group.radius, 3.55, entry.core);
      ring(point.x, point.z, 15, 3.3, entry.halo);
      if (!GROUPED_LABELS.has(group.id)) {
        entry.labels.push({
          id: point.id,
          text: group.label,
          color: group.color,
          at: [point.x, point.z],
        });
      }
      byRole.set(group.id, entry);
    }
    return {
      roles: [...byRole.entries()].map(([id, entry]) => {
        const labels = GROUPED_LABELS.has(id)
          ? clusterPoints(points.filter((point) => programGroup(point.role)?.id === id).map((point) => ({ id: point.id, x: point.x, z: point.z }))).map((group) => {
            const x = group.reduce((sum, point) => sum + point.x, 0) / group.length;
            const z = group.reduce((sum, point) => sum + point.z, 0) / group.length;
            return {
              id: `${id}:${group.map((point) => point.id).sort().join("+")}`,
              text: PROGRAM_GROUPS.find((item) => item.id === id)?.label ?? id,
              color: entry.color,
              at: [x, z] as [number, number],
            };
          })
          : entry.labels;
        return {
          id,
          color: entry.color,
          point: entry.point,
          haloOpacity: entry.haloOpacity,
          core: new Float32Array(entry.core),
          halo: new Float32Array(entry.halo),
          labels,
        };
      }),
      markers: points.map((point) => [point.x, point.z] as [number, number]),
      open: new Float32Array(open),
    };
  }, [points]);
  return (
    <group name="program-distribution">
      <GraphicPresence shown={shown}>
        <Lines positions={marks.open} color={PAPER} opacity={0.45} />
      </GraphicPresence>
      {marks.roles.map((role) => (
        <GraphicPresence key={role.id} shown={shown && visible[role.id]}>
          <Lines positions={role.halo} color={role.color} opacity={role.haloOpacity} />
          <Lines positions={role.core} color={role.color} opacity={role.point} />
        </GraphicPresence>
      ))}
      {labelRoot ? (
        <ProgramLabels
          root={labelRoot}
          markers={marks.markers}
          strength={labelStrength}
          labels={marks.roles.flatMap((role) => role.labels.map((label) => ({ ...label, active: shown && visible[role.id] })))}
        />
      ) : null}
    </group>
  );
}
