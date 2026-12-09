"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { drawPlacedMeshes } from "@/lib/skill4/draw-placed";
import { mat3Of } from "@/lib/skill6/contract";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { loadSkill4Handoff } from "@/lib/skill4/handoff-client";
import type { FinalClusterStats } from "@/lib/skill4/final-cluster-stats";
import {
  FINAL_CLUSTER_GENERATOR,
  type FinalClusterSummary,
  type FinalClusterTilePose,
  type FinalClustersCatalogDocument,
} from "@/lib/skill4/final-cluster-pairs";
import { tileBasis } from "@/lib/skill4/tile-basis";
import { loadModuleMap, resolveTileModule, type TileInstance } from "@/lib/skill4/tiles";
import { CANDIDATE_FIELD_SETTINGS } from "@/lib/skill4/candidate-field";
import { SITE_ARCHETYPES } from "@/lib/skill5/catalog";
import { CatalogueField, type CatalogueModule } from "@/components/vertical-catalogue-scene";
import { useHybrid, useHybridOptional } from "./hybrid-state";
import styles from "./final-cluster-method.module.css";

/** Workspace white, lobby orange, gathering teal. The Skill 4 typology tokens. */
const PROGRAM_COLOR = {
  workspace: "#f2f2ee",
  lobby: "#c77e5f",
  gathering: "#7db8b8",
} as const;

const PRODUCTION = ["H08", "H13", "H18"] as const;
const GROWTH = ["linear", "angular", "branching", "vertical"] as const;
const BIASES = ["linear", "angular", "branching", "vertical", "compact"] as const;
const FIELD = Array.from({ length: 25 }, (_, index) => `H${String(index + 1).padStart(2, "0")}`);

/**
 * Catalog ids whose realized primary was read with readGrowth from the stored
 * pair record. The stored character field is the growth intent, not this class.
 */
const GROWTH_REPS = {
  linear: "lobby-lobby:0",
  angular: "workspace-workspace:4",
  branching: "mixed:10",
  vertical: "workspace-lobby:1",
} as const;

const SIZE_REPS = [
  { size: 2, id: "workspace-workspace:0" },
  { size: 3, id: "lobby-lobby:3" },
  { size: 4, id: "workspace-gathering:6" },
  { size: 5, id: "lobby-lobby:9" },
  { size: 6, id: "lobby-gathering:12" },
  { size: 7, id: "gathering-gathering:15" },
  { size: 8, id: "mixed:17" },
] as const;

/** Clusters whose stored connections are only this production connector. */
const CONNECTOR_REPS = {
  H08: "lobby-gathering:0",
  H13: "workspace-lobby:3",
  H18: "gathering-gathering:0",
} as const;

type Stats = FinalClusterStats;
type ProgramName = keyof typeof PROGRAM_COLOR;
type Pose = FinalClusterTilePose;
type PackedHybrid = { id: string; triangles: number; positions: string; normals: string; indices: string };
type ViewName = "methodology" | "analysis";

type MethodPaintStatus = "ok" | "retry" | "waiting";

/** Compare backing-store size to capped layout pixels (matches drawPlacedMeshes). */
function methodCanvasFitted(canvas: HTMLCanvasElement, parent: HTMLElement, ratio: number): boolean {
  if (canvas.width < 2 || canvas.height < 2) return false;
  const dpr = window.devicePixelRatio || 1;
  const rawW = Math.max(1, Math.floor(parent.clientWidth * dpr));
  const rawH = Math.max(1, Math.floor(parent.clientHeight * dpr));
  const cap = Math.min(1, 2048 / Math.max(rawW, rawH, 1));
  const wantW = Math.max(2, Math.floor(rawW * cap * ratio));
  const wantH = Math.max(2, Math.floor(rawH * cap * ratio));
  return canvas.width >= wantW && canvas.height >= wantH;
}

function isProgram(value: string | null | undefined): value is ProgramName {
  return value === "lobby" || value === "workspace" || value === "gathering";
}

function asTile(tile: Pose): TileInstance {
  return {
    instanceId: tile.instanceId,
    archetypeId: tile.archetypeId,
    moduleId: "",
    transform: { ...tile.transform },
    rotationQuarter: tile.rotationQuarter as TileInstance["rotationQuarter"],
    mirror: tile.mirror,
    rotation: tile.rotation && tile.rotation.length === 9 ? mat3Of(tile.rotation) : undefined,
  };
}

