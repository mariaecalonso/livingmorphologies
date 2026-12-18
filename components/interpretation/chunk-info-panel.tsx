"use client";

import { useEffect, useState } from "react";
import type { ChunkRecord, StageRecord } from "@/lib/interpretation/lab/types";
import footprintsFile from "@/data/interpretation/lab/building-footprints.json";
import styles from "./chunk-lab.module.css";

const BUILDING_CLUSTERS = footprintsFile.clusters;

type Point = { x: number; z: number };
type Occupancy = {
  occupancyId: string;
  zoneId: string;
  transform: { x: number; z: number };
  source?: { modules?: { archetypeId?: string; candidateId?: number | null }[] };
};
type AssemblyZone = { id: string; points?: Point[] };
type Assembly = { occupancy?: Occupancy[]; zones?: AssemblyZone[]; connections?: unknown[] };
type RoomLocation = { roomId: string; zoneIds?: string[] };
type Score = { formal: number; spatial: number; atmospheric: number };

const STAGE_ORDER = ["clusters", "smooth", "connect", "floor", "fit", "openings", "glass", "complete"];

let assemblyTask: Promise<Assembly | null> | null = null;
let roomsTask: Promise<RoomLocation[] | null> | null = null;
let scoresTask: Promise<Map<string, Score> | null> | null = null;

function loadAssembly() {
  if (!assemblyTask) {
    assemblyTask = fetch("/api/site/selected-assembly", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return null;
        const body = await response.json() as { assembly?: Assembly | null };
        return body.assembly ?? null;
      })
      .catch(() => null);
  }
  return assemblyTask;
}

function loadRooms() {
  if (!roomsTask) {
    roomsTask = fetch("/api/interpretation/room-locations", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return null;
        const body = await response.json() as { rooms?: RoomLocation[] };
        return body.rooms ?? [];
      })
      .catch(() => null);
  }
  return roomsTask;
}

function loadScores() {
  if (!scoresTask) {
    scoresTask = fetch("/api/evolution", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return null;
        const body = await response.json() as { archetypes?: { archetypeId: string; candidates?: { id: number; formal: number; spatial: number; atmospheric: number }[] }[] };
        const index = new Map<string, Score>();
        for (const archetype of body.archetypes ?? []) {
          for (const candidate of archetype.candidates ?? []) {
            if (!Number.isFinite(candidate.formal) || !Number.isFinite(candidate.spatial) || !Number.isFinite(candidate.atmospheric)) continue;
            index.set(`${archetype.archetypeId}:${candidate.id}`, {
              formal: candidate.formal,
              spatial: candidate.spatial,
              atmospheric: candidate.atmospheric,
            });
          }
        }
        return index;
      })
      .catch(() => null);
  }
  return scoresTask;
}

function stageRank(stage: StageRecord | null) {
  if (!stage) return -1;
  const id = stage.id.trim().toLowerCase();
  const label = stage.label.trim().toLowerCase();
  const byId = STAGE_ORDER.indexOf(id);
  if (byId >= 0) return byId;
  return STAGE_ORDER.findIndex((name) => label === name || label.startsWith(`${name} `));
}

function slug(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function markRadius(points: Point[]) {
  let nearest = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const distance = Math.hypot(points[i].x - points[j].x, points[i].z - points[j].z);
      if (distance > 0.5) nearest = Math.min(nearest, distance);
    }
  }
  return Number.isFinite(nearest) ? nearest * 0.28 : 0;
}

function entranceCounts(value: string | number | boolean | undefined) {
  if (typeof value !== "string") return null;
  const passages = value.match(/(\d+)\s+passages/i);
  const windows = value.match(/(\d+)\s+windows/i);
  const niches = value.match(/(\d+)\s+niches/i);
  if (!passages && !windows && !niches) return null;
  return {
    passages: passages ? Number(passages[1]) : null,
    windows: windows ? Number(windows[1]) : null,
    niches: niches ? Number(niches[1]) : null,
  };
}

