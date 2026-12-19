"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ProcessStill } from "@/components/interpretation/process-canvas";
import type { DrawPart } from "@/components/interpretation/process-draw";
import type { ClusterSitePose } from "@/lib/skill5/placed-cluster";
import styles from "@/components/demo-workflow/interpretation-process-board.module.css";

type Kind = "lobby" | "gathering" | "workspace";
type Ring = [number, number][];
type Placement = { id: string; x: number; z: number; kind: Kind; south: boolean; focus: boolean };

type Model = {
  counts: { clusters: number; lobby: number; gathering: number; workspace: number; south: number; focus: number };
  volumes: { voidCubicFeet: number; occupiedCubicFeet: number } | null;
  site: Ring;
  water: Ring;
  roads: Ring[];
  voidOutline: Ring;
  placements: Placement[];
  focus: { id: string; programId: string; finishedClusterId: string; transform: ClusterSitePose }[];
  footprints?: { id: string; ring: Ring }[];
  chunks?: { id: string; clusterIds: string[] }[];
};

/** Same three inks as the saved-chunk drawings in frame 06. */
const CHUNK_COLOR = ["#c77e5f", "#49d7de", "#f4f1ea"];

const KIND_COLOR: Record<Kind, string> = {
  lobby: "#c77e5f",
  gathering: "#49d7de",
  workspace: "#f4f1ea",
};

const CYCLE = 18000;

function held() {
  return document.querySelector("[data-demo-root]")?.hasAttribute("data-held") ?? false;
}

function boundsOf(ring: Ring) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

/** North runs to the right, so the long parcel fills the wide frame. South stays on the left. */
function project(bounds: ReturnType<typeof boundsOf>, width: number, height: number, x: number, z: number) {
  const pad = 8;
  const spanX = Math.max(bounds.maxX - bounds.minX, 1);
  const spanZ = Math.max(bounds.maxZ - bounds.minZ, 1);
  const scale = Math.min((width - pad * 2) / spanZ, (height - pad * 2) / spanX);
  const ox = (width - spanZ * scale) / 2;
  const oy = (height - spanX * scale) / 2;
  return [ox + (z - bounds.minZ) * scale, oy + (bounds.maxX - x) * scale] as const;
}

function paintRing(context: CanvasRenderingContext2D, bounds: ReturnType<typeof boundsOf>, ring: Ring, color: string, width: number, close = false) {
  if (ring.length < 2) return;
  context.beginPath();
  ring.forEach(([x, z], index) => {
    const [px, py] = project(bounds, context.canvas.width, context.canvas.height, x, z);
    if (index === 0) context.moveTo(px, py);
    else context.lineTo(px, py);
  });
  if (close) context.closePath();
  context.strokeStyle = color;
  context.lineWidth = width;
  context.stroke();
}

function paintSite(context: CanvasRenderingContext2D, model: Model, bounds: ReturnType<typeof boundsOf>) {
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  paintRing(context, bounds, model.water, "rgba(31, 109, 114, 0.9)", 1.2);
  for (const road of model.roads) paintRing(context, bounds, road, "rgba(90, 94, 96, 0.9)", 1);
  paintRing(context, bounds, model.site, "rgba(255, 255, 255, 0.72)", 1.1, true);
}

function paintDots(
  context: CanvasRenderingContext2D,
  bounds: ReturnType<typeof boundsOf>,
  placements: readonly Placement[],
  colorOf: (item: Placement) => string,
  radius: number,
) {
  for (const item of placements) {
    const [x, y] = project(bounds, context.canvas.width, context.canvas.height, item.x, item.z);
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = colorOf(item);
    context.fill();
  }
}

function sizeCanvas(canvas: HTMLCanvasElement) {
  const width = Math.max(2, Math.floor(canvas.clientWidth * Math.min(window.devicePixelRatio || 1, 2)));
  const height = Math.max(2, Math.floor(canvas.clientHeight * Math.min(window.devicePixelRatio || 1, 2)));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return canvas.clientWidth > 2 && canvas.clientHeight > 2;
}