function unpack(packed: PackedHybrid) {
  if (packed.triangles < 1) return null;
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

function isPacked(value: unknown): value is Omit<PackedHybrid, "id"> {
  if (!value || typeof value !== "object") return false;
  const record = value as Omit<PackedHybrid, "id">;
  return typeof record.triangles === "number"
    && typeof record.positions === "string"
    && typeof record.normals === "string"
    && typeof record.indices === "string";
}

function findCluster(catalog: FinalClustersCatalogDocument | null, id: string) {
  return catalog?.clusters.find((cluster) => cluster.id === id) ?? null;
}

function sizeRepresentatives(catalog: FinalClustersCatalogDocument | null) {
  if (!catalog) return [];
  return SIZE_REPS.flatMap((spec) => {
    const chosen = catalog.clusters.find((cluster) => cluster.id === spec.id && cluster.tileCount === spec.size);
    const fallback = catalog.clusters.find((cluster) => cluster.tileCount === spec.size);
    const cluster = chosen ?? fallback;
    return cluster ? [cluster] : [];
  });
}

function collectMethodArchetypeIds(stats: Stats, catalog: FinalClustersCatalogDocument | null): string[] {
  const ids = new Set<string>();
  for (const item of stats.morphologies) ids.add(item.id);
  ids.add(COMPAT_PAIR.host.id);
  ids.add(COMPAT_PAIR.guest.id);
  stats.example?.tiles.forEach((tile) => ids.add(tile.archetypeId));
  for (const spec of SIZE_REPS) {
    findCluster(catalog, spec.id)?.tiles.forEach((tile) => ids.add(tile.archetypeId));
  }
  for (const clusterId of Object.values(GROWTH_REPS)) {
    findCluster(catalog, clusterId)?.tiles.forEach((tile) => ids.add(tile.archetypeId));
  }
  for (const clusterId of Object.values(CONNECTOR_REPS)) {
    findCluster(catalog, clusterId)?.tiles.forEach((tile) => ids.add(tile.archetypeId));
  }
  for (const nearId of stats.nearMatches[0]?.ids ?? []) {
    findCluster(catalog, nearId)?.tiles.forEach((tile) => ids.add(tile.archetypeId));
  }
  return [...ids];
}

function useLinks(pairId: string, id: string, enabled: boolean) {
  const pack = useConnectorPack(pairId, id, enabled);
  return pack.links;
}

const connectorPackCache = new Map<string, { links: PackedHybrid[]; cells: string[] }>();

function useConnectorPack(pairId: string, id: string, enabled: boolean) {
  const key = `${pairId}:${id}`;
  const [pack, setPack] = useState<{ links: PackedHybrid[]; cells: string[] }>(
    () => connectorPackCache.get(key) ?? { links: [], cells: [] },
  );
  useEffect(() => {
    if (!enabled || !pairId || !id) return;
    const cached = connectorPackCache.get(key);
    if (cached) {
      setPack(cached);
      return;
    }
    let alive = true;
    void fetch(`/api/skill4/final-clusters?pair=${encodeURIComponent(pairId)}&id=${encodeURIComponent(id)}&connectors=1`)
      .then((response) => response.json() as Promise<{ connections?: { id: string; selectedMockId?: string; validatedHybrid: unknown }[] }>)
      .then((body) => {
        const connections = body.connections ?? [];
        const next = {
          links: connections.flatMap((connection) => (
            isPacked(connection.validatedHybrid) ? [{ id: connection.id, ...connection.validatedHybrid }] : []
          )),
          cells: connections.map((connection) => connection.selectedMockId || "").filter((cell) => cell.startsWith("H")),
        };
        connectorPackCache.set(key, next);
        if (alive) setPack(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [enabled, id, key, pairId]);
  return pack;
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.style.width = "100%";
  canvas.style.height = "100%";
}

/**
 * The presentation iframe scales the sheet. Chrome composites that WebGL canvas
 * as black. drawPlacedMeshes only copies oversized frames, so every method
 * preview keeps its own 2D copy on top of the WebGL canvas.
 */
let presentFrame = 0;

function presentMesh(canvas: HTMLCanvasElement) {
  const parent = canvas.parentElement;
  if (!parent || canvas.width < 2 || canvas.height < 2) return;
  let presenter: HTMLCanvasElement | null = canvas.nextElementSibling instanceof HTMLCanvasElement ? canvas.nextElementSibling : null;
  if (!presenter || presenter.dataset.methodPresent !== "1") {
    presenter = document.createElement("canvas");
    presenter.dataset.methodPresent = "1";
    canvas.insertAdjacentElement("afterend", presenter);
  }
  presenter.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:4;pointer-events:none;";
  if (presenter.width !== canvas.width || presenter.height !== canvas.height) {
    presenter.width = canvas.width;
    presenter.height = canvas.height;
  }
  const context = presenter.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, presenter.width, presenter.height);
  context.drawImage(canvas, 0, 0);
  presentFrame += 1;
  const tick = presentFrame;
  // The scaled classroom sheet keeps a stale canvas layer unless the 2D copy
  // moves. The WebGL canvas is parked off the cell so its black composite
  // cannot cover the picture.
  presenter.style.cssText = `position:absolute;inset:0;width:100%;height:100%;z-index:4;pointer-events:none;transform:translate3d(0,0,${tick % 2});`;
  canvas.style.position = "absolute";
  canvas.style.left = "-16000px";
  canvas.style.top = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.opacity = "0";
  canvas.style.pointerEvents = "none";
}

function usePaint(
  canvasRef: { current: HTMLCanvasElement | null },
  paintRef: { current: () => MethodPaintStatus },
  signature: string,
) {
  useEffect(() => {
    const canvas = canvasRef.current;
    const parent = canvas?.parentElement;
    if (!canvas || !parent) return;
    let alive = true;
    let timer = 0;
    let resizeTimer = 0;
    let tries = 0;
    let settled = false;
    let lastParentW = 0;
    let lastParentH = 0;
    const attempt = (fromResize = false) => {
      if (!alive) return;
      if (
        fromResize
        && settled
        && parent.clientWidth === lastParentW
        && parent.clientHeight === lastParentH
      ) {
        return;
      }
      const status = paintRef.current();
      if (status === "ok") {
        settled = true;
        lastParentW = parent.clientWidth;
        lastParentH = parent.clientHeight;
        return;
      }
      if (status === "waiting") return;
      settled = false;
      if (!fromResize) tries += 1;
      if (tries < 12) timer = window.setTimeout(() => attempt(false), 200);
    };
    attempt(false);
    const observer = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => attempt(true), 48);
    });
    observer.observe(parent);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.clearTimeout(resizeTimer);
      observer.disconnect();
    };
  }, [canvasRef, paintRef, signature]);
}

const MORPHOLOGY_ORDER = ["lobby", "workspace", "gathering"] as const;

/** The fifteen modules on one ground plane, in the iteration-catalogue camera. */
function MorphologyField({ items }: { items: Stats["morphologies"] }) {
  const { skillModules } = useHybrid();
  const modules = useMemo(() => {
    const ordered = MORPHOLOGY_ORDER.flatMap((program) => items.filter((item) => item.program === program));
    return ordered.map((item): CatalogueModule => {
      const handoff = resolveTileModule(item.id, skillModules);
      const mesh = handoff.status === "ready" ? handoff.geometry : undefined;
      const tone = isProgram(item.program) ? PROGRAM_COLOR[item.program] : "#f2f2ee";
      return {
        id: item.id,
        label: item.name,
        cacheIdentity: handoff.status === "ready" ? `${handoff.moduleId}:${handoff.revision}` : item.id,
        mesh,
        placeholder: !mesh,
        tone,
      };
    });
  }, [items, skillModules]);
  return (
    <div className={styles.morphField}>
      <CatalogueField
        modules={modules}
        origin="method-morphologies"
        columns={5}
        selectedId={null}
        onSelect={() => undefined}
        resetToken={0}
      />
    </div>
  );
}

function MeshCanvas({
  tiles,
  morphologies,
  links,
  label,
  captionId,
}: {
  tiles: readonly Pose[];
  morphologies: Stats["morphologies"];
  links?: readonly PackedHybrid[];
  label: string;
  captionId?: string;
}) {
  const { loaded } = useHybrid();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loadedRef = useRef(loaded);
  const linksRef = useRef(links);
  loadedRef.current = loaded;
  linksRef.current = links;
  const linkKey = (links ?? []).map((link) => link.id).join("|");
  const readyCount = tiles.reduce((count, tile) => {
    const handoff = resolveTileModule(tile.archetypeId, loaded);
    return count + (handoff.status === "ready" && handoff.geometry ? 1 : 0);
  }, 0);
  const linksReady = !links?.length || links.every((link) => unpack(link));
  const paintSignature = `${readyCount}/${tiles.length}:${linkKey}:${linksReady ? 1 : 0}`;
  const paintRef = useRef<() => MethodPaintStatus>(() => "waiting");

  paintRef.current = () => {
    const canvas = canvasRef.current;
    const parent = canvas?.parentElement;
    const liveLinks = linksRef.current;
    const liveLoaded = loadedRef.current;
    if (!canvas || !parent || parent.clientWidth < 2 || parent.clientHeight < 2) return "retry";
    releaseCanvas(canvas);
    const drawnTiles = tiles.flatMap((tile) => {
      const handoff = resolveTileModule(tile.archetypeId, liveLoaded);
      if (handoff.status !== "ready" || !handoff.geometry) return [];
      return [{
        id: tile.instanceId,
        mesh: handoff.geometry,
        translate: tile.transform,
        selected: false,
        basis: tileBasis(asTile(tile)),
        color: [1, 1, 1] as [number, number, number],
        opacity: 0.72,
      }];
    });
    if (drawnTiles.length < 1) return "waiting";
    const drawnLinks = (liveLinks ?? []).flatMap((hybrid) => {
      const mesh = unpack(hybrid);
      if (!mesh) return [];
      return [{
        id: hybrid.id,
        mesh,
        translate: { x: 0, y: 0, z: 0 },
        selected: false,
        color: [0.78, 0.49, 0.37] as [number, number, number],
        plain: true,
      }];
    });
    if (liveLinks && drawnLinks.length < liveLinks.length) return "waiting";
    drawPlacedMeshes(canvas, [...drawnTiles, ...drawnLinks], 0.85, -0.95, 80, false, 4.4, false, 0.8, undefined, true, true);
    releaseCanvas(canvas);
    presentMesh(canvas);
    return methodCanvasFitted(canvas, parent, 0.85) ? "ok" : "retry";
  };

  usePaint(canvasRef, paintRef, paintSignature);

  return (
    <figure className={styles.cell} data-cluster={captionId}>
      <div className={styles.stage}><canvas ref={canvasRef} /></div>
      <figcaption className={styles.caption}>{label}</figcaption>
    </figure>
  );
}