function meanScores(occupancy: Occupancy[], index: Map<string, Score>) {
  let formal = 0;
  let spatial = 0;
  let atmospheric = 0;
  let count = 0;
  for (const item of occupancy) {
    for (const module of item.source?.modules ?? []) {
      if (module.candidateId == null || !module.archetypeId) continue;
      const score = index.get(`${module.archetypeId}:${module.candidateId}`);
      if (!score) continue;
      formal += score.formal;
      spatial += score.spatial;
      atmospheric += score.atmospheric;
      count += 1;
    }
  }
  if (count === 0) return null;
  return { formal: formal / count, spatial: spatial / count, atmospheric: atmospheric / count };
}

const DNA_COPY = [
  { key: "formal", label: "Formal", angle: -90, line: "how ordered the geometry reads" },
  { key: "spatial", label: "Spatial", angle: 30, line: "how open and connected the rooms feel" },
  { key: "atmospheric", label: "Atmospheric", angle: 150, line: "how enclosed, soft and moody it feels" },
] as const;

function planPath(ring: number[][], map: (x: number, z: number) => { x: number; y: number }) {
  return `${ring.map((point, index) => {
    const placed = map(point[0] ?? 0, point[1] ?? 0);
    return `${index === 0 ? "M" : "L"}${placed.x.toFixed(1)} ${placed.y.toFixed(1)}`;
  }).join(" ")} Z`;
}

function Where({ chunk, listed, index, total }: { chunk: ChunkRecord; listed: ChunkRecord[]; index: number; total: number }) {
  const inChunk = new Set(chunk.clusterIds);
  const inAny = new Set(listed.flatMap((item) => item.clusterIds));
  const tierOf = (id: string) => (inChunk.has(id) ? 2 : inAny.has(id) ? 1 : 0);
  const drawn = [...BUILDING_CLUSTERS].sort((a, b) => tierOf(a.id) - tierOf(b.id));
  if (drawn.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const item of drawn) {
    for (const point of item.ring) {
      const x = point[0] ?? 0;
      const z = point[1] ?? 0;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  }
  const span = Math.max(maxX - minX, maxZ - minZ, 1);
  const pad = span * 0.03;
  const width = maxZ - minZ + pad * 2;
  const height = maxX - minX + pad * 2;
  const map = (x: number, z: number) => ({ x: z - minZ + pad, y: x - minX + pad });
  const area = Math.round(drawn.filter((item) => tierOf(item.id) === 2).reduce((sum, item) => sum + polygonAreaSqFt(item.ring.map((point) => ({ x: point[0] ?? 0, z: point[1] ?? 0 }))), 0));
  return (
    <figure className={styles.siteMap}>
      <div className={styles.mapFrame}>
        <svg className={styles.mapSvg} style={{ aspectRatio: `${width} / ${height}` }} viewBox={`0 0 ${width.toFixed(1)} ${height.toFixed(1)}`} role="img" aria-label={`Chunk ${index} of ${total}, west up, north to the right`}>
          {drawn.map((item) => {
            const tier = tierOf(item.id);
            return <path key={item.id} className={tier === 2 ? styles.mapCurrent : tier === 1 ? styles.mapOther : styles.mapOut} d={planPath(item.ring, map)} />;
          })}
        </svg>
        <div className={styles.northMark}><span>N</span><i /></div>
        <div className={styles.scaleBar} style={{ width: `${(100 / width) * 100}%` }}><i /><span>100 ft</span></div>
      </div>
      <figcaption className={styles.mapNote}>Chunk {index} of {total} · part of A07 · {chunk.clusterIds.length} clusters · {area.toLocaleString("en-US")} sq ft cluster footprint</figcaption>
    </figure>
  );
}

const ROOM_COLORS = ["#c77e5f", "#0f7377", "#49d7de", "#f2f2ee"] as const;

function polygonAreaSqFt(points: Point[]) {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const from = points[index];
    const to = points[(index + 1) % points.length];
    sum += from.x * to.z - to.x * from.z;
  }
  return Math.abs(sum) / 2;
}

