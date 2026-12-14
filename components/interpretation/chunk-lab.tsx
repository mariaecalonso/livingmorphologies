"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { sendWarnings, stageIsStale } from "@/lib/interpretation/lab/boundary-staleness";
import { PANEL_FIELDS, type BoundaryStamp, type ChunkCatalogue, type ChunkRecord, type ChunkZone, type SkinMode, type StageMetrics, type StageRecord } from "@/lib/interpretation/lab/types";
import { ChunkViewport, stubBox, type ViewPart } from "./chunk-viewport";
import { StageTimeline } from "./stage-timeline";
import styles from "./chunk-lab.module.css";

type LoadState =
  | { status: "loading" }
  | { status: "empty" }
  | { status: "stub"; label: string; anchor: { x: number; y: number; z: number } | null }
  | { status: "mesh"; parts: ViewPart[] }
  | { status: "error"; message: string };

type Catalogue = ChunkCatalogue & { boundary: BoundaryStamp; error?: string };

const loads = new Map<string, Promise<LoadState>>();

const ROOM_TYPOLOGIES: Record<string, readonly string[]> = {
  "private-staff-lobby": ["Lobby"],
  "public-lobby": ["Lobby"],
  "architecture-design-studio": ["Workspace"],
  "product-design-studio": ["Workspace"],
  "prototyping-fabrication-lab": ["Workspace"],
  "biological-research-lab": ["Workspace"],
  "interdisciplinary-collaboration-hub": ["Workspace", "Gathering"],
  "public-exhibition-gallery": ["Gathering"],
  "indoor-public-gathering": ["Gathering"],
  "waterfront-gathering": ["Gathering"],
  "public-restaurant": ["Gathering"],
  "staff-dining": ["Gathering"],
};