function StillCell({ pairId, id, label }: { pairId: string; id: string; label: string }) {
  return (
    <figure className={styles.cell} data-cluster={id}>
      <div className={styles.stage}>
        <img alt="" src={`/api/skill4/display-still?kind=cluster&frame=plate&pair=${encodeURIComponent(pairId)}&id=${encodeURIComponent(id)}`} />
      </div>
      <figcaption className={styles.caption}>{label}</figcaption>
    </figure>
  );
}

function ConnectorPreview({
  connectorId,
  cluster,
}: {
  connectorId: string;
  cluster: FinalClusterSummary;
}) {
  return (
    <StillCell pairId={cluster.pairId} id={cluster.id} label={`${connectorId} · ${cluster.id}`} />
  );
}

function AssemblyPreview({
  example,
  morphologies,
  connectors,
  label,
}: {
  example: NonNullable<Stats["example"]>;
  morphologies: Stats["morphologies"];
  connectors: boolean;
  label: string;
}) {
  const links = useLinks(example.pairId, example.id, connectors);
  return (
    <MeshCanvas
      tiles={example.tiles}
      morphologies={morphologies}
      links={connectors ? links : undefined}
      captionId={example.id}
      label={label}
    />
  );
}

function Track({
  rows,
  max,
}: {
  rows: { id: string; label: string; value: number; color: string }[];
  max: number;
}) {
  return (
    <div className={styles.track}>
      {rows.map((row) => (
        <div key={row.id} className={styles.trackRow} data-class={row.id}>
          <span>{row.label}</span>
          <i><b style={{ width: `${(row.value / Math.max(1, max)) * 100}%`, background: row.color }} /></i>
          <em>{row.value}</em>
        </div>
      ))}
    </div>
  );
}

const PAIR_CHIPS: { id: string; label: string; rule: string; colors: (keyof typeof PROGRAM_COLOR)[] }[] = [
  { id: "lobby-lobby", label: "Lobby", rule: "One family", colors: ["lobby", "lobby"] },
  { id: "workspace-workspace", label: "Workspace", rule: "One family", colors: ["workspace", "workspace"] },
  { id: "gathering-gathering", label: "Gathering", rule: "One family", colors: ["gathering", "gathering"] },
  { id: "workspace-lobby", label: "Lobby + Workspace", rule: "Both required", colors: ["lobby", "workspace"] },
  { id: "workspace-gathering", label: "Workspace + Gathering", rule: "Both required", colors: ["workspace", "gathering"] },
  { id: "lobby-gathering", label: "Lobby + Gathering", rule: "Both required", colors: ["lobby", "gathering"] },
  { id: "mixed", label: "Mixed", rule: "All three · min 3", colors: ["workspace", "lobby", "gathering"] },
];

const GROWTH_CUBES: Record<(typeof BIASES)[number], Array<[number, number, number]>> = {
  linear: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]],
  angular: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 0, 1]],
  branching: [[1, 0, 1], [0, 0, 1], [2, 0, 1], [1, 0, 0], [1, 0, 2]],
  vertical: [[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0]],
  compact: [[0, 0, 0], [1, 0, 0], [0, 0, 1], [1, 0, 1], [0, 1, 0], [1, 1, 0], [0, 1, 1], [1, 1, 1]],
};

function PairingSquares({ counts }: { counts: Map<string, number> }) {
  return (
    <div className={styles.pairBoard}>
      {PAIR_CHIPS.map((chip) => (
        <div key={chip.id} className={styles.pairChip} data-pair={chip.id}>
          <span className={styles.squares}>
            {chip.colors.map((color, index) => (
              <i key={`${chip.id}:${index}`} data-tone={color} />
            ))}
          </span>
          <span>{chip.label}</span>
          <span className={styles.pairRule}>{chip.rule}</span>
          <em>{counts.get(chip.id) ?? ""}</em>
        </div>
      ))}
    </div>
  );
}

const CUBE_LIFT = 1.7;