function paintBars(context: CanvasRenderingContext2D, rows: { label: string; value: number; color: string }[], max: number) {
  const width = context.canvas.width;
  const height = context.canvas.height;
  const top = height * 0.72;
  const row = (height - top) / rows.length;
  context.font = `${Math.max(9, height * 0.055)}px sans-serif`;
  rows.forEach((item, index) => {
    const y = top + row * index + row * 0.25;
    const bar = (width * 0.42) * (item.value / Math.max(max, 1));
    context.fillStyle = "rgba(242, 242, 238, 0.55)";
    context.fillText(item.label, 8, y + row * 0.35);
    context.fillStyle = item.color;
    context.fillRect(width * 0.38, y, Math.max(2, bar), Math.max(2, row * 0.42));
  });
}

function paintClusters(canvas: HTMLCanvasElement, model: Model) {
  if (!sizeCanvas(canvas)) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  const kinds: Kind[] = ["lobby", "gathering", "workspace"];
  kinds.forEach((kind, column) => {
    const items = model.placements.filter((item) => item.kind === kind);
    const left = (canvas.width / 3) * column + 10;
    const right = (canvas.width / 3) * (column + 1) - 8;
    const cols = Math.max(2, Math.ceil(Math.sqrt(items.length)));
    items.forEach((item, index) => {
      const x = left + ((index % cols) + 0.5) * ((right - left) / cols);
      const y = 16 + (Math.floor(index / cols) + 0.5) * 11;
      context.beginPath();
      context.arc(x, y, 3.2, 0, Math.PI * 2);
      context.fillStyle = KIND_COLOR[item.kind];
      context.fill();
    });
  });
  paintBars(context, [
    { label: "Lobby", value: model.counts.lobby, color: KIND_COLOR.lobby },
    { label: "Gathering", value: model.counts.gathering, color: KIND_COLOR.gathering },
    { label: "Workspace", value: model.counts.workspace, color: KIND_COLOR.workspace },
  ], model.counts.clusters);
}

function paintPlaced(canvas: HTMLCanvasElement, model: Model, mode: "site" | "void" | "enclosure") {
  if (!sizeCanvas(canvas)) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  const bounds = boundsOf(model.site);
  paintSite(context, model, bounds);
  if (model.voidOutline.length > 2 && mode !== "site") {
    context.beginPath();
    model.voidOutline.forEach(([x, z], index) => {
      const [px, py] = project(bounds, canvas.width, canvas.height, x, z);
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.closePath();
    context.fillStyle = mode === "void" ? "rgba(31, 109, 114, 0.45)" : "rgba(232, 228, 220, 0.28)";
    context.fill();
    context.strokeStyle = mode === "void" ? "#49d7de" : "rgba(243, 240, 232, 0.85)";
    context.lineWidth = mode === "enclosure" ? 1.6 : 1;
    context.stroke();
  }
  paintDots(context, bounds, model.placements, (item) => (mode === "site" ? KIND_COLOR[item.kind] : "rgba(243, 240, 232, 0.92)"), 2.4);
  if (mode === "void" && model.volumes) {
    const max = Math.max(model.volumes.voidCubicFeet, model.volumes.occupiedCubicFeet, 1);
    paintBars(context, [
      { label: "Void", value: model.volumes.voidCubicFeet, color: "#49d7de" },
      { label: "Solid", value: model.volumes.occupiedCubicFeet, color: "#f4f1ea" },
    ], max);
  }
}

function selectionBox(bounds: ReturnType<typeof boundsOf>, items: readonly Placement[], pad: number) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const item of items) {
    minX = Math.min(minX, item.x);
    maxX = Math.max(maxX, item.x);
    minZ = Math.min(minZ, item.z);
    maxZ = Math.max(maxZ, item.z);
  }
  return [
    [minX - pad, minZ - pad],
    [maxX + pad, minZ - pad],
    [maxX + pad, maxZ + pad],
    [minX - pad, maxZ + pad],
  ] as Ring;
}

