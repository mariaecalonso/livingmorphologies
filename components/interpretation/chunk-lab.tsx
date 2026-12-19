"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { sendWarnings, stageIsStale } from "@/lib/interpretation/lab/boundary-staleness";
import { type BoundaryStamp, type ChunkCatalogue, type ChunkRecord, type StageRecord } from "@/lib/interpretation/lab/types";
import { ChunkViewport, stubBox, type ViewPart } from "./chunk-viewport";
import { ChunkInfoPanel } from "./chunk-info-panel";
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
  if (boundary.status === "stand-in") return "Stand-in envelope v1. The recovered Enclosure is a separate model.";
  return boundary.version;
}

function loadMesh(chunkId: string, stageId: string) {
  const key = `${chunkId}:${stageId}`;
  const cached = loads.get(key);
  if (cached) return cached;
  const pending = fetch(`/api/interpretation/lab/mesh?chunk=${encodeURIComponent(chunkId)}&stage=${encodeURIComponent(stageId)}`, { cache: "force-cache" })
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

function chunkTitle(id: string, index: number) {
  const match = /^chunk-(\d+)$/i.exec(id);
  return match ? `Chunk ${Number(match[1])}` : `Chunk ${index + 1}`;
}

/** Live slots are chunk-1, chunk-2, and chunk-3. Ids containing "legacy" are archived copies. */
function isListedChunk(chunk: ChunkRecord) {
  return !/legacy/i.test(chunk.id);
}

function lastBuilt(chunk: ChunkRecord) {
  const shown = displayStages(chunk.stages);
  for (let index = shown.length - 1; index >= 0; index -= 1) {
    if (shown[index].mesh) return shown[index];
  }
  return null;
}

/** Shown order. Enclosure stays in the catalogue and is not a lab stage. */
const DISPLAY_ORDER = ["clusters", "smooth", "connect", "floor", "fit", "openings", "glass", "complete"] as const;

function displaySlot(stage: StageRecord) {
  const id = stage.id.trim().toLowerCase();
  const label = stage.label.trim().toLowerCase();
  const byId = DISPLAY_ORDER.findIndex((name) => name === id);
  if (byId >= 0) return byId;
  return DISPLAY_ORDER.findIndex((name) => label === name || label.startsWith(`${name} `));
}

function displayStages(stages: readonly StageRecord[]) {
  const known: StageRecord[][] = DISPLAY_ORDER.map(() => []);
  for (const stage of stages) {
    const slot = displaySlot(stage);
    if (slot >= 0) known[slot].push(stage);
  }
  return known.flat();
}

function StageCanvas({ parts, dashed, ghost, gaze, grid, skinParts, skinMode, pullBack, frameParts, glassParts }: { parts: ViewPart[] | null; dashed: boolean; ghost: ViewPart[] | null; gaze: "axo" | "top"; grid: boolean; skinParts: ViewPart[] | null; skinMode: "shell" | "off"; pullBack?: boolean; frameParts?: ViewPart[] | null; glassParts?: ViewPart[] | null }) {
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
    const framed = frameParts && frameParts.length > 0 ? frameParts : parts;
    const withGlass = glassParts && glassParts.length > 0 ? [...(framed ?? []), ...glassParts] : framed;
    const frame = pullBack && skinParts && skinParts.length > 0 ? [...(parts ?? []), ...skinParts] : withGlass;
    viewRef.current?.holdFrame(frame && frame.length > 0 ? frame : null, pullBack ? 1.12 : 1);
  }, [parts, skinParts, pullBack, frameParts, glassParts]);
  useEffect(() => {
    viewRef.current?.setGlass(glassParts ?? null);
  }, [glassParts]);
  useEffect(() => {
    viewRef.current?.setSkin(skinParts, skinMode, Boolean(pullBack));
  }, [skinParts, skinMode, pullBack]);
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
  const labRef = useRef<HTMLElement>(null);
  const meshReadyRef = useRef(false);
  const nextReadyRef = useRef(true);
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
  const [loaded, setLoaded] = useState<Record<string, LoadState>>({});
  const [pendingWarnings, setPendingWarnings] = useState<string[] | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/interpretation/lab", { cache: "force-cache" })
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
  const stages = useMemo(() => (chunk ? displayStages(chunk.stages) : []), [chunk]);
  const stage = stages[stageIndex] ?? null;
  const clusterStage = chunk?.stages.find((item) => item.id === "clusters") ?? null;
  const onLastStage = stages.length > 0 && stageIndex === stages.length - 1;

  useEffect(() => {
    if (!catalogue) return;
    let live = true;
    const jobs: { chunkId: string; stageId: string }[] = [];
    const seen = new Set<string>();
    for (const item of catalogue.chunks) {
      if (!isListedChunk(item)) continue;
      const preview = lastBuilt(item);
      const stages = item.id === chunkId ? displayStages(item.stages) : preview ? [preview] : [];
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
    setShowGhost(stage?.id === "clusters");
  }, [chunkId, stage?.id]);

  useEffect(() => {
    setStageIndex(0);
    setPlaying(false);
    setPendingWarnings(null);
  }, [chunkId]);

  useEffect(() => {
    if (!playing || stages.length === 0) return;
    const count = stages.length;
    const timer = window.setInterval(() => {
      const inChapter = Boolean(labRef.current?.closest("[data-part='interpretation-lab']"));
      if (inChapter && (!meshReadyRef.current || !nextReadyRef.current)) return;
      setStageIndex((current) => {
        if (current >= count - 1) {
          setPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, 1600);
    return () => window.clearInterval(timer);
  }, [playing, stages.length]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (event.key === " " || event.key === "Spacebar") {
        event.preventDefault();
        setPlaying((current) => !current);
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      setPlaying(false);
      setStageIndex((current) => {
        const count = stages.length;
        if (event.key === "ArrowLeft") return Math.max(0, current - 1);
        return Math.min(Math.max(0, count - 1), current + 1);
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stages.length]);

  const stageLoad = chunk && stage ? loaded[`${chunk.id}:${stage.id}`] : undefined;
  const meshReady = !stage?.mesh || stageLoad?.status === "mesh" || stageLoad?.status === "stub" || stageLoad?.status === "error";
  const nextStage = stages[stageIndex + 1];
  const nextLoad = chunk && nextStage ? loaded[`${chunk.id}:${nextStage.id}`] : undefined;
  const nextReady = !nextStage?.mesh || nextLoad?.status === "mesh" || nextLoad?.status === "stub" || nextLoad?.status === "error";
  meshReadyRef.current = meshReady;
  nextReadyRef.current = nextReady;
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

  const clustersStage = stage?.id === "clusters";
  const ghostToggle = Boolean(stage && !clustersStage && clusterStage?.mesh);
  const boundaryText = viewportBoundary(stage?.boundary ?? catalogue?.boundary);
  const listed = (catalogue?.chunks ?? []).filter(isListedChunk).slice(0, 3);
  const roomLine = chunk?.rooms.join(" · ") ?? "";

  return (
    <main ref={labRef} className={styles.lab} data-chunk-lab="true" data-selected-chunk={chunk?.id ?? ""} data-stage={stage?.id ?? ""} data-stage-index={chunk ? String(stageIndex) : ""} data-stage-count={String(stages.length)} data-mesh-ready={meshReady ? "true" : "false"} data-send-ready={onLastStage && canSend ? "true" : "false"}>
      <div className={styles.columns}>
      <div className={styles.previews}>
        {listed.map((item, index) => {
          const preview = lastBuilt(item);
          const previewLoad = preview ? loaded[`${item.id}:${preview.id}`] : undefined;
          const previewParts = previewLoad?.status === "mesh" ? previewLoad.parts : null;
          const rooms = item.rooms.join(" · ");
          const types = typologyLine(item.rooms);
          return (
            <button key={item.id} type="button" className={styles.card} data-chunk-id={item.id} data-selected={item.id === chunk?.id ? "true" : "false"} aria-pressed={item.id === chunk?.id} onClick={() => setChunkId(item.id)}>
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
          {chunk ? <StageCanvas key={chunk.id} parts={solidParts} dashed={stageLoad?.status === "stub"} ghost={ghostParts} gaze={gaze} grid={grid} skinParts={null} skinMode="off" pullBack={false} frameParts={null} glassParts={null} /> : null}
          {chunk && stage ? (
            <div className={styles.hud}>
              <div className={styles.chunkHeading}>
                <p className={styles.chunkName}>{chunkTitle(chunk.id, Math.max(0, listed.findIndex((item) => item.id === chunk.id)))}</p>
                {roomLine ? <p className={styles.chunkRooms} title={roomLine}>{roomLine}</p> : null}
              </div>
              <div className={styles.hudRight}>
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
            stages={stages.map((item) => ({
              label: item.label,
              stale: catalogue ? stageIsStale(item, catalogue.boundary) : false,
            }))}
            active={stageIndex}
            playing={playing}
            onSelect={(index) => { setPlaying(false); setStageIndex(index); }}
          />
          <button type="button" className={styles.arrow} aria-label="Next stage" disabled={!chunk || stageIndex >= stages.length - 1} onClick={() => { setPlaying(false); setStageIndex((current) => Math.min(stages.length - 1, current + 1)); }}><span className={styles.chevron} data-dir="next" /></button>
          <span className={styles.keyHint}>← → · Space</span>
        </div>
      </section>
      <aside className={styles.info} aria-label="Architectural information">
        <ChunkInfoPanel
          chunk={chunk}
          listed={listed}
        />
        <div className={styles.infoFoot}>
          {onLastStage && pendingWarnings ? (
            <div className={styles.confirm} role="dialog" aria-label="Send to slicer">
              {pendingWarnings.map((warning) => <p key={warning}>{warning}</p>)}
              <div className={styles.confirmActions}>
                <button type="button" onClick={() => setPendingWarnings(null)}>Stay</button>
                <button type="button" onClick={() => { setPendingWarnings(null); goToSlicer(); }}>Continue anyway</button>
              </div>
            </div>
          ) : onLastStage ? (
            <button type="button" className={styles.send} disabled={!canSend} onClick={requestSend}>Send to slicer (closed chunk)</button>
          ) : null}
        </div>
      </aside>
      </div>
    </main>
  );
}