function cubeMark(cells: Array<[number, number, number]>) {
  const occupied = new Set(cells.map(([x, y, z]) => `${x}:${y}:${z}`));
  const faces: { key: string; points: string; tone: ProgramName; order: number }[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const touch = (px: number, py: number) => {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  };
  const w = 16;
  const h = 8 * CUBE_LIFT;
  const d = 18 * CUBE_LIFT;
  for (const [x, y, z] of cells) {
    const sx = (x - z) * w;
    const sy = (x + z) * h - y * d;
    const top = [[sx, sy], [sx + w, sy + h], [sx, sy + 2 * h], [sx - w, sy + h]];
    const left = [[sx - w, sy + h], [sx, sy + 2 * h], [sx, sy + 2 * h + d], [sx - w, sy + h + d]];
    const right = [[sx + w, sy + h], [sx, sy + 2 * h], [sx, sy + 2 * h + d], [sx + w, sy + h + d]];
    const order = x + y + z;
    const add = (side: string, poly: number[][], tone: ProgramName, bias: number, hidden: boolean) => {
      if (hidden) return;
      for (const [px, py] of poly) touch(px, py);
      faces.push({
        key: `${x}:${y}:${z}:${side}`,
        points: poly.map(([px, py]) => `${px},${py}`).join(" "),
        tone,
        order: order + bias,
      });
    };
    add("t", top, "workspace", 0, occupied.has(`${x}:${y + 1}:${z}`));
    add("l", left, "gathering", 0.15, occupied.has(`${x}:${y}:${z + 1}`));
    add("r", right, "lobby", 0.3, occupied.has(`${x + 1}:${y}:${z}`));
  }
  faces.sort((a, b) => a.order - b.order);
  return { faces, minX, maxX, minY, maxY };
}

const CUBE_MARKS = Object.fromEntries(BIASES.map((key) => [key, cubeMark(GROWTH_CUBES[key])])) as Record<(typeof BIASES)[number], ReturnType<typeof cubeMark>>;
const CUBE_SPAN_W = Math.max(...BIASES.map((key) => CUBE_MARKS[key].maxX - CUBE_MARKS[key].minX));
const CUBE_SPAN_H = Math.max(...BIASES.map((key) => CUBE_MARKS[key].maxY - CUBE_MARKS[key].minY));
const CUBE_PAD = 4;

function CubeMark({ bias }: { bias: (typeof BIASES)[number] }) {
  const mark = CUBE_MARKS[bias];
  const ox = CUBE_PAD + CUBE_SPAN_W / 2 - (mark.minX + mark.maxX) / 2;
  const oy = CUBE_PAD + CUBE_SPAN_H / 2 - (mark.minY + mark.maxY) / 2;
  return (
    <svg viewBox={`0 0 ${CUBE_SPAN_W + CUBE_PAD * 2} ${CUBE_SPAN_H + CUBE_PAD * 2}`} aria-hidden="true">
      <g transform={`translate(${ox} ${oy})`}>
        {mark.faces.map((face) => (
          <polygon key={face.key} points={face.points} data-tone={face.tone} />
        ))}
      </g>
    </svg>
  );
}

/** Surface gap in feet. Low compatibility is 17, high compatibility is 4.4. */
const COMPAT_GAP_FAR = 17;
const COMPAT_GAP_NEAR = 4.4;

function compatGap(strength: number) {
  return COMPAT_GAP_NEAR + (1 - strength) * (COMPAT_GAP_FAR - COMPAT_GAP_NEAR);
}

const COMPAT_YAW = 0.12;
const COMPAT_PITCH = -0.28;
const COMPAT_EYE = 4.6;

/**
 * Real 2-tile catalog cluster: Terraced + Continuous Hall and their stored hybrid.
 * Transforms match workspace-lobby:0 so the bridge is the authored connection.
 */
const COMPAT_PAIR = {
  pairId: "workspace-lobby",
  id: "workspace-lobby:0",
  /** Catalog face spacing along X (tile B at x = -COMPAT_BASE_GAP). */
  baseGap: 29,
  /** Extra world units opened at low compatibility. */
  openExtra: 26,
  host: {
    id: "terraced",
    name: "Terraced",
    instanceId: "A",
    transform: { x: 0, y: 0, z: 0 },
    rotationQuarter: 3 as const,
    mirror: null,
    rotation: [
      -1.8369701987210297e-16, 0, 1,
      0, 1, 0,
      -1, 0, -1.8369701987210297e-16,
    ] as const,
  },
  guest: {
    id: "continuous-hall",
    name: "Continuous Hall",
    instanceId: "B",
    transform: { x: -29, y: 0, z: 0 },
    rotationQuarter: 3 as const,
    mirror: null,
    rotation: [
      -1.8369701987210297e-16, 0, 1,
      0, 1, 0,
      -1, 0, -1.8369701987210297e-16,
    ] as const,
  },
} as const;

function compatConnectorSpanX(mesh: { positions: Float32Array }) {
  let minX = Infinity;
  let maxX = -Infinity;
  const positions = mesh.positions;
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return { minX: 0, maxX: 0, span: 1 };
  return { minX, maxX, span: Math.max(1e-3, maxX - minX) };
}

/** Same end-to-end cyan / bone / orange ramp as the Hybrid Cluster process connector. */
function compatConnector(mesh: IsoMesh, pose: ReturnType<typeof compatAssemblyPose>) {
  const { minX, span } = compatConnectorSpanX(mesh);
  const spanScaled = Math.max(1e-4, pose.lengthScale * span);
  return {
    id: "compat-connector",
    mesh,
    translate: pose.linkTranslate,
    basis: [pose.lengthScale, 0, 0, 0, 1, 0, 0, 0, 1] as [number, number, number, number, number, number, number, number, number],
    selected: false,
    palette: true,
    ramp: {
      origin: {
        x: pose.lengthScale * minX + pose.linkTranslate.x,
        y: pose.linkTranslate.y,
        z: pose.linkTranslate.z,
      },
      dir: { x: 1 / spanScaled, y: 0, z: 0 },
    },
  };
}

/**
 * Open the authored gap. Strength 1 = catalog pose; strength 0 = extended separation.
 * Connector tips stay locked to the moving faces: scale span by +extra, translate accordingly.
 */
function compatAssemblyPose(strength: number, mesh: { positions: Float32Array }) {
  const extra = (1 - strength) * COMPAT_PAIR.openExtra;
  const hostTranslate = { x: COMPAT_PAIR.host.transform.x + extra / 2, y: 0, z: 0 };
  const guestTranslate = { x: COMPAT_PAIR.guest.transform.x - extra / 2, y: 0, z: 0 };
  const { minX, span } = compatConnectorSpanX(mesh);
  const lengthScale = (span + extra) / span;
  return {
    gap: COMPAT_PAIR.baseGap + extra,
    lengthScale,
    hostTranslate,
    guestTranslate,
    linkTranslate: { x: minX - extra / 2 - lengthScale * minX, y: 0, z: 0 },
  };
}

function SlidingPair({
  morphologies,
  strength,
  bare = false,
}: {
  morphologies: Stats["morphologies"];
  strength: number;
  /** The moving pair only, filling its parent. Used by the workflow overview. */
  bare?: boolean;
}) {
  const hostId = COMPAT_PAIR.host.id;
  const guestId = COMPAT_PAIR.guest.id;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const strengthRef = useRef(strength);
  strengthRef.current = strength;
  const hybrid = useHybridOptional();
  const [owned, setOwned] = useState<ReturnType<typeof loadModuleMap>>(() => new Map());
  const loaded = hybrid?.loaded ?? owned;
  const ensureArchetypes = hybrid?.ensureArchetypes;
  const fit = bare ? 1.02 : 0.88;
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const links = useLinks(COMPAT_PAIR.pairId, COMPAT_PAIR.id, true);
  const linkMesh = useMemo(() => {
    const packed = links[0];
    return packed ? unpack(packed) : null;
  }, [links]);
  const linkMeshRef = useRef(linkMesh);
  linkMeshRef.current = linkMesh;
  const paintBucketRef = useRef<number | null>(null);

  useEffect(() => {
    if (ensureArchetypes) {
      ensureArchetypes([hostId, guestId]);
      return;
    }
    let alive = true;
    void Promise.all([loadSkill4Handoff(hostId), loadSkill4Handoff(guestId)]).then((records) => {
      if (!alive) return;
      const ready = records.flatMap((record) => (record?.geometry ? [record] : []));
      setOwned(loadModuleMap(ready));
    });
    return () => {
      alive = false;
    };
  }, [ensureArchetypes, hostId, guestId]);

  useEffect(() => {
    const paint = (force = false) => {
      const canvas = canvasRef.current;
      const stage = stageRef.current;
      const mesh = linkMeshRef.current;
      if (!canvas || !stage || stage.clientWidth < 2 || stage.clientHeight < 2) return;
      const hostHandoff = resolveTileModule(hostId, loadedRef.current);
      const guestHandoff = resolveTileModule(guestId, loadedRef.current);
      if (hostHandoff.status !== "ready" || !hostHandoff.geometry) return;
      if (guestHandoff.status !== "ready" || !guestHandoff.geometry) return;
      if (!mesh) return;
      const pose = compatAssemblyPose(strengthRef.current, mesh);
      const bucket = Math.round(pose.lengthScale * 24);
      if (!force && paintBucketRef.current === bucket) return;
      paintBucketRef.current = bucket;
      releaseCanvas(canvas);
      drawPlacedMeshes(canvas, [
        {
          id: COMPAT_PAIR.host.instanceId,
          mesh: hostHandoff.geometry,
          translate: pose.hostTranslate,
          basis: tileBasis({
            rotation: [...COMPAT_PAIR.host.rotation],
            rotationQuarter: COMPAT_PAIR.host.rotationQuarter,
            mirror: COMPAT_PAIR.host.mirror,
          }),
          selected: false,
          plain: true,
          color: [1, 1, 1] as [number, number, number],
        },
        {
          id: COMPAT_PAIR.guest.instanceId,
          mesh: guestHandoff.geometry,
          translate: pose.guestTranslate,
          basis: tileBasis({
            rotation: [...COMPAT_PAIR.guest.rotation],
            rotationQuarter: COMPAT_PAIR.guest.rotationQuarter,
            mirror: COMPAT_PAIR.guest.mirror,
          }),
          selected: false,
          plain: true,
          color: [1, 1, 1] as [number, number, number],
        },
        compatConnector(mesh, pose),
      ], COMPAT_YAW, COMPAT_PITCH, 80, false, COMPAT_EYE, false, fit, undefined, true, true, undefined, 1, 0, [0, 0, 0, 1], "hybrid");
      releaseCanvas(canvas);
      presentMesh(canvas);
    };
    paintBucketRef.current = null;
    paint(true);
    const observer = new ResizeObserver(() => {
      paintBucketRef.current = null;
      paint(true);
    });
    if (stageRef.current) observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, [fit, linkMesh, loaded, morphologies, hostId, guestId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    const mesh = linkMeshRef.current;
    if (!canvas || !stage || !mesh || stage.clientWidth < 2) return;
    const hostHandoff = resolveTileModule(hostId, loadedRef.current);
    const guestHandoff = resolveTileModule(guestId, loadedRef.current);
    if (hostHandoff.status !== "ready" || !hostHandoff.geometry) return;
    if (guestHandoff.status !== "ready" || !guestHandoff.geometry) return;
    const pose = compatAssemblyPose(strength, mesh);
    const bucket = Math.round(pose.lengthScale * 24);
    if (paintBucketRef.current === bucket) return;
    paintBucketRef.current = bucket;
    releaseCanvas(canvas);
    drawPlacedMeshes(canvas, [
      {
        id: COMPAT_PAIR.host.instanceId,
        mesh: hostHandoff.geometry,
        translate: pose.hostTranslate,
        basis: tileBasis({
          rotation: [...COMPAT_PAIR.host.rotation],
          rotationQuarter: COMPAT_PAIR.host.rotationQuarter,
          mirror: COMPAT_PAIR.host.mirror,
        }),
        selected: false,
        plain: true,
        color: [1, 1, 1] as [number, number, number],
      },
      {
        id: COMPAT_PAIR.guest.instanceId,
        mesh: guestHandoff.geometry,
        translate: pose.guestTranslate,
        basis: tileBasis({
          rotation: [...COMPAT_PAIR.guest.rotation],
          rotationQuarter: COMPAT_PAIR.guest.rotationQuarter,
          mirror: COMPAT_PAIR.guest.mirror,
        }),
        selected: false,
        plain: true,
        color: [1, 1, 1] as [number, number, number],
      },
      compatConnector(mesh, pose),
    ], COMPAT_YAW, COMPAT_PITCH, 80, false, COMPAT_EYE, false, fit, undefined, true, true, undefined, 1, 0, [0, 0, 0, 1], "hybrid");
    releaseCanvas(canvas);
    presentMesh(canvas);
  }, [fit, strength, linkMesh, hostId, guestId]);

  const hostName = morphologies.find((item) => item.id === hostId)?.name ?? COMPAT_PAIR.host.name;
  const guestName = morphologies.find((item) => item.id === guestId)?.name ?? COMPAT_PAIR.guest.name;
  // Catalog X: guest (Continuous Hall) sits on -X → left of screen at this yaw.
  return (
    <div className={bare ? `${styles.compatStage} ${styles.compatStageBare}` : styles.compatStage}>
      <div ref={stageRef} className={styles.compatAssembly}>
        <canvas ref={canvasRef} />
      </div>
      {bare ? null : (
        <div className={styles.compatNames}>
          <span>{guestName}</span>
          <span>{hostName}</span>
        </div>
      )}
    </div>
  );
}

/** The methodology compatibility motion, with the pair filling its frame. */
export function CompatibilityFilm() {
  const [strength, setStrength] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setStrength(1);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const turn = ((now - start) / 12000) % 2;
      const wave = turn <= 1 ? turn : 2 - turn;
      setStrength((1 - Math.cos(wave * Math.PI)) / 2);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div className={styles.compatFilm}>
      <SlidingPair morphologies={[]} strength={strength} bare />
    </div>
  );
}

function easeWave(elapsed: number, period: number) {
  const turn = (elapsed / period) % 2;
  const wave = turn <= 1 ? turn : 2 - turn;
  return (1 - Math.cos(wave * Math.PI)) / 2;
}

function CompatibilityDiagram({
  distance,
  morphologies,
  sliderMs = 12000,
}: {
  distance: Stats["distance"];
  morphologies: Stats["morphologies"];
  /** Slider sweep. The pair keeps its own 12s motion. */
  sliderMs?: number;
}) {
  const [strength, setStrength] = useState(0);
  const [slider, setSlider] = useState(0);
  useEffect(() => {
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const elapsed = now - start;
      setStrength(easeWave(elapsed, 12000));
      setSlider(easeWave(elapsed, sliderMs));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [sliderMs]);
  const span = compatGap(strength);
  const recorded = span;
  const label = strength < 0.34 ? "Extended separation" : strength > 0.72 ? "Close separation" : "Closing";
  return (
    <div className={styles.compatPlay} aria-label="Relative compatibility changes the recorded separation">
      <div className={styles.compatHead}>
        <span>Relative compatibility</span>
        <b>{Math.round(slider * 100)}%</b>
      </div>
      <div className={styles.compatSlider} style={{ "--fill": Math.max(slider, 0.04) } as CSSProperties}>
        <i style={{ width: `${slider * 100}%` }} />
        <em style={{ left: `${slider * 100}%` }} />
      </div>
      <div className={styles.compatEnds}>
        <span>Low compatibility</span>
        <span>High compatibility</span>
      </div>
      <SlidingPair morphologies={morphologies} strength={strength} />
      <div className={styles.compatRead}>
        <span>{label}</span>
        <span>{recorded.toFixed(1)}</span>
      </div>
      {distance ? (
        <div className={styles.compatEnds}>
          <span>Catalog {distance.min.toFixed(1)}</span>
          <span>mean {distance.mean.toFixed(1)}</span>
          <span>{distance.max.toFixed(1)}</span>
        </div>
      ) : null}
    </div>
  );
}

function GrowthCubes({ flow = "across" }: { flow?: "across" | "down" }) {
  return (
    <div className={styles.cubeRow} data-flow={flow}>
      {BIASES.map((key) => (
        <figure key={key} className={styles.cube} data-class={key}>
          <CubeMark bias={key} />
          <figcaption>{key}</figcaption>
        </figure>
      ))}
    </div>
  );
}

/** The stored connector, varied by the candidate field. Columns shift the parent mix. Rows scale the section by transformation intensity. H13 stays the catalog mesh. */
function poseConnector(source: IsoMesh, row: number, column: number) {
  const raw = source.positions;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < raw.length; index += 3) {
    minX = Math.min(minX, raw[index]);
    minY = Math.min(minY, raw[index + 1]);
    minZ = Math.min(minZ, raw[index + 2]);
    maxX = Math.max(maxX, raw[index]);
    maxY = Math.max(maxY, raw[index + 1]);
    maxZ = Math.max(maxZ, raw[index + 2]);
  }
  const center = CANDIDATE_FIELD_SETTINGS.transformationIntensity[2];
  const intensity = CANDIDATE_FIELD_SETTINGS.transformationIntensity[row] ?? center;
  const scale = intensity / center;
  const positions = new Float32Array(raw.length);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  for (let index = 0; index < raw.length; index += 3) {
    positions[index] = raw[index] - cx;
    positions[index + 1] = (raw[index + 1] - cy) * scale;
    positions[index + 2] = (raw[index + 2] - cz) * scale;
  }
  const span = Math.max(1e-4, maxX - minX);
  const half = span / 2;
  const parentB = CANDIDATE_FIELD_SETTINGS.parentBWeights[column] ?? 0.5;
  const balance = 1 - Math.abs(parentB - 0.5) * 2;
  const window = 0.22 + 0.78 * balance;
  const start = (1 - window) * parentB;
  return {
    mesh: { ...source, positions },
    ramp: {
      origin: { x: -half - (start * span) / window, y: 0, z: 0 },
      dir: { x: window / span, y: 0, z: 0 },
    },
  };
}

const connectorPictures = new Map<string, string>();
let connectorHost: HTMLDivElement | null = null;
let connectorCanvas: HTMLCanvasElement | null = null;

function connectorPicture(mesh: IsoMesh, row: number, column: number, size: number) {
  const key = `${mesh.triangles}:${row}:${column}:${size}:inset`;
  const cached = connectorPictures.get(key);
  if (cached) return cached;
  if (!connectorHost || !connectorCanvas) {
    connectorHost = document.createElement("div");
    connectorHost.style.cssText = "position:fixed;left:-9999px;pointer-events:none";
    connectorCanvas = document.createElement("canvas");
    connectorHost.appendChild(connectorCanvas);
    document.body.appendChild(connectorHost);
  }
  connectorHost.style.width = `${size}px`;
  connectorHost.style.height = `${size}px`;
  const posed = poseConnector(mesh, row, column);
  releaseCanvas(connectorCanvas);
  drawPlacedMeshes(connectorCanvas, [{
    id: `connector-${row}-${column}`,
    mesh: posed.mesh,
    translate: { x: 0, y: 0, z: 0 },
    selected: false,
    palette: true,
    ramp: posed.ramp,
  }], COMPAT_YAW, COMPAT_PITCH, 80, true, COMPAT_EYE, false, 0.72, undefined, true, true, undefined, 1, 0, [0, 0, 0, 1], "hybrid");
  const url = connectorCanvas.toDataURL("image/png");
  connectorPictures.set(key, url);
  return url;
}

function ConnectorStill({ mesh, row, column, size }: { mesh: IsoMesh | null; row: number; column: number; size: number }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!mesh) return;
    setUrl(connectorPicture(mesh, row, column, size));
  }, [column, mesh, row, size]);
  return url ? <img alt="" src={url} /> : null;
}

