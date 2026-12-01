"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { findArchetype, findTypology, groupsForArchetype } from "@/lib/catalog";
import { ratingLabel } from "@/lib/physarum";
import { windSummary } from "@/lib/skill5/wind";
import { WindRose } from "@/components/site/wind-rose";
import { ClusterView, type ViewArchetype } from "@/components/clustering/cluster-view";
import type { ClusterRecord } from "@/lib/skill6/contract";
import { drawPlacedMeshes } from "@/lib/skill4/draw-placed";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { bindPresentationInterval, playClock, playDelta, playSeconds } from "@/components/demo-workflow/explain-clock";
import styles from "@/components/demo-workflow/process-overview.module.css";

const VOID = findArchetype(findTypology("lobby"), "vertical-void");
const FORMAL = groupsForArchetype("lobby", VOID, VOID.ratings).find((group) => group.id === "formal");

const SIM_FRAMES = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 16, 18, 19, 21, 22, 23, 27, 29, 30, 31, 32, 33, 35, 37, 39, 40];

const YEAR = windSummary("year", 0, "all");

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function TypologyPlate() {
  const group = FORMAL;
  const [step, setStep] = useState(0);
  const [drag, setDrag] = useState(0);
  const count = group?.criteria.length ?? 0;

  useEffect(() => {
    if (!group) return;
    if (reducedMotion()) {
      setStep(count);
      setDrag(1);
      return;
    }
    let frame = 0;
    let index = 0;
    let elapsed = 0;
    const stamp = { last: performance.now() };
    const tick = (now: number) => {
      elapsed += playDelta(now, stamp);
      if (index >= count) {
        if (elapsed > 1600) {
          index = 0;
          elapsed = 0;
          setStep(0);
          setDrag(0);
        }
      } else {
        const next = Math.min(1, elapsed / 900);
        setStep(index);
        setDrag(next);
        if (next >= 1) {
          index += 1;
          elapsed = 0;
          setStep(index);
          setDrag(0);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [count, group]);

  if (!group) return null;
  const done = step >= count;
  return (
    <div className={styles.plate} aria-label="Formal criteria. Three ratings, then the descriptor.">
      <p>{group.title}</p>
      <ul>
        {group.criteria.map((criterion, index) => {
          const progress = index < step ? 1 : index > step ? 0 : drag;
          const share = (criterion.rating / 2) * progress * 100;
          const label = progress > 0.08 ? ratingLabel(Math.round(criterion.rating * progress) as 0 | 1 | 2) : "";
          return (
            <li key={criterion.id} style={{ "--share": `${share}%` } as CSSProperties}>
              <span>{criterion.label}</span>
              <em>{label}</em>
              <i aria-hidden="true"><b /></i>
            </li>
          );
        })}
      </ul>
      <strong data-shown={done ? "" : undefined}>{group.descriptor}</strong>
    </div>
  );
}

function FramePlate({ frames, label, mark }: { frames: readonly string[]; label: string; mark?: string }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (frames.length < 2 || reducedMotion()) return;
    return bindPresentationInterval(140, () => setIndex((value) => (value + 1) % frames.length));
  }, [frames.length]);
  const src = frames[index] ?? frames[0];
  if (!src) return null;
  return (
    <div className={styles.plate} data-mark={mark} aria-label={label}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" draggable={false} />
    </div>
  );
}

type Score = { formal: number; spatial: number; atmospheric: number; pareto: boolean };

function project(formal: number, spatial: number, atmospheric: number, yaw: number) {
  const pitch = 0.42;
  const zoom = 1.55;
  const open = (value: number) => Math.min(1, Math.max(0, (value - 0.55) / 0.45));
  formal = open(formal);
  spatial = open(spatial);
  atmospheric = open(atmospheric);
  const px = formal - 0.5;
  const py = spatial - 0.5;
  const pz = atmospheric - 0.5;
  const rx = px * Math.cos(yaw) + pz * Math.sin(yaw);
  const rz = -px * Math.sin(yaw) + pz * Math.cos(yaw);
  const ry = py * Math.cos(pitch) - rz * Math.sin(pitch);
  const depth = py * Math.sin(pitch) + rz * Math.cos(pitch);
  const perspective = 1 / (2.05 - depth * 0.55);
  const spread = 78 * zoom;
  return { x: 50 + rx * spread * perspective, y: 50 - ry * spread * perspective, depth };
}

function ParetoPlate() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scores = useRef<Score[]>([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let alive = true;
    let frame = 0;
    const started = performance.now();
    const clock = playClock();
    void fetch("/demo/skill2/catalog.json")
      .then((response) => (response.ok ? response.json() as Promise<{ archetypes: { archetypeId: string; candidates: Score[] }[] }> : null))
      .then((catalog) => {
        const archetype = catalog?.archetypes.find((item) => item.archetypeId === "vertical-void");
        if (!alive || !archetype) return;
        scores.current = archetype.candidates.map((candidate) => ({
          formal: candidate.formal,
          spatial: candidate.spatial,
          atmospheric: candidate.atmospheric,
          pareto: Boolean(candidate.pareto),
        }));
      })
      .catch(() => undefined);

    const draw = (now: number) => {
      if (!alive) return;
      const parent = canvas.parentElement;
      const width = Math.max(1, parent?.clientWidth ?? 1);
      const height = Math.max(1, parent?.clientHeight ?? 1);
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const yaw = reducedMotion() ? -0.62 : -0.62 + playSeconds(now, started, clock, canvas) / 4.2;
      const points = scores.current
        .map((score) => ({ ...project(score.formal, score.spatial, score.atmospheric, yaw), pareto: score.pareto }))
        .sort((a, b) => a.depth - b.depth);
      const sx = width / 100;
      const sy = height / 100;
      for (const point of points) {
        ctx.fillStyle = point.pareto ? "#49d7de" : "rgba(242,242,238,0.45)";
        ctx.beginPath();
        ctx.arc(point.x * sx, point.y * sy, point.pareto ? 2.2 : 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div className={styles.plate} aria-label="Vertical Void optimization. Formal, Spatial, and Atmospheric.">
      <canvas ref={canvasRef} />
    </div>
  );
}

function VerticalPlate() {
  return (
    <div className={styles.plate} data-cross="" aria-label="Stacked plates becoming the solid geometry.">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/demo/overview/vertical-stack.webp" alt="" draggable={false} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/demo/overview/vertical-form-plain.webp" alt="" draggable={false} data-form="" />
    </div>
  );
}

function ClusterPlate() {
  const [record, setRecord] = useState<{ cluster: ClusterRecord; archetypes: ViewArchetype[] } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/clustering/catalog?collection=clustering-overnight-v1", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() as Promise<{ archetypes: ViewArchetype[]; clusters: ClusterRecord[] }> : null))
      .then((body) => {
        const cluster = body?.clusters.find((item) => item.search?.engine === "graph-based" && item.search.organization === "compact" && item.tiles.length === 4)
          ?? body?.clusters.find((item) => item.tiles.length === 4)
          ?? null;
        if (cluster && body) setRecord({ cluster, archetypes: body.archetypes });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  if (!record) return <div className={styles.plate} />;
  return (
    <div className={styles.plate} aria-label="Initial cluster of four tiles.">
      <ClusterView
        tiles={record.cluster.tiles}
        archetypes={record.archetypes}
        selectedId={null}
        interactive={false}
        ink="white"
        presentation
        ground={false}
      />
    </div>
  );
}

function unpack(value: { triangles: number; positions: string; normals: string; indices: string }): IsoMesh | null {
  if (value.triangles < 1) return null;
  const bytes = (encoded: string) => {
    const binary = atob(encoded);
    const raw = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) raw[index] = binary.charCodeAt(index);
    return raw.buffer;
  };
  return {
    triangles: value.triangles,
    positions: new Float32Array(bytes(value.positions)),
    normals: new Float32Array(bytes(value.normals)),
    indices: new Uint32Array(bytes(value.indices)),
  };
}

function HybridPlate() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mesh = useRef<IsoMesh | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let alive = true;
    let frame = 0;
    const started = performance.now();
    const clock = playClock();
    void fetch("/api/skill4/final-clusters?pair=lobby-lobby&id=lobby-lobby:3")
      .then((response) => (response.ok ? response.json() as Promise<{ mesh?: { triangles: number; positions: string; normals: string; indices: string } }> : null))
      .then((body) => {
        if (!alive || !body?.mesh) return;
        mesh.current = unpack(body.mesh);
      })
      .catch(() => undefined);

    let last = 0;
    const draw = (now: number) => {
      if (!alive) return;
      frame = requestAnimationFrame(draw);
      if (now - last < 90) return;
      last = now;
      const parent = canvas.parentElement;
      const film = mesh.current;
      if (!parent || !film || parent.clientWidth < 2 || parent.clientHeight < 2) return;
      const turn = reducedMotion() ? 0.85 : (playSeconds(now, started, clock, canvas) / 14) % 1;
      drawPlacedMeshes(canvas, [{
        id: "lobby-lobby:3",
        mesh: film,
        translate: { x: 0, y: 0, z: 0 },
        selected: false,
        color: [0.95, 0.95, 0.93],
        plain: true,
      }], 0.55 + turn * Math.PI * 2, -0.85, 80, false, 4.4, false, 0.8, undefined, true, true);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div className={styles.plate} aria-label="Hybrid cluster of three tiles, shrink-wrapped.">
      <canvas ref={canvasRef} />
    </div>
  );
}

function WindPlate() {
  const [grow, setGrow] = useState(0);
  useEffect(() => {
    if (reducedMotion()) {
      setGrow(1);
      return;
    }
    let frame = 0;
    const started = performance.now();
    const clock = playClock();
    const tick = (now: number) => {
      const cycle = ((playSeconds(now, started, clock) * 1000) % 5200) / 5200;
      setGrow(cycle < 0.72 ? cycle / 0.72 : 1);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  const moving = Math.max(1, YEAR.sectors.reduce((sum, sector) => sum + sector.hours, 0));
  const sectors = YEAR.sectors.map((sector) => ({ ...sector, hours: sector.hours * grow }));
  const speeds = YEAR.sectors.map((sector) => sector.meanSpeed).filter((speed) => speed > 0);
  const slow = speeds.length ? Math.min(...speeds) : 0;
  const fast = speeds.length ? Math.max(...speeds) : 1;
  return (
    <div className={styles.plate} aria-label="Site wind. Sixteen directions for the composite Miami year.">
      <WindRose
        sectors={sectors}
        movingHours={moving}
        prevailingIndex={YEAR.prevailing?.index ?? null}
        slow={slow}
        fast={fast}
      />
    </div>
  );
}

const SIM = SIM_FRAMES.map((index) => `/assets/skill0/study-sim/${String(index).padStart(2, "0")}.png`);

/** One overview graphic, filling the slot under its step. */
export function OverviewGraphic({ id }: { id: string }) {
  if (id === "typology") return <TypologyPlate />;
  if (id === "organism") return <FramePlate frames={["/assets/skill0/physarum-growth.gif"]} label="Physarum polycephalum expanding." mark="organism" />;
  if (id === "generation") return <FramePlate frames={SIM} label="Physarum generation." />;
  if (id === "pareto") return <ParetoPlate />;
  if (id === "vertical") return <VerticalPlate />;
  if (id === "cluster") return <ClusterPlate />;
  if (id === "hybrid") return <HybridPlate />;
  if (id === "wind") return <WindPlate />;
  return null;
}