function roomSlug(room: string) {
  return room.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function typologyLine(rooms: string[]) {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const room of rooms) {
    for (const name of ROOM_TYPOLOGIES[roomSlug(room)] ?? []) {
      if (seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
  }
  return names.join(" · ");
}

function metricText(metrics: StageMetrics | undefined, key: keyof StageMetrics) {
  const value = metrics?.[key];
  if (typeof value === "string" && value.trim()) {
    const text = value.trim();
    if (key === "resemblance") {
      const pair = text.match(
        /^([\d.]+) of the cluster surface within (\d+(?:\.\d+)?) ft of this stage; ([\d.]+) of this stage within \2 ft of the clusters$/,
      );
      if (pair) return `${pair[1]} / ${pair[3]} (${pair[2]} ft)`;
    }
    return text;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (value === true) return "yes";
  if (value === false) return "no";
  return "—";
}

function project(site: [number, number][], zones: ChunkZone[]) {
  const zonePoints = zones.flatMap((zone) => zone.points.map((point) => [point.x, point.z] as [number, number]));
  const points = zonePoints.length >= 3 ? zonePoints : site;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  if (!Number.isFinite(minX)) return null;
  const span = Math.max(maxX - minX, maxZ - minZ, 1);
  const pad = span * 0.16;
  return {
    viewBox: `0 0 ${(span + pad * 2).toFixed(2)} ${(span + pad * 2).toFixed(2)}`,
    stroke: (span * 0.012).toFixed(2),
    map(x: number, z: number) {
      return `${(z - minZ + pad).toFixed(2)} ${(x - minX + pad).toFixed(2)}`;
    },
  };
}

function ringPath(points: { x: number; z: number }[], map: (x: number, z: number) => string) {
  if (points.length < 3) return "";
  return `${points.map((point, index) => `${index === 0 ? "M" : "L"}${map(point.x, point.z)}`).join(" ")} Z`;
}

function Plan({ site, zones, className }: { site: [number, number][]; zones: ChunkZone[]; className?: string }) {
  const frame = project(site, zones);
  if (!frame) return <p className={styles.cardRooms}>—</p>;
  const sitePath = site.length >= 3 ? `${site.map(([x, z], index) => `${index === 0 ? "M" : "L"}${frame.map(x, z)}`).join(" ")} Z` : "";
  return (
    <svg className={className} viewBox={frame.viewBox} role="img" aria-label="Site key plan">
      {sitePath ? <path d={sitePath} fill="none" stroke="rgba(242,242,238,0.45)" strokeWidth={frame.stroke} /> : null}
      <defs>
        <linearGradient id="chunk-plan-ramp" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#ff9a4d" />
          <stop offset="0.5" stopColor="#ffe3c4" />
          <stop offset="1" stopColor="#3fc3e0" />
        </linearGradient>
      </defs>
      {zones.map((zone) => (
        <path key={zone.id} d={ringPath(zone.points, frame.map)} fill="url(#chunk-plan-ramp)" fillOpacity={0.42} stroke="url(#chunk-plan-ramp)" strokeWidth={frame.stroke} />
      ))}
    </svg>
  );
}

function unpack(buffer: ArrayBuffer): ViewPart[] {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x534c4d31) throw new Error("The stage mesh pack is not a mesh.");
  const count = view.getUint32(4, true);
  const bytes = new Uint8Array(buffer);
  const parts: ViewPart[] = [];
  let cursor = 8;
  const align = (value: number) => (value + 3) & ~3;
  for (let index = 0; index < count; index += 1) {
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
    parts.push({ id, positions, indices });
  }
  return parts;
}

function viewportBoundary(boundary: BoundaryStamp | null | undefined) {
  if (!boundary?.version) return "";
  if (boundary.status === "stand-in") return `stand-in ${boundary.version}`;
  return boundary.version;
}

function hasMetric(value: string | number | boolean | undefined) {
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "string" && value.trim() !== "";
}

function floorAreaText(stages: StageRecord[], stage: StageRecord | null) {
  if (!stage) return "—";
  const own = stage.metrics?.floorArea;
  if (hasMetric(own)) return String(own).trim();
  const index = stages.findIndex((item) => item.id === stage.id);
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const earlier = stages[cursor]?.metrics?.floorArea;
    if (hasMetric(earlier)) return String(earlier).trim();
  }
  const named = stages.find((item) => item.id === "fit") ?? stages.find((item) => /fit/i.test(item.label));
  const namedIndex = named ? stages.findIndex((item) => item.id === named.id) : -1;
  if (!named || namedIndex < 0 || index <= namedIndex) return "—";
  const name = named.id === "fit" ? "Fit" : named.label;
  return `same as ${name}`;
}

function fieldText(key: keyof StageMetrics, stage: StageRecord | null, rooms: string[], stages: StageRecord[]) {
  if (key === "partOfBuilding") return typologyLine(rooms) || "—";
  if (key === "closedSolid" && stage?.id === "enclosure") return "n/a (skin only)";
  if (key === "floorArea") return floorAreaText(stages, stage);
  return metricText(stage?.metrics, key);
}

function loadMesh(chunkId: string, stageId: string) {
  const key = `${chunkId}:${stageId}`;
  const cached = loads.get(key);
  if (cached) return cached;
  const pending = fetch(`/api/interpretation/lab/mesh?chunk=${encodeURIComponent(chunkId)}&stage=${encodeURIComponent(stageId)}`, { cache: "no-store" })
    .then(async (response) => {
      const type = response.headers.get("content-type") ?? "";
      if (type.includes("json")) {
        const body = await response.json() as { empty?: boolean; stub?: boolean; label?: string; anchor?: { x: number; y: number; z: number } | null; error?: string };
        if (!response.ok) return { status: "error", message: body.error || "The stage mesh could not be read." } as LoadState;
        if (body.empty) return { status: "empty" } as LoadState;
        if (body.stub) return { status: "stub", label: body.label || "Stub shape", anchor: body.anchor ?? null } as LoadState;
        return { status: "error", message: "The stage mesh response was empty." } as LoadState;
      }
      if (!response.ok) return { status: "error", message: "The stage mesh could not be read." } as LoadState;
      return { status: "mesh", parts: unpack(await response.arrayBuffer()) } as LoadState;
    })
    .catch((caught: unknown) => ({ status: "error", message: caught instanceof Error ? caught.message : "The stage mesh could not be read." }) as LoadState);
  pending.then((result) => {
    if (result.status === "error") loads.delete(key);
  });
  loads.set(key, pending);
  return pending;
}

function loadSkinGhost(chunkId: string) {
  const key = `${chunkId}:skin-ghost`;
  const cached = loads.get(key);
  if (cached) return cached;
  const pending = fetch(`/api/interpretation/lab/mesh?chunk=${encodeURIComponent(chunkId)}&skin=ghost`, { cache: "no-store" })
    .then(async (response) => {
      const type = response.headers.get("content-type") ?? "";
      if (type.includes("json")) {
        const body = await response.json() as { empty?: boolean; error?: string };
        if (!response.ok || body.empty) return { status: "empty" } as LoadState;
        return { status: "error", message: body.error || "The skin mesh could not be read." } as LoadState;
      }
      if (!response.ok) return { status: "error", message: "The skin mesh could not be read." } as LoadState;
      return { status: "mesh", parts: unpack(await response.arrayBuffer()) } as LoadState;
    })
    .catch(() => ({ status: "error", message: "The skin mesh could not be read." }) as LoadState);
  pending.then((result) => {
    if (result.status === "error") loads.delete(key);
  });
  loads.set(key, pending);
  return pending;
}

function chunkTitle(id: string, index: number) {
  const match = /^chunk-(\d+)$/i.exec(id);
  return match ? `Chunk ${Number(match[1])}` : `Chunk ${index + 1}`;
}

/** Live slots are chunk-1, chunk-2, and chunk-3. Ids containing "legacy" are archived copies. */
function isListedChunk(chunk: ChunkRecord) {
  return !/legacy/i.test(chunk.id);
}

function lastBuilt(chunk: ChunkRecord) {
  for (let index = chunk.stages.length - 1; index >= 0; index -= 1) {
    if (chunk.stages[index].mesh) return chunk.stages[index];
  }
  return null;
}

function StageCanvas({ parts, dashed, ghost, gaze, grid, skinParts, skinMode }: { parts: ViewPart[] | null; dashed: boolean; ghost: ViewPart[] | null; gaze: "axo" | "top"; grid: boolean; skinParts: ViewPart[] | null; skinMode: SkinMode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<ChunkViewport | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const view = new ChunkViewport(canvas, { heightFill: 0.8, widthFill: 0.8, clearAlpha: 0 });
    viewRef.current = view;
    const observer = new ResizeObserver(() => view.resize());
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      view.dispose();
      viewRef.current = null;
    };
  }, []);
  useEffect(() => {
    viewRef.current?.setSolid(parts, dashed);
  }, [parts, dashed]);
  useEffect(() => {
    viewRef.current?.setGhost(ghost, Boolean(ghost && ghost.length > 0));
  }, [ghost]);
  useEffect(() => {
    viewRef.current?.setGaze(gaze);
  }, [gaze]);
  useEffect(() => {
    viewRef.current?.setGrid(grid);
  }, [grid]);
  useEffect(() => {
    viewRef.current?.holdFrame(parts);
  }, [parts]);
  useEffect(() => {
    viewRef.current?.setSkin(skinParts, skinMode);
  }, [skinParts, skinMode]);
  return <canvas ref={canvasRef} className={styles.canvas} aria-label="Selected chunk" />;
}