function SomField() {
  const links = useLinks(COMPAT_PAIR.pairId, COMPAT_PAIR.id, true);
  const mesh = useMemo(() => {
    const packed = links[0];
    return packed ? unpack(packed) : null;
  }, [links]);
  const [tick, setTick] = useState(12);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setTick((current) => current + 1), 700);
    return () => window.clearInterval(timer);
  }, []);
  const index = tick % FIELD.length;
  const row = Math.floor(index / 5);
  const column = index % 5;
  return (
    <div className={styles.somRun}>
      <div className={styles.field} data-running="som" aria-label="SOM-inspired parameter field">
        {FIELD.map((id, cell) => (
          <span key={id} data-active={cell === index || undefined} data-production={PRODUCTION.includes(id as typeof PRODUCTION[number]) || undefined}>
            <ConnectorStill mesh={mesh} row={Math.floor(cell / 5)} column={cell % 5} size={112} />
          </span>
        ))}
      </div>
      <figure className={styles.cell}>
        <div className={styles.stage}>
          <ConnectorStill mesh={mesh} row={row} column={column} size={420} />
        </div>
        <figcaption className={styles.caption}>{FIELD[index]}</figcaption>
      </figure>
    </div>
  );
}

const MethodStatsContext = createContext<Stats | null>(null);
let methodStats: Stats | null = null;
let methodStatsJob: Promise<Stats | null> | null = null;