function percentShares(weights: number[]) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!(total > 0)) return weights.map(() => 0);
  const whole = weights.map((weight) => Math.floor((weight / total) * 100));
  let left = 100 - whole.reduce((sum, value) => sum + value, 0);
  const order = weights
    .map((weight, index) => ({ index, frac: (weight / total) * 100 - whole[index] }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (let step = 0; step < left; step += 1) whole[order[step].index] += 1;
  return whole;
}

function Rooms({ chunk, assembly, rooms }: { chunk: ChunkRecord; assembly: Assembly | null; rooms: RoomLocation[] | null }) {
  if (!rooms) return null;
  const chunkZones = new Set(chunk.zoneIds);
  const zoneArea = new Map<string, number>();
  for (const zone of assembly?.zones ?? []) {
    if (!zone.points || zone.points.length < 3) continue;
    zoneArea.set(zone.id, polygonAreaSqFt(zone.points));
  }
  const present = chunk.rooms.flatMap((name) => {
    const located = rooms.find((room) => room.roomId === slug(name));
    if (!located?.zoneIds?.length) return [];
    const inChunk = located.zoneIds.filter((id) => chunkZones.has(id));
    const count = chunk.clusterIds.filter((id) => located.zoneIds?.some((zoneId) => id.startsWith(`occ-${zoneId}--`))).length;
    if (inChunk.length === 0 && count === 0) return [];
    const area = inChunk.reduce((sum, id) => sum + (zoneArea.get(id) ?? 0), 0);
    return [{ name, area, count }];
  });
  const areaTotal = present.reduce((sum, item) => sum + item.area, 0);
  const useArea = areaTotal > 0;
  const shown = present.filter((item) => (useArea ? item.area > 0 : item.count > 0));
  if (shown.length === 0) return null;
  const weights = shown.map((item) => (useArea ? item.area : item.count));
  const percents = percentShares(weights);
  return (
    <div className={styles.roomShare}>
      <div className={styles.roomBar} role="img" aria-label="Share of assigned zone area">
        {shown.map((item, index) => (
          <span key={item.name} className={styles.roomSeg} style={{ flexGrow: weights[index], background: ROOM_COLORS[index % ROOM_COLORS.length] }} />
        ))}
      </div>
      <ul className={styles.roomLegend}>
        {shown.map((item, index) => (
          <li key={item.name} className={styles.roomLegendItem}>
            <i className={styles.roomSwatch} style={{ background: ROOM_COLORS[index % ROOM_COLORS.length] }} />
            <span className={styles.roomName}>{item.name}</span>
            <span className={styles.roomStat}>
              {useArea ? `${Math.round(item.area).toLocaleString("en-US")} sq ft zone · ${percents[index]}%` : `${percents[index]}%`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function radarPoint(cx: number, cy: number, radius: number, angle: number, value: number) {
  const theta = (angle * Math.PI) / 180;
  return [cx + Math.cos(theta) * radius * value, cy + Math.sin(theta) * radius * value];
}

const OTHER_STROKES = ["#c77e5f", "#f2f2ee"] as const;
const BAR_SEGMENTS = 16;

function Dna({ current, others }: { current: Score; others: Score[] }) {
  const cx = 150;
  const cy = 132;
  const radius = 78;
  const polygon = (score: Score) => DNA_COPY.map((axis) => radarPoint(cx, cy, radius, axis.angle, Math.min(1, Math.max(0, score[axis.key]))).join(",")).join(" ");
  const labels = [
    { key: "formal", text: "Formal", x: 150, y: 22, anchor: "middle" as const },
    { key: "spatial", text: "Spatial", x: 236, y: 196, anchor: "start" as const },
    { key: "atmospheric", text: "Atmospheric", x: 64, y: 214, anchor: "middle" as const },
  ];
  return (
    <div className={styles.dna}>
      <div className={styles.radarWrap}>
        <svg className={styles.radar} viewBox="0 0 320 248" role="img" aria-label="Chunk DNA">
          {[0.25, 0.5, 0.75, 1].map((ring) => (
            <polygon key={ring} points={DNA_COPY.map((axis) => radarPoint(cx, cy, radius, axis.angle, ring).join(",")).join(" ")} fill="none" stroke="#9b9b98" strokeOpacity={ring === 1 ? 0.55 : 0.28} strokeWidth={0.8} />
          ))}
          {DNA_COPY.map((axis) => {
            const end = radarPoint(cx, cy, radius, axis.angle, 1);
            return <line key={axis.key} x1={cx} y1={cy} x2={end[0]} y2={end[1]} stroke="#9b9b98" strokeOpacity={0.28} strokeWidth={0.8} />;
          })}
          {others.map((score, index) => (
            <polygon key={index} points={polygon(score)} fill="none" stroke={OTHER_STROKES[index % OTHER_STROKES.length]} strokeWidth={1.6} strokeDasharray="5 3" />
          ))}
          <polygon points={polygon(current)} fill="#0f7377" fillOpacity={0.35} stroke="#49d7de" strokeWidth={2} />
          {labels.map((label) => (
            <text key={label.key} className={styles.radarLabel} x={label.x} y={label.y} textAnchor={label.anchor} dominantBaseline="middle">
              {label.text}
            </text>
          ))}
        </svg>
      </div>
      <div className={styles.bars}>
        {DNA_COPY.map((axis) => {
          const value = Math.min(1, Math.max(0, current[axis.key]));
          return (
            <div key={axis.key} className={styles.dnaRow}>
              <div className={styles.dnaHead}>
                <span className={styles.dnaName}>{axis.label}</span>
                <b className={styles.dnaValue}>{value.toFixed(2)}</b>
              </div>
              <div className={styles.segBar} aria-hidden="true">
                {Array.from({ length: BAR_SEGMENTS }, (_, index) => (
                  <i key={index} data-on={index / BAR_SEGMENTS < value ? "true" : "false"} />
                ))}
              </div>
              <p className={styles.dnaLine}>{axis.label} = {axis.line}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ChunkInfoPanel({
  chunk,
  listed,
}: {
  chunk: ChunkRecord | null;
  listed: ChunkRecord[];
}) {
  const [assembly, setAssembly] = useState<Assembly | null | undefined>(undefined);
  const [rooms, setRooms] = useState<RoomLocation[] | null | undefined>(undefined);
  const [scores, setScores] = useState<Map<string, Score> | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void loadAssembly().then((value) => { if (live) setAssembly(value); });
    void loadRooms().then((value) => { if (live) setRooms(value); });
    void loadScores().then((value) => { if (live) setScores(value); });
    return () => { live = false; };
  }, []);
  const index = chunk ? Math.max(1, listed.findIndex((item) => item.id === chunk.id) + 1) : 0;
  const chunkScores = listed.flatMap((item) => {
    if (!assembly?.occupancy || !scores) return [];
    const members = assembly.occupancy.filter((entry) => item.clusterIds.includes(entry.occupancyId));
    const score = meanScores(members, scores);
    return score ? [{ id: item.id, score }] : [];
  });
  const currentScore = chunkScores.find((item) => item.id === chunk?.id)?.score ?? null;
  const otherScores = chunkScores.filter((item) => item.id !== chunk?.id).map((item) => item.score);
  return (
    <div className={styles.panelStack}>
      <div className={styles.cardGrid}>
        <section className={`${styles.infoCard} ${styles.whereCard}`} data-active="true">
          <h2 className={styles.panelLabel}>Where we are</h2>
          {chunk ? <Where chunk={chunk} listed={listed} index={index} total={Math.max(listed.length, 1)} /> : null}
        </section>
        <section className={`${styles.infoCard} ${styles.roomsCard}`}>
          <h2 className={styles.panelLabel}>Rooms</h2>
          {chunk ? <Rooms chunk={chunk} assembly={assembly ?? null} rooms={rooms ?? null} /> : null}
        </section>
        <section className={`${styles.infoCard} ${styles.dnaCard}`}>
          <h2 className={styles.panelLabel}>Chunk DNA</h2>
          {currentScore ? <Dna current={currentScore} others={otherScores} /> : null}
        </section>
      </div>
    </div>
  );
}