function paintAssembly(canvas: HTMLCanvasElement, model: Model) {
  if (!sizeCanvas(canvas)) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  const footprints = model.footprints ?? [];
  const chunks = (model.chunks ?? []).slice(0, 3);
  const bounds = boundsOf(model.site);
  paintSite(context, model, bounds);
  const owner = new Map<string, number>();
  chunks.forEach((chunk, index) => {
    for (const id of chunk.clusterIds) owner.set(id, index);
  });
  const ordered = [...footprints].sort((a, b) => (owner.get(a.id) ?? -1) - (owner.get(b.id) ?? -1));
  for (const item of ordered) {
    const chunk = owner.get(item.id);
    context.beginPath();
    item.ring.forEach(([x, z], index) => {
      const [px, py] = project(bounds, canvas.width, canvas.height, x, z);
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.closePath();
    if (chunk == null) {
      context.fillStyle = "rgba(244, 241, 234, 0.14)";
      context.strokeStyle = "rgba(255, 255, 255, 0.28)";
      context.lineWidth = 1;
    } else {
      context.fillStyle = CHUNK_COLOR[chunk] ?? "#f4f1ea";
      context.globalAlpha = 0.82;
      context.fill();
      context.globalAlpha = 1;
      context.strokeStyle = CHUNK_COLOR[chunk] ?? "#f4f1ea";
      context.lineWidth = 1.6;
    }
    if (chunk == null) context.fill();
    context.stroke();
  }
  chunks.forEach((chunk, index) => {
    const rings = footprints.filter((item) => owner.get(item.id) === index);
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (const ring of rings) {
      for (const [x, z] of ring.ring) {
        const [px, py] = project(bounds, canvas.width, canvas.height, x, z);
        sx += px;
        sy += py;
        count += 1;
      }
    }
    if (count === 0) return;
    const label = String(index + 1);
    context.font = `600 ${Math.max(11, canvas.height * 0.055)}px sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineWidth = 3;
    context.strokeStyle = "rgba(0, 0, 0, 0.85)";
    context.strokeText(label, sx / count, sy / count);
    context.fillStyle = CHUNK_COLOR[index] ?? "#f4f1ea";
    context.fillText(label, sx / count, sy / count);
  });
}

function ChunkKey({ chunks }: { chunks: { id: string }[] }) {
  return (
    <p className={styles.key}>
      {chunks.slice(0, 3).map((chunk, index) => (
        <span key={chunk.id}><i style={{ background: CHUNK_COLOR[index] }} />Chunk {index + 1}</span>
      ))}
    </p>
  );
}

function paintSelection(canvas: HTMLCanvasElement, model: Model, time: number) {
  if (!sizeCanvas(canvas)) return "Reading the assembly…";
  const context = canvas.getContext("2d");
  if (!context) return "";
  const bounds = boundsOf(model.site);
  const phase = (time % CYCLE) / CYCLE;
  const southIn = phase < 0.22 ? 0 : phase < 0.48 ? (phase - 0.22) / 0.26 : 1;
  const focusIn = phase < 0.5 ? 0 : phase < 0.78 ? (phase - 0.5) / 0.28 : 1;
  paintSite(context, model, bounds);
  const south = model.placements.filter((item) => item.south);
  const focus = model.placements.filter((item) => item.focus);
  paintDots(context, bounds, model.placements, (item) => {
    if (focusIn > 0.05 && item.focus) return KIND_COLOR[item.kind];
    if (southIn > 0.05 && item.south) return `rgba(244, 241, 234, ${0.35 + 0.6 * southIn})`;
    return "rgba(244, 241, 234, 0.28)";
  }, focusIn > 0.2 ? 3.1 : 2.5);
  const drawBox = (ring: Ring, alpha: number, color: string) => {
    if (alpha <= 0) return;
    context.beginPath();
    ring.forEach(([x, z], index) => {
      const [px, py] = project(bounds, canvas.width, canvas.height, x, z);
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.closePath();
    context.globalAlpha = alpha;
    context.strokeStyle = color;
    context.lineWidth = 1.4;
    context.stroke();
    context.globalAlpha = 1;
  };
  drawBox(selectionBox(bounds, south, 28), southIn, "#f4f1ea");
  drawBox(selectionBox(bounds, focus, 18), focusIn, "#c77e5f");
  const mark = focus[0] ?? south[0];
  if (mark) {
    const travel = focusIn > 0 ? focusIn : southIn;
    const [tx, ty] = project(bounds, canvas.width, canvas.height, mark.x, mark.z);
    const x = canvas.width * 0.86 + (tx - canvas.width * 0.86) * travel;
    const y = canvas.height * 0.42 + (ty - canvas.height * 0.42) * travel;
    context.beginPath();
    context.arc(x, y, 4, 0, Math.PI * 2);
    context.fillStyle = "#ffffff";
    context.fill();
  }
  if (focusIn > 0.35) return "Lobby and workspace";
  if (southIn > 0.15) return "South side";
  return "Clusters on the site";
}

function Frame({ index, title, sentence, children }: { index: string; title: string; sentence?: string; children: ReactNode }) {
  return (
    <section className={styles.frame}>
      <header>
        <p><b>{index}</b>{title}</p>
        {sentence ? <span>{sentence}</span> : null}
      </header>
      <div className={styles.drawing}>{children}</div>
    </section>
  );
}

function useInterpretationModel() {
  const [model, setModel] = useState<Model | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    void fetch("/api/demo/interpretation-process", { cache: "no-store" })
      .then((response) => response.json() as Promise<Model & { error?: string }>)
      .then((body) => {
        if (!live) return;
        if (body.error || !body.placements) {
          setError(body.error || "The assembly could not be read.");
          return;
        }
        setModel(body);
      })
      .catch(() => {
        if (live) setError("The assembly could not be read.");
      });
    return () => {
      live = false;
    };
  }, []);

  return { model, error };
}

/** Frame 05 of the process page: the south side closes in, then the lobby and workspace. */
export function InterpretationSelectionFilm() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const clock = useRef(0);
  const { model } = useInterpretationModel();

  useEffect(() => {
    if (!model) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (!held()) clock.current += now - last;
      last = now;
      const canvas = canvasRef.current;
      if (canvas) paintSelection(canvas, model, clock.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [model]);

  return <canvas ref={canvasRef} aria-label="South selection" />;
}

/** Chapter 07 process. Four readings, then the south selection, then the chunk kept for analysis. */
export function InterpretationProcessBoard() {
  const clustersRef = useRef<HTMLCanvasElement>(null);
  const siteRef = useRef<HTMLCanvasElement>(null);
  const voidRef = useRef<HTMLCanvasElement>(null);
  const enclosureRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLCanvasElement>(null);
  const loaded = useInterpretationModel();
  const model = loaded.model;
  const [parts, setParts] = useState<DrawPart[]>([]);
  const [missing, setMissing] = useState("");

  useEffect(() => {
    if (!model) return;
    const paint = () => {
      if (clustersRef.current) paintClusters(clustersRef.current, model);
      if (siteRef.current) paintPlaced(siteRef.current, model, "site");
      if (voidRef.current) paintPlaced(voidRef.current, model, "void");
      if (enclosureRef.current) paintPlaced(enclosureRef.current, model, "enclosure");
      if (stageRef.current) paintAssembly(stageRef.current, model);
    };
    paint();
    const observer = new ResizeObserver(paint);
    [clustersRef, siteRef, voidRef, enclosureRef, stageRef].forEach((ref) => {
      if (ref.current) observer.observe(ref.current);
    });
    return () => observer.disconnect();
  }, [model]);

  useEffect(() => {
    let live = true;
    const colors = CHUNK_COLOR;
    void fetch("/api/interpretation/lab", { cache: "force-cache" })
      .then((response) => response.json() as Promise<{ chunks?: { id: string; stages?: { id: string; label?: string; mesh?: string | null }[] }[] }>)
      .then(async (body) => {
        const listed = (body.chunks ?? []).filter((chunk) => !/legacy/i.test(chunk.id)).slice(0, 3);
        const order = ["clusters", "smooth", "connect", "floor", "fit", "openings", "glass", "complete"];
        const drawn = await Promise.all(listed.map(async (chunk, index) => {
          const stage = [...(chunk.stages ?? [])].reverse().find((item) => item.mesh && order.includes(item.id));
          if (!stage) return [];
          const response = await fetch(`/api/interpretation/lab/mesh?chunk=${encodeURIComponent(chunk.id)}&stage=${encodeURIComponent(stage.id)}`, { cache: "force-cache" });
          if (!response.ok || (response.headers.get("content-type") ?? "").includes("json")) return [];
          const buffer = await response.arrayBuffer();
          const view = new DataView(buffer);
          if (view.byteLength < 8 || view.getUint32(0, true) !== 0x534c4d31) return [];
          const count = view.getUint32(4, true);
          const bytes = new Uint8Array(buffer);
          const parts: DrawPart[] = [];
          let cursor = 8;
          const align = (value: number) => (value + 3) & ~3;
          for (let part = 0; part < count; part += 1) {
            const idLength = view.getUint16(cursor, true);
            cursor += 2;
            const id = new TextDecoder().decode(bytes.subarray(cursor, cursor + idLength));
            cursor = align(cursor + idLength);
            const vertices = view.getUint32(cursor, true);
            cursor += 4;
            const positions = new Float32Array(buffer.slice(cursor, cursor + vertices * 12));
            cursor = align(cursor + vertices * 12);
            const indexCount = view.getUint32(cursor, true);
            cursor += 4;
            const indices = new Uint32Array(buffer.slice(cursor, cursor + indexCount * 4));
            cursor += indexCount * 4;
            parts.push({ id: `${chunk.id}:${id}`, positions, indices, color: colors[index] ?? "#f4f1ea", opacity: 1 });
          }
          return parts;
        }));
        if (!live) return;
        const ready = drawn.flat();
        setParts(ready);
        if (ready.length === 0) setMissing("The saved chunk meshes are not on this machine.");
      })
      .catch(() => {
        if (live) setMissing("The saved chunk meshes could not be read.");
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className={styles.board} data-interpretation-process="1" data-plan="wide">
      <div className={styles.stack}>
        <Frame index="01" title="Clusters" sentence={`${model?.counts.clusters ?? "—"} placed clusters`}>
          <canvas ref={clustersRef} />
        </Frame>
        <Frame index="02" title="Clusters on site">
          <canvas ref={siteRef} />
        </Frame>
        <Frame index="03" title="Void solid analysis">
          <canvas ref={voidRef} />
        </Frame>
        <Frame index="04" title="Final enclosure">
          <canvas ref={enclosureRef} />
        </Frame>
      </div>
      <Frame index="05" title="Selection" sentence="A07 on the site">
        <canvas ref={stageRef} aria-label="A07 cluster placement, top view, with chunks 1 to 3 highlighted" />
        <ChunkKey chunks={model?.chunks ?? []} />
        {missing || loaded.error ? <p className={styles.note}>{missing || loaded.error}</p> : null}
      </Frame>
      <Frame index="06" title="Saved chunks" sentence="Chunks 1–3 from the Architectural Interpretation Lab">
        <ChunkKey chunks={model?.chunks ?? []} />
        <div className={styles.views}>
          <div className={styles.view}><span>Plan</span><ProcessStill parts={parts} mode="plan" /></div>
          <div className={styles.view}><span>Elevation</span><ProcessStill parts={parts} mode="section" /></div>
          <div className={styles.view}><span>Perspective</span><ProcessStill parts={parts} mode="orbit" yaw={0.62} pitch={0.42} /></div>
        </div>
      </Frame>
    </div>
  );
}