/** Start the chapter 06 process drawings before that board opens. */
export function warmHybridMethod() {
  if (methodStats) return Promise.resolve(methodStats);
  if (!methodStatsJob) {
    const ids = SITE_ARCHETYPES.map((item) => item.archetypeId);
    for (const id of ids) void loadSkill4Handoff(id);
    methodStatsJob = fetch("/api/skill4/final-cluster-stats")
      .then((response) => response.json() as Promise<Stats>)
      .then((body) => {
        methodStats = body;
        return body;
      })
      .catch(() => {
        methodStatsJob = null;
        return null;
      });
  }
  return methodStatsJob;
}

/** Loads the methodology catalog once so a chapter page can place frames 01–04. */
export function HybridMethodSource({ children }: { children: ReactNode }) {
  const [stats, setStats] = useState<Stats | null>(methodStats);
  const { ensureArchetypes } = useHybrid();

  useEffect(() => {
    const ids = SITE_ARCHETYPES.map((item) => item.archetypeId);
    for (const id of ids) void loadSkill4Handoff(id);
    ensureArchetypes(ids);
  }, [ensureArchetypes]);

  useEffect(() => {
    let alive = true;
    void warmHybridMethod()
      .then((body) => { if (alive && body) setStats(body); });
    return () => { alive = false; };
  }, []);

  return <MethodStatsContext.Provider value={stats}>{children}</MethodStatsContext.Provider>;
}

/** One methodology drawing: morphologies, compositions, the gap, the SOM field, or the growth tree. */
export function HybridMethodDrawing({ which, flow = "across" }: { which: "morphologies" | "compositions" | "compatibility" | "som" | "tree"; flow?: "across" | "down" }) {
  const stats = useContext(MethodStatsContext);
  if (!stats) return <p className={styles.missing}>Reading the catalog</p>;
  if (which === "morphologies") return <MorphologyField items={stats.morphologies} />;
  if (which === "compositions") {
    return <PairingSquares counts={new Map(stats.categoriesDetail.map((category) => [category.id, category.count]))} />;
  }
  if (which === "compatibility") return <CompatibilityDiagram distance={stats.distance} morphologies={stats.morphologies} sliderMs={24000} />;
  if (which === "som") return <SomField />;
  return <GrowthCubes flow={flow} />;
}

function RunSimulation({
  example,
  morphologies,
}: {
  example: NonNullable<Stats["example"]>;
  morphologies: Stats["morphologies"];
}) {
  const total = example.tiles.length;
  const pack = useConnectorPack(example.pairId, example.id, true);
  const cells = pack.cells.length > 0 ? pack.cells : [...PRODUCTION];
  const cycle = Math.max(1, total + cells.length);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((current) => current + 1), 420);
    return () => window.clearInterval(timer);
  }, []);
  const step = tick % cycle;
  const seating = step < total;
  const count = seating ? step + 1 : total;
  const active = seating ? "" : cells[step - total] ?? "";
  const edge = seating ? 0 : step - total + 1;
  return (
    <div className={styles.run}>
      <AssemblyPreview
        example={{ ...example, tiles: example.tiles.slice(0, count) }}
        morphologies={morphologies}
        connectors={!seating}
        label={seating ? `Seating ${count} of ${total}` : active}
      />
      <div className={styles.somStage}>
        <div className={styles.field} data-running={seating ? "seat" : "som"}>
          {FIELD.map((id) => (
            <span
              key={id}
              data-production={PRODUCTION.includes(id as typeof PRODUCTION[number]) || undefined}
              data-active={id === active || undefined}
            >
              {id}
            </span>
          ))}
        </div>
        <div className={styles.somCopy}>
          <p>Columns move from one parent toward the other. The center column holds the two parents equal.</p>
          <p>Rows raise the transformation. Production tests only that center: H08, H13, and H18. The other cells stay empty.</p>
          <p data-live="true">
            {seating
              ? `Seat ${count} of ${total}. The tree finishes before a connector is chosen.`
              : `Connector ${edge} of ${cells.length}. The field seals ${active}.`}
          </p>
        </div>
      </div>
    </div>
  );
}