function MeshStill({ parts }: { parts: ViewPart[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const view = new ChunkViewport(canvas, { interactive: false, heightFill: 0.82, widthFill: 0.82, clearAlpha: 0 });
    view.setSolid(parts, false);
    view.holdFrame(parts);
    const observer = new ResizeObserver(() => view.resize());
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      view.dispose();
    };
  }, [parts]);
  return <canvas ref={canvasRef} className={styles.still} aria-hidden="true" />;
}

export function ChunkLab() {
  const router = useRouter();
  const search = useSearchParams();
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [catalogueError, setCatalogueError] = useState<string | null>(null);
  const [chunkId, setChunkId] = useState<string | null>(null);
  const [stageIndex, setStageIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [showGhost, setShowGhost] = useState(false);
  const [gaze, setGaze] = useState<"axo" | "top">("axo");
  const [grid, setGrid] = useState(true);
  const [skinHold, setSkinHold] = useState<SkinMode | null>(null);
  const [loaded, setLoaded] = useState<Record<string, LoadState>>({});
  const [pendingWarnings, setPendingWarnings] = useState<string[] | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/interpretation/lab", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as Catalogue;
        if (!response.ok) throw new Error(body.error || "The chunk catalogue could not be read.");
        if (live) {
          setCatalogue(body);
          setChunkId((current) => current ?? body.chunks[0]?.id ?? null);
        }
      })
      .catch((caught: unknown) => {
        if (live) setCatalogueError(caught instanceof Error ? caught.message : "The chunk catalogue could not be read.");
      });
    return () => {
      live = false;
    };
  }, []);

  const chunk = catalogue?.chunks.find((item) => item.id === chunkId) ?? null;
  const stage = chunk?.stages[stageIndex] ?? null;
  const clusterStage = chunk?.stages.find((item) => item.id === "clusters") ?? null;

  useEffect(() => {
    if (!catalogue) return;
    let live = true;
    const jobs: { chunkId: string; stageId: string }[] = [];
    const seen = new Set<string>();
    for (const item of catalogue.chunks) {
      if (!isListedChunk(item)) continue;
      const preview = lastBuilt(item);
      const stages = item.id === chunkId ? item.stages : preview ? [preview] : [];
      for (const itemStage of stages) {
        if (!itemStage.mesh) continue;
        const key = `${item.id}:${itemStage.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        jobs.push({ chunkId: item.id, stageId: itemStage.id });
      }
    }
    for (const job of jobs) {
      const key = `${job.chunkId}:${job.stageId}`;
      setLoaded((current) => current[key] ? current : { ...current, [key]: { status: "loading" } });
      void loadMesh(job.chunkId, job.stageId).then((result) => {
        if (live) setLoaded((current) => ({ ...current, [key]: result }));
      });
    }
    return () => {
      live = false;
    };
  }, [catalogue, chunkId]);

  useEffect(() => {
    if (!chunk?.skinGhost) return;
    let live = true;
    const key = `${chunk.id}:skin-ghost`;
    setLoaded((current) => current[key] ? current : { ...current, [key]: { status: "loading" } });
    void loadSkinGhost(chunk.id).then((result) => {
      if (live) setLoaded((current) => ({ ...current, [key]: result }));
    });
    return () => {
      live = false;
    };
  }, [chunk?.id, chunk?.skinGhost]);

  useEffect(() => {
    setSkinHold(null);
    setShowGhost(stage?.id === "clusters");
  }, [chunkId, stage?.id]);

  useEffect(() => {
    setStageIndex(0);
    setPlaying(false);
    setPendingWarnings(null);
    setSkinHold(null);
  }, [chunkId]);

  useEffect(() => {
    if (!playing || !chunk) return;
    const timer = window.setInterval(() => {
      setStageIndex((current) => {
        if (current >= chunk.stages.length - 1) {
          setPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, 1600);
    return () => window.clearInterval(timer);
  }, [playing, chunk]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      setPlaying(false);
      setStageIndex((current) => {
        const count = chunk?.stages.length ?? 0;
        if (event.key === "ArrowLeft") return Math.max(0, current - 1);
        return Math.min(Math.max(0, count - 1), current + 1);
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chunk]);

  const stageLoad = chunk && stage ? loaded[`${chunk.id}:${stage.id}`] : undefined;
  const clusterLoad = chunk && clusterStage?.mesh ? loaded[`${chunk.id}:${clusterStage.id}`] : undefined;
  const solidParts = useMemo(() => {
    if (!stageLoad) return null;
    if (stageLoad.status === "mesh") return stageLoad.parts;
    if (stageLoad.status === "stub") return [stubBox(stageLoad.anchor)];
    return null;
  }, [stageLoad]);
  const ghostParts = useMemo(() => {
    if (!showGhost || !chunk || !stage || stage.id === "clusters" || !clusterStage?.mesh) return null;
    if (!clusterLoad) return null;
    if (clusterLoad.status === "mesh") return clusterLoad.parts;
    if (clusterLoad.status === "stub") return [stubBox(clusterLoad.anchor)];
    return null;
  }, [showGhost, chunk, stage, clusterStage, clusterLoad]);
  const built = chunk ? lastBuilt(chunk) : null;
  const builtLoad = chunk && built ? loaded[`${chunk.id}:${built.id}`] : undefined;
  const canSend = builtLoad?.status === "mesh";

  function goToSlicer() {
    if (!chunk || !built) return;
    const params = new URLSearchParams();
    params.set("model", `chunk:${chunk.id}`);
    if (search.get("wall") === "1") params.set("wall", "1");
    if (search.get("frame") === "1") params.set("frame", "1");
    router.push(`/lab/slicing?${params.toString()}`);
  }

  function requestSend() {
    if (!built || !catalogue || !canSend) return;
    const warnings = sendWarnings(built, catalogue.boundary);
    if (warnings.length > 0) {
      setPendingWarnings(warnings);
      return;
    }
    goToSlicer();
  }

  const notice = !chunk
    ? (catalogueError || "Reading the chunk catalogue")
    : !stage?.mesh
      ? "Not built yet"
      : stageLoad?.status === "loading" || !stageLoad
        ? "Reading the stage mesh"
        : stageLoad.status === "stub"
          ? stageLoad.label
          : stageLoad.status === "error"
            ? stageLoad.message
            : null;

  const ghostToggle = Boolean(stage && stage.id !== "clusters" && clusterStage?.mesh);
  const skinMode = skinHold ?? stage?.skin ?? "off";
  const shellLoad = chunk ? loaded[`${chunk.id}:enclosure`] : undefined;
  const skinGhostLoad = chunk ? loaded[`${chunk.id}:skin-ghost`] : undefined;
  const skinParts = skinMode === "shell"
    ? shellLoad?.status === "mesh" ? shellLoad.parts : null
    : skinMode === "ghost"
      ? skinGhostLoad?.status === "mesh" ? skinGhostLoad.parts : null
      : null;
  const shownSkin: SkinMode = skinParts ? skinMode : "off";
  const skinLabel = skinMode === "shell" ? "Shell" : skinMode === "ghost" ? "Ghost" : "Off";
  function cycleSkin() {
    const order: SkinMode[] = ["off", "ghost", "shell"];
    const next = order[(order.indexOf(skinMode) + 1) % order.length];
    setSkinHold(next);
  }
  const boundaryText = viewportBoundary(stage?.boundary ?? catalogue?.boundary);
  const listed = (catalogue?.chunks ?? []).filter(isListedChunk).slice(0, 3);
  const stale = Boolean(stage && catalogue && stageIsStale(stage, catalogue.boundary));
  const fieldRows = PANEL_FIELDS.flatMap(([key, label]) => {
    const value = fieldText(key, stage, chunk?.rooms ?? [], chunk?.stages ?? []);
    if (!value.trim() || value === "—") return [];
    return [{ key, label, value }];
  });
  const roomLine = chunk?.rooms.join(" · ") ?? "";

  return (
    <main className={styles.lab} data-chunk-lab="true" data-selected-chunk={chunk?.id ?? ""} data-stage={stage?.id ?? ""} data-send-ready={canSend ? "true" : "false"}>
      <div className={styles.columns}>
      <div className={styles.previews}>
        {listed.map((item, index) => {
          const preview = lastBuilt(item);
          const previewLoad = preview ? loaded[`${item.id}:${preview.id}`] : undefined;
          const previewParts = previewLoad?.status === "mesh" ? previewLoad.parts : null;
          const rooms = item.rooms.join(" · ");
          const types = typologyLine(item.rooms);
          return (
            <button key={item.id} type="button" className={styles.card} data-selected={item.id === chunk?.id ? "true" : "false"} aria-pressed={item.id === chunk?.id} onClick={() => setChunkId(item.id)}>
              <span className={styles.frameSizer}>
                <span className={styles.stack}>
                  <span className={styles.frame} data-empty={previewParts ? "false" : "true"}>
                    <span className={styles.cardName}>{chunkTitle(item.id, index)}</span>
                    {previewParts ? <MeshStill parts={previewParts} /> : null}
                  </span>
                  {types ? <span className={styles.cardRooms} title={rooms}>{types}</span> : preview ? null : <span className={styles.unbuilt}>Not built yet</span>}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <section className={styles.stage} aria-label="Selected chunk">
        <div className={styles.viewport}>
          {chunk ? <StageCanvas key={chunk.id} parts={solidParts} dashed={stageLoad?.status === "stub"} ghost={ghostParts} gaze={gaze} grid={grid} skinParts={skinParts} skinMode={shownSkin} /> : null}
          {chunk && stage ? (
            <div className={styles.hud}>
              <div className={styles.chunkHeading}>
                <p className={styles.chunkName}>{chunkTitle(chunk.id, Math.max(0, listed.findIndex((item) => item.id === chunk.id)))}</p>
                {roomLine ? <p className={styles.chunkRooms} title={roomLine}>{roomLine}</p> : null}
              </div>
              <div className={styles.hudRight}>
                <p className={styles.stageName}>Stage {stageIndex + 1} of {chunk.stages.length}: {stage.label}</p>
                {ghostToggle ? (
                  <label className={styles.legend}>
                    <input type="checkbox" checked={showGhost} onChange={(event) => setShowGhost(event.target.checked)} />
                    <span>Original clusters</span>
                  </label>
                ) : null}
              </div>
            </div>
          ) : null}
          {notice ? <p className={styles.notice} data-empty={!stage?.mesh ? "true" : "false"} data-stub={stageLoad?.status === "stub" ? "true" : "false"}>{notice}</p> : null}
          <div className={styles.gazes} role="group" aria-label="View">
            <button type="button" className={styles.gaze} data-current={gaze === "top" ? "true" : "false"} aria-pressed={gaze === "top"} onClick={() => setGaze("top")}>Top</button>
            <button type="button" className={styles.gaze} data-current={gaze === "axo" ? "true" : "false"} aria-pressed={gaze === "axo"} onClick={() => setGaze("axo")}>Axo</button>
            <button type="button" className={styles.gaze} data-skin={skinMode} onClick={cycleSkin}>Skin {skinLabel}</button>
            <button type="button" className={styles.gaze} data-current={grid ? "true" : "false"} aria-pressed={grid} onClick={() => setGrid((current) => !current)}>Grid</button>
          </div>
          {gaze === "top" && grid ? (
            <p className={styles.scaleBar}>
              <i />
              <span>50 ft</span>
            </p>
          ) : null}
          {boundaryText ? <p className={styles.boundary} data-boundary={boundaryText}>{boundaryText}</p> : null}
        </div>
        <div className={styles.timeline}>
          <button type="button" className={styles.arrow} aria-label="Previous stage" disabled={!chunk || stageIndex <= 0} onClick={() => { setPlaying(false); setStageIndex((current) => Math.max(0, current - 1)); }}><span className={styles.chevron} data-dir="prev" /></button>
          <button type="button" className={styles.play} aria-pressed={playing} disabled={!chunk} onClick={() => setPlaying((current) => !current)}>{playing ? "Pause" : "Play"}</button>
          <StageTimeline
            stages={(chunk?.stages ?? []).map((item) => ({
              label: item.label,
              stale: catalogue ? stageIsStale(item, catalogue.boundary) : false,
            }))}
            active={stageIndex}
            playing={playing}
            onSelect={(index) => { setPlaying(false); setStageIndex(index); }}
          />
          <button type="button" className={styles.arrow} aria-label="Next stage" disabled={!chunk || stageIndex >= (chunk?.stages.length ?? 1) - 1} onClick={() => { setPlaying(false); setStageIndex((current) => Math.min((chunk?.stages.length ?? 1) - 1, current + 1)); }}><span className={styles.chevron} data-dir="next" /></button>
        </div>
      </section>
      <aside className={styles.info} aria-label="Architectural information">
        <div className={styles.infoHead}>
          <h1 className={styles.infoTitle}>Architectural information</h1>
          <div className={styles.keyPlanBox}>
            <Plan className={styles.keyPlan} site={catalogue?.site ?? []} zones={chunk?.zones ?? []} />
          </div>
        </div>
        <dl className={styles.fields}>
          {fieldRows.map((row) => (
            <div key={row.key} data-block={row.key === "partOfBuilding" ? "true" : "false"}>
              <dt>{row.label}</dt>
              <dd title={row.key === "partOfBuilding" && roomLine ? roomLine : row.value}>{row.value}</dd>
            </div>
          ))}
        </dl>
        <div className={styles.change}>
          <p className={styles.changeTitle}>What changed in this stage</p>
          <p className={styles.changeBody}>{stage?.caption || ""}</p>
          {stale ? <p className={styles.staleNote}>Stale against the current boundary. The stored mesh is kept.</p> : null}
        </div>
        <div className={styles.infoFoot}>
          {pendingWarnings ? (
            <div className={styles.confirm} role="dialog" aria-label="Send to slicer">
              {pendingWarnings.map((warning) => <p key={warning}>{warning}</p>)}
              <div className={styles.confirmActions}>
                <button type="button" onClick={() => setPendingWarnings(null)}>Stay</button>
                <button type="button" onClick={() => { setPendingWarnings(null); goToSlicer(); }}>Continue anyway</button>
              </div>
            </div>
          ) : (
            <button type="button" className={styles.send} disabled={!canSend} onClick={requestSend}>Send to slicer</button>
          )}
        </div>
      </aside>
      </div>
    </main>
  );
}