function Group({
  kicker,
  output,
  children,
}: {
  kicker: string;
  output?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={styles.group} data-output={output ? "true" : undefined}>
      <p className={styles.groupKicker}>{kicker}</p>
      <div className={styles.groupSplit}>{children}</div>
    </section>
  );
}

function Step({
  n,
  title,
  sentence,
  className,
  children,
}: {
  n: string;
  title: string;
  sentence: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`${styles.frame} process-step${className ? ` ${className}` : ""}`}>
      <header className={`vertical-process-label ${styles.stepLabel}`}>
        <p className={styles.eyebrow}>{n}</p>
        <h2 className="panel-title">{title}</h2>
      </header>
      <p className={`${styles.sentence} process-sentence`}>{sentence}</p>
      <div className={styles.body}>{children}</div>
    </section>
  );
}

function MiniBar({ value, max, color, classId }: { value: number; max: number; color: string; classId: string }) {
  return (
    <span className={styles.matrixCell} data-class={classId}>
      <span className={styles.barTrack}>
        <b style={{ width: `${(value / Math.max(1, max)) * 100}%`, background: color }} />
      </span>
      <em>{value}</em>
    </span>
  );
}

export function FinalClusterMethod() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [catalog, setCatalog] = useState<FinalClustersCatalogDocument | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<ViewName>("methodology");
  const { ensureArchetypes } = useHybrid();

  useEffect(() => {
    const ids = SITE_ARCHETYPES.map((item) => item.archetypeId);
    for (const id of ids) void loadSkill4Handoff(id);
    ensureArchetypes(ids);
  }, [ensureArchetypes]);

  useEffect(() => {
    let alive = true;
    void fetch("/api/skill4/final-cluster-stats", { cache: "no-store" })
      .then((response) => response.json() as Promise<Stats>)
      .then((body) => {
        if (alive) setStats(body);
      })
      .catch(() => {
        if (alive) setError("The production catalog could not be read.");
      });
    void fetch("/api/skill4/final-clusters", { cache: "no-store" })
      .then((response) => response.json() as Promise<FinalClustersCatalogDocument>)
      .then((body) => {
        if (alive) setCatalog(body);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!stats) return;
    const ids = collectMethodArchetypeIds(stats, catalog);
    ensureArchetypes(ids);
  }, [catalog, ensureArchetypes, stats]);

  if (error) {
    return <main className={`${styles.finalClusterMethod} hybrid-view hybrid-method-page`}><p className={styles.note}>{error}</p></main>;
  }
  if (!stats) {
    return <main className={`${styles.finalClusterMethod} hybrid-view hybrid-method-page`}><p className={styles.note}>Reading the production catalog</p></main>;
  }

  const growthMax = Math.max(1, ...stats.categoriesDetail.flatMap((category) => GROWTH.map((key) => category.realized[key] ?? 0)));
  const connectorMax = Math.max(1, ...stats.categoriesDetail.flatMap((category) => PRODUCTION.map((key) => category.connectors[key] ?? 0)));
  const archetypeMax = Math.max(1, ...stats.archetypeFrequency.map((item) => item.count));
  const sizeMax = Math.max(1, ...stats.sizes.map((item) => item.count));
  const primaryMax = Math.max(1, ...GROWTH.map((key) => stats.realized[key] ?? 0));
  const secondaryMax = Math.max(1, ...GROWTH.map((key) => stats.secondary[key] ?? 0));
  const sizes = sizeRepresentatives(catalog);
  const growthReps = GROWTH.map((key) => ({ key, cluster: findCluster(catalog, GROWTH_REPS[key]) }));
  const connectorReps = PRODUCTION.map((key) => ({ key, cluster: findCluster(catalog, CONNECTOR_REPS[key]) }));
  const near = stats.nearMatches[0];
  const nearClusters = (near?.ids ?? []).map((id) => findCluster(catalog, id));
  const perCategory = stats.perCategory[0];
  const evenCategories = stats.perCategory.every((count) => count === perCategory);

  return (
    <main className={`${styles.finalClusterMethod} hybrid-view hybrid-method-page`}>
      <header className={styles.bar}>
        <div className={styles.identity}>
          <p className={styles.kicker}>Method</p>
          <p>
            {stats.validated}/{stats.clusters} validated · {stats.categories} categories · {stats.edges} connections
          </p>
        </div>
        <div className={styles.switch}>
          <button type="button" data-active={view === "methodology"} onClick={() => setView("methodology")}>Methodology</button>
          <button type="button" data-active={view === "analysis"} onClick={() => setView("analysis")}>Analysis</button>
        </div>
      </header>

      {view === "methodology" ? (
        <div className={`${styles.board} ${styles.methodology} hybrid-method-board`} data-sheet="methodology">
          <Group kicker="Inputs">
            <Step n="01" title="Morphologies" sentence="Available modules. Labels mark program. Forms stay in the soft white Process look." className={styles.source}>
              <MorphologyField items={stats.morphologies} />
            </Step>
            <hr className={styles.groupRule} />
            <Step n="02" title="Compositions" sentence="A program pool. A module may repeat once. An offer must exist." className={styles.compositions}>
              <PairingSquares counts={new Map(stats.categoriesDetail.map((category) => [category.id, category.count]))} />
            </Step>
          </Group>

          <Group kicker="Assembly logic">
            <Step n="03" title="Compatibility" sentence="Solid morphologies close across the gap. The hybrid connector follows that proximity, from 17 to 4.4." className={styles.engine}>
              <CompatibilityDiagram distance={stats.distance} morphologies={stats.morphologies} />
            </Step>
            <hr className={styles.groupRule} />
            <Step n="04" title="Tree" sentence="Assembly arrangements. These biases are not stored clusters." className={styles.tree}>
              <GrowthCubes />
            </Step>
          </Group>

          <Group kicker="Generated output" output>
            <Step n="05" title="Run" sentence="Actual cluster formation." className={`${styles.simulation} ${styles.stageStep}`}>
              {stats.example ? (
                <RunSimulation example={stats.example} morphologies={stats.morphologies} />
              ) : <div className={styles.missing}>No example in the catalog</div>}
            </Step>
            <hr className={styles.groupRule} />
            <Step n="06" title="Catalog" sentence="Stored resulting assemblies. Sizes 2–8, and the recorded near pair." className={`${styles.variety} ${styles.stageStep}`}>
              <div className={styles.cells}>
                {sizes.length > 0 ? sizes.map((cluster) => (
                  <StillCell
                    key={cluster.id}
                    pairId={cluster.pairId}
                    id={cluster.id}
                    label={`${cluster.tileCount} · ${cluster.label}`}
                  />
                )) : <div className={styles.missing}>Catalog geometries are still loading</div>}
              </div>
              <div className={styles.pair}>
                {(near?.ids ?? []).map((id, index) => {
                  const cluster = nearClusters[index];
                  return cluster ? (
                    <StillCell key={id} pairId={cluster.pairId} id={id} label={id} />
                  ) : <div key={id} className={styles.missing}>{id} not in catalog</div>;
                })}
              </div>
            </Step>
          </Group>
        </div>
      ) : (
        <div className={`${styles.board} ${styles.analysis} hybrid-method-board`} data-sheet="analysis">
          <Step n="01" title="Production" sentence={`${stats.clusters} configurations · ${stats.categories} categories${evenCategories ? ` · ${perCategory} each` : ""}.`} className={styles.reading}>
            <div className={styles.figures}>
              <div className={styles.figure}><b>{stats.validated}</b><span>validated</span></div>
              <div className={styles.figure}><b>{stats.archetypeCoverage}</b><span>archetypes</span></div>
              <div className={styles.figure}><b>{stats.instances}</b><span>instances</span></div>
              <div className={styles.figure}><b>{stats.edges}</b><span>connections</span></div>
            </div>
            <Track
              max={sizeMax}
              rows={stats.sizes.map((item) => ({
                id: `size-${item.size}`,
                label: `${item.size} tiles`,
                value: item.count,
                color: "#c77e5f",
              }))}
            />
            {stats.distance ? (
              <div className={styles.distance}>
                <div className={styles.ruler}>
                  <span className={styles.cellMark} style={{ width: `${(20 / stats.distance.max) * 100}%` }} />
                  <span className={styles.gapMark} style={{ left: `${(20 / stats.distance.max) * 100}%`, width: `${((stats.distance.max - 20) / stats.distance.max) * 100}%` }} />
                  <i className={styles.tick} style={{ left: `${(stats.distance.min / stats.distance.max) * 100}%` }} data-kind="min" />
                  <i className={styles.tick} style={{ left: `${(stats.distance.mean / stats.distance.max) * 100}%` }} data-kind="mean" />
                  <i className={styles.tick} style={{ left: "100%" }} data-kind="max" />
                </div>
                <div className={styles.rulerLabels}>
                  <span>0</span>
                  <span>20-unit cell</span>
                  <span>min {stats.distance.min.toFixed(1)}</span>
                  <span>mean {stats.distance.mean.toFixed(2)}</span>
                  <span>max {stats.distance.max.toFixed(1)}</span>
                </div>
                <p className={styles.note}>{stats.distance.count} measured distances. The stored number is the cell plus the surface gap. One unit is one foot.</p>
              </div>
            ) : null}
            <div className={styles.freq}>
              {stats.archetypeFrequency.map((item) => (
                <div key={item.id} className={styles.freqRow} data-archetype={item.id}>
                  <img src={`/demo/chapters/archetype-${item.id}.webp`} alt="" />
                  <span style={{ color: isProgram(item.program) ? PROGRAM_COLOR[item.program] : "#fff" }}>{item.name}</span>
                  <i className={styles.barTrack}>
                    <b style={{ width: `${(item.count / archetypeMax) * 100}%`, background: isProgram(item.program) ? PROGRAM_COLOR[item.program] : "#fff" }} />
                  </i>
                  <em>{item.count}</em>
                </div>
              ))}
            </div>
          </Step>

          <Step n="02" title="Size" sentence="One assembly for each cluster size, from two tiles to eight." className={styles.sizes}>
            <div className={styles.cells}>
              {sizes.length > 0 ? sizes.map((cluster) => (
                <StillCell
                  key={cluster.id}
                  pairId={cluster.pairId}
                  id={cluster.id}
                  label={`${cluster.tileCount} · ${cluster.label}`}
                />
              )) : <div className={styles.missing}>Catalog geometries are still loading</div>}
            </div>
          </Step>

          <Step n="03" title="Growth" sentence={`Mean dimensional balance ${stats.balance.mean} across ${stats.balance.count} clusters. Shortest registration side divided by the longest.`} className={styles.growth}>
            <Track
              max={Math.max(1, ...BIASES.map((key) => stats.assigned[key] ?? 0))}
              rows={BIASES.map((key) => ({ id: `bias-${key}`, label: key, value: stats.assigned[key] ?? 0, color: "#49d7de" }))}
            />
            <Track
              max={primaryMax}
              rows={GROWTH.map((key) => ({ id: `primary-${key}`, label: key, value: stats.realized[key] ?? 0, color: "#49d7de" }))}
            />
            <Track
              max={secondaryMax}
              rows={GROWTH.map((key) => ({ id: `secondary-${key}`, label: key, value: stats.secondary[key] ?? 0, color: "#c77e5f" }))}
            />
            <div className={styles.cells}>
              {growthReps.map((item) => item.cluster ? (
                <StillCell
                  key={item.key}
                  pairId={item.cluster.pairId}
                  id={item.cluster.id}
                  label={item.key}
                />
              ) : <div key={item.key} className={styles.missing}>{GROWTH_REPS[item.key]}</div>)}
            </div>
          </Step>

          <Step n="04" title="Connectors" sentence="The three production connectors, each shown on an assembly that uses only that connector." className={styles.connectors}>
            <div className={styles.counts}>
              {PRODUCTION.map((key) => (
                <div key={key} data-connector={key}><b>{stats.connectors[key] ?? 0}</b><span>{key}</span></div>
              ))}
            </div>
            <div className={styles.cells}>
              {connectorReps.map((item) => item.cluster ? (
                <ConnectorPreview key={item.key} connectorId={item.key} cluster={item.cluster} />
              ) : <div key={item.key} className={styles.missing}>{item.key} · {CONNECTOR_REPS[item.key]} not in catalog</div>)}
            </div>
          </Step>

          <Step n="05" title="Categories" sentence="Cyan is realized growth. Copper is the production connectors. Balance is separate from both." className={styles.matrixFrame}>
            <div className={styles.matrix}>
              <div className={styles.matrixHead}>
                <span>category</span>
                {GROWTH.map((key) => <span key={key}>{key}</span>)}
                <span />
                {PRODUCTION.map((key) => <span key={key}>{key}</span>)}
              </div>
              {stats.categoriesDetail.map((category) => (
                <div key={category.id} className={styles.matrixRow} data-category={category.id}>
                  <span>{category.label}</span>
                  {GROWTH.map((key) => (
                    <MiniBar key={key} classId={`${category.id}:${key}`} value={category.realized[key] ?? 0} max={growthMax} color="#49d7de" />
                  ))}
                  <span />
                  {PRODUCTION.map((key) => (
                    <MiniBar key={key} classId={`${category.id}:${key}`} value={category.connectors[key] ?? 0} max={connectorMax} color="#c77e5f" />
                  ))}
                </div>
              ))}
            </div>
            <p className={styles.note}>
              {stats.categoriesDetail.map((category) => `${category.label} ${category.balanceMean}`).join(" · ")}
            </p>
          </Step>

          <Step n="06" title="Near-match" sentence={near?.accepted ? near.note : "No accepted near-match."} className={styles.diversity}>
            <div className={styles.pair}>
              {(near?.ids ?? []).map((id, index) => {
                const cluster = nearClusters[index];
                return cluster ? (
                  <StillCell key={id} pairId={cluster.pairId} id={id} label={id} />
                ) : <div key={id} className={styles.missing}>{id} not in catalog</div>;
              })}
            </div>
            <p className={styles.note}>
              {near ? `${near.ids.join(" and ")}. ` : ""}
              Exact pose duplicates {stats.exactDuplicateGroups.length}. Assessment {stats.diversityStatus || "recorded"}.
              {" "}{FINAL_CLUSTER_GENERATOR}. One seating framework. Connector sampling and the diversity rule were refined between batches. Those batches are one cumulative exploration, not one identical parameter set. The stored geometry was not regenerated to make the batches match.
              {catalog?.generatedAt ? ` Catalog ${catalog.generatedAt}.` : ""}
            </p>
          </Step>
        </div>
      )}
    </main>
  );
}
