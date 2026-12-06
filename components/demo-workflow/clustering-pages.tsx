"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { refinedCached, refinedFor, seatedTilesOf } from "@/components/clustering/card-view";
import jointRecord from "@/data/skill6/assembled/joint-diagram.json";
import { ClusterView, loadArchetypeGeometry, poseMatrix, type ViewArchetype, type ViewExtra } from "@/components/clustering/cluster-view";
import { Unavailable, type Load } from "@/components/demo-workflow/chapter-kit";
import { bindPresentationInterval, demoMotion, playClock, playSeconds } from "@/components/demo-workflow/explain-clock";
import type { ClusterEngine, ClusterMorphology, ClusterRecord } from "@/lib/skill6/contract";
import styles from "@/components/demo-workflow/clustering-pages.module.css";

type CatalogBody = {
  archetypes: ViewArchetype[];
  clusters: ClusterRecord[];
};

const COLLECTION = "clustering-overnight-v1";
const MORPHOLOGIES: ClusterMorphology[] = ["compact", "branching"];
const CATALOG_SIZES = [2, 3, 4, 5, 6, 7];

type SpinSlot = { canvas: HTMLCanvasElement; scene: THREE.Scene; camera: THREE.PerspectiveCamera };

const ENGINES: { id: ClusterEngine; name: string; note: string }[] = [
  { id: "rule-based", name: "Full Build", note: "Rule based growth with explicit placement rules." },
  { id: "graph-based", name: "Graph Based", note: "Topology driven growth using a connectivity graph." },
  { id: "wave-function-collapse", name: "Wave Function Collapse", note: "Constraint based growth through local possibility collapse." },
];

function isCatalog(value: unknown): value is CatalogBody {
  if (!value || typeof value !== "object") return false;
  const body = value as CatalogBody;
  return Array.isArray(body.archetypes) && Array.isArray(body.clusters);
}

let catalogReady: CatalogBody | null = null;
let catalogPromise: Promise<CatalogBody> | null = null;

/** Start the Initial Cluster catalogue and its meshes before the chapter reaches those boards. */
export function warmClusterPresentation() {
  if (catalogReady) return Promise.resolve(catalogReady);
  if (!catalogPromise) {
    catalogPromise = fetch(`/api/clustering/catalog?collection=${encodeURIComponent(COLLECTION)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const value: unknown = await response.json();
        if (!isCatalog(value)) throw new Error("unexpected shape");
        catalogReady = value;
        const archetypes = new Map(value.archetypes.map((item) => [item.archetypeId, item]));
        const seen = new Set<string>();
        const shown = value.clusters.filter((cluster) => {
          const engine = cluster.search?.engine;
          const size = cluster.tiles.length;
          if (engine !== "rule-based" && engine !== "graph-based" && engine !== "wave-function-collapse") return false;
          if (size < 2 || size > 7) return false;
          return engine === "rule-based" ? size === 4 : true;
        });
        for (const cluster of shown) {
          for (const tile of cluster.tiles) {
            const source = archetypes.get(tile.archetypeId);
            if (!source || seen.has(source.archetypeId)) continue;
            seen.add(source.archetypeId);
            void loadArchetypeGeometry(source);
          }
          if (cluster.search?.engine !== "rule-based") void refinedFor(cluster.id, COLLECTION);
        }
        return value;
      })
      .catch((error) => {
        catalogPromise = null;
        throw error;
      });
  }
  return catalogPromise;
}

function useClusterCatalog(): Load<CatalogBody> {
  const [load, setLoad] = useState<Load<CatalogBody>>(catalogReady ? { status: "ready", data: catalogReady } : { status: "loading" });
  useEffect(() => {
    let live = true;
    void warmClusterPresentation()
      .then((data) => { if (live) setLoad({ status: "ready", data }); })
      .catch(() => { if (live) setLoad({ status: "error" }); });
    return () => { live = false; };
  }, []);
  return load;
}

function findCluster(clusters: readonly ClusterRecord[], engine: ClusterEngine, morphology: ClusterMorphology, tiles: number) {
  return clusters.find((cluster) => cluster.search?.engine === engine && cluster.search.organization === morphology && cluster.tiles.length === tiles) ?? null;
}

function searchSide(record: ClusterRecord | null) {
  const search = record?.search;
  const time = search?.milliseconds ?? null;
  return {
    tests: search?.evaluations ?? null,
    accepted: search?.acceptedPoses ?? null,
    backtracks: search?.backtracks ?? null,
    time,
    timeText: time == null ? "—" : time >= 1000 ? `${(time / 1000).toFixed(1)} s` : `${time} ms`,
    refused: search?.geometricRejections ?? null,
    reached: search?.stop === "reached",
    connected: record?.metrics?.connected === true,
    failed: record?.assembly?.counts["failed-patch"] ?? null,
  };
}

function broadcast(group: string, yaw: number, pitch: number, ratio: number) {
  window.dispatchEvent(new CustomEvent("lm-cluster-camera", {
    detail: { group, source: null, yaw, pitch, ratio },
  }));
}

const SHARED = "#f2f2ee";
const PAIRED = "#49d7de";
const ALONE = "#c77e5f";

function presence(records: readonly (ClusterRecord | null)[]) {
  const counts = new Map<string, number>();
  for (const record of records) {
    for (const archetypeId of new Set(record?.tiles.map((tile) => tile.archetypeId) ?? [])) {
      counts.set(archetypeId, (counts.get(archetypeId) ?? 0) + 1);
    }
  }
  return counts;
}

function paintOf(record: ClusterRecord | null, counts: ReadonlyMap<string, number>) {
  const paint: Record<string, string> = {};
  for (const tile of record?.tiles ?? []) {
    const count = counts.get(tile.archetypeId) ?? 1;
    paint[tile.instanceId] = count >= 3 ? SHARED : count === 2 ? PAIRED : ALONE;
  }
  return paint;
}

function Reading({ record, archetypes, extras, shown, hideTiles, shownIds, selectedId = null, syncGroup, ground = false, interactive = true, fixedSpan, focus, onSpan, ink = "typology", accentId = null, paint = null, distance = 1 }: {
  record: ClusterRecord | null;
  archetypes: readonly ViewArchetype[];
  extras?: readonly ViewExtra[];
  shown?: readonly string[];
  hideTiles?: boolean;
  shownIds?: readonly string[];
  selectedId?: string | null;
  syncGroup?: string;
  ground?: boolean;
  interactive?: boolean;
  fixedSpan?: number;
  focus?: readonly [number, number, number];
  onSpan?: (span: number) => void;
  ink?: "typology" | "white";
  accentId?: string | null;
  paint?: Readonly<Record<string, string>> | null;
  distance?: number;
}) {
  const tiles = useMemo(() => (record ? seatedTilesOf(record) : []), [record]);
  if (!record) return <p className={styles.gap}>No stored mesh</p>;
  return (
    <div className={styles.mesh}>
      <ClusterView
        tiles={tiles}
        archetypes={archetypes}
        selectedId={selectedId}
        interactive={interactive}
        extras={extras}
        shownExtras={shown}
        hideTiles={hideTiles}
        shownIds={shownIds}
        floorZ={record.assembly ? 0 : undefined}
        tones="interface"
        presentation
        ink={ink}
        accentId={accentId}
        paint={paint}
        distance={distance}
        syncGroup={syncGroup}
        ground={ground}
        fixedSpan={fixedSpan}
        focus={focus}
        onSpan={onSpan}
      />
    </div>
  );
}

function useSharedSpan(fit: number) {
  const seen = useRef(new Map<string, number>());
  const [span, setSpan] = useState<number>();
  const report = useCallback((id: string, value: number) => {
    seen.current.set(id, value);
    const next = Math.max(...seen.current.values()) * fit;
    setSpan((current) => current != null && Math.abs(current - next) < 0.2 ? current : next);
  }, [fit]);
  return [span, report] as const;
}

const PAPER = "#d2d2ce";
const COPPER = "#6e6e6a";
const TEAL = "#9a9a96";

function StatusMark({ kind }: { kind: "pass" | "fail" }) {
  return (
    <svg className={styles.statusMark} data-kind={kind} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" />
      {kind === "pass" ? <path d="M4.8 8.2 7 10.3 11.3 5.6" /> : <path d="M5.4 5.4 10.6 10.6M10.6 5.4 5.4 10.6" />}
    </svg>
  );
}

type LogicCubeSpec = { x: number; y: number; fill?: string; open?: boolean };
type LogicScene = {
  cubes: LogicCubeSpec[];
  marks?: { x: number; y: number }[];
  bands?: { x: number; y: number; w: number; h: number }[];
  links?: { x1: number; y1: number; x2: number; y2: number }[];
};

function LogicCube({ x, y, fill, open = false }: LogicCubeSpec) {
  const top = `${x},${y} ${x + 8},${y - 4.4} ${x + 16},${y} ${x + 8},${y + 4.4}`;
  const left = `${x},${y} ${x + 8},${y + 4.4} ${x + 8},${y + 12} ${x},${y + 7.6}`;
  const right = `${x + 8},${y + 4.4} ${x + 16},${y} ${x + 16},${y + 7.6} ${x + 8},${y + 12}`;
  if (open) {
    return (
      <g fill="none" stroke="rgba(242,242,238,0.45)" strokeWidth="0.7">
        <polygon points={top} />
        <polygon points={left} />
        <polygon points={right} />
      </g>
    );
  }
  return (
    <g>
      <polygon points={top} fill={fill} stroke="rgba(0,0,0,0.45)" strokeWidth="0.4" />
      <polygon points={left} fill={fill} opacity="0.78" />
      <polygon points={right} fill={fill} opacity="0.58" />
    </g>
  );
}

function sceneBounds(scene: LogicScene) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const cube of scene.cubes) {
    add(cube.x, cube.y - 4.4);
    add(cube.x + 16, cube.y + 12);
  }
  for (const mark of scene.marks ?? []) {
    add(mark.x + 5.6, mark.y - 9.4);
    add(mark.x + 10.4, mark.y - 4.6);
  }
  for (const band of scene.bands ?? []) {
    add(band.x, band.y);
    add(band.x + band.w, band.y + band.h);
  }
  for (const link of scene.links ?? []) {
    add(link.x1, link.y1);
    add(link.x2, link.y2);
  }
  return { cx: (minX + maxX) / 2, floor: maxY };
}

const LOGIC_CENTERS = [46, 142, 238, 334];
const LOGIC_FLOOR = 56;
const LOGIC_SCALE = 1.16;

function LogicArrow({ x }: { x: number }) {
  const y = LOGIC_FLOOR - 16;
  return <path className={styles.logicArrow} d={`M${x} ${y}H${x + 16}M${x + 11} ${y - 3.4} ${x + 17} ${y} ${x + 11} ${y + 3.4}`} />;
}

function LogicStrip({ label, steps }: { label: string; steps: (LogicScene & { name: string })[] }) {
  return (
    <svg className={styles.logicDiagram} viewBox="0 0 380 94" preserveAspectRatio="xMidYMid meet" role="img" aria-label={label}>
      {steps.map((scene, index) => {
        const bounds = sceneBounds(scene);
        return (
          <g key={`${scene.name}-${index}`}>
            <g transform={`translate(${LOGIC_CENTERS[index]} ${LOGIC_FLOOR}) scale(${LOGIC_SCALE}) translate(${-bounds.cx} ${-bounds.floor})`}>
              {scene.bands?.map((band) => (
                <rect key={`${band.x}-${band.y}`} x={band.x} y={band.y} width={band.w} height={band.h} rx="3" fill="none" stroke={TEAL} strokeWidth="0.8" />
              ))}
              {scene.links?.map((link) => (
                <line key={`${link.x1}-${link.y1}-${link.x2}`} x1={link.x1} y1={link.y1} x2={link.x2} y2={link.y2} stroke={TEAL} strokeWidth="1" strokeLinecap="round" />
              ))}
              {scene.marks?.map((mark) => (
                <circle key={`${mark.x}-${mark.y}`} cx={mark.x + 8} cy={mark.y - 7} r="2.4" fill="none" stroke={TEAL} strokeWidth="0.9" />
              ))}
              {scene.cubes.map((cube) => <LogicCube key={`${cube.x}-${cube.y}-${cube.fill ?? "open"}`} {...cube} />)}
            </g>
            <text className={styles.logicCaption} x={LOGIC_CENTERS[index]} y="88" textAnchor="middle" fontSize="7.2">{scene.name}</text>
          </g>
        );
      })}
      {LOGIC_CENTERS.slice(0, -1).map((center, index) => <LogicArrow key={center} x={(center + LOGIC_CENTERS[index + 1]) / 2 - 8} />)}
    </svg>
  );
}

function cubeCenter(x: number, y: number) {
  return { x: x + 8, y: y + 3.8 };
}

function BuildLogic() {
  return (
    <LogicStrip
      label="Any placed tile can host. The new tile docks to one of them."
      steps={[
        { name: "Seed", marks: [{ x: 0, y: 0 }], cubes: [{ x: 0, y: 0, fill: PAPER }] },
        { name: "One host", marks: [{ x: 0, y: 6 }], cubes: [{ x: 0, y: 6, fill: PAPER }, { x: 12, y: -2, fill: COPPER }] },
        { name: "Either host", marks: [{ x: 0, y: 8 }, { x: 16, y: 8 }], cubes: [{ x: 0, y: 8, fill: PAPER }, { x: 16, y: 8, fill: PAPER }, { x: 0, y: -6, fill: COPPER }] },
        { name: "Any of the three", marks: [{ x: 0, y: 8 }, { x: 14, y: 8 }, { x: 28, y: 8 }], cubes: [{ x: 0, y: 8, fill: PAPER }, { x: 14, y: 8, fill: PAPER }, { x: 28, y: 8, fill: PAPER }, { x: 28, y: -6, fill: COPPER }] },
      ]}
    />
  );
}

function GraphLogic() {
  const seed = cubeCenter(0, 8);
  const left = cubeCenter(-12, -8);
  const right = cubeCenter(14, -8);
  const boxedA = cubeCenter(0, -6);
  const boxedB = cubeCenter(13, -6);
  const docked = cubeCenter(15, 6);
  return (
    <LogicStrip
      label="A new tile may attach to any tile of the previous generation."
      steps={[
        { name: "Generation 0", bands: [{ x: -4, y: -8, w: 24, h: 24 }], cubes: [{ x: 0, y: 0, fill: PAPER }] },
        {
          name: "Link to that set",
          bands: [{ x: -4, y: 2, w: 24, h: 22 }],
          links: [{ x1: cubeCenter(0, 6).x, y1: cubeCenter(0, 6).y, x2: cubeCenter(16, -6).x, y2: cubeCenter(16, -6).y }],
          cubes: [{ x: 0, y: 6, fill: PAPER }, { x: 16, y: -6, fill: COPPER }],
        },
        {
          name: "Same set, not each other",
          bands: [{ x: -4, y: 2, w: 24, h: 22 }],
          links: [
            { x1: seed.x, y1: seed.y, x2: left.x, y2: left.y },
            { x1: seed.x, y1: seed.y, x2: right.x, y2: right.y },
          ],
          cubes: [{ x: 0, y: 8, fill: PAPER }, { x: -12, y: -8, fill: PAPER }, { x: 14, y: -8, fill: COPPER }],
        },
        {
          name: "Next set only",
          bands: [{ x: -4, y: -12, w: 34, h: 20 }],
          links: [{ x1: boxedB.x, y1: boxedB.y, x2: docked.x, y2: docked.y }],
          cubes: [{ x: 22, y: 8, fill: PAPER }, { x: 0, y: -6, fill: PAPER }, { x: 13, y: -6, fill: PAPER }, { x: 15, y: 6, fill: COPPER }],
        },
      ]}
    />
  );
}

const WFC_SLOTS: [number, number][] = [[-10, 4], [8, -6], [-10, -12], [8, 12]];

function waveScene(name: string, filled: (string | null)[]): LogicScene & { name: string } {
  return {
    name,
    cubes: WFC_SLOTS.map(([x, y], index) => filled[index] == null ? { x, y, open: true } : { x, y, fill: filled[index] }),
  };
}

function WaveLogic() {
  return (
    <LogicStrip
      label="One open slot collapses each step. Its place stays fixed."
      steps={[
        waveScene("One placed", [PAPER, null, null, null]),
        waveScene("One collapses", [PAPER, COPPER, null, null]),
        waveScene("One collapses", [PAPER, PAPER, COPPER, null]),
        waveScene("One collapses", [PAPER, PAPER, PAPER, COPPER]),
      ]}
    />
  );
}

function GrowthRow({ record, archetypes, paint }: { record: ClusterRecord; archetypes: readonly ViewArchetype[]; paint: Readonly<Record<string, string>> }) {
  const steps = record.assembly?.growth ?? [];
  const stages = useMemo(() => {
    const seated = seatedTilesOf(record);
    return steps.map((step, index) => ({
      id: step.instanceId,
      tiles: seated.filter((tile) => steps.slice(0, index + 1).some((item) => item.instanceId === tile.instanceId)),
    }));
  }, [record, steps]);
  if (stages.length === 0) return <p className={styles.gap}>No stored growth</p>;
  return (
    <div className={styles.growth} style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(0, 1fr))` }}>
      {stages.map((stage, index) => (
        <div key={stage.id} className={styles.thumb}>
          <div className={styles.mesh}>
            <ClusterView tiles={stage.tiles} archetypes={archetypes} selectedId={null} interactive={false} ink="white" paint={paint} distance={1.95} presentation ground={false} tones="interface" />
          </div>
          <p className={styles.stepLabel} title={record.tiles.find((tile) => tile.instanceId === stage.id)?.name}>s{index} {record.tiles.find((tile) => tile.instanceId === stage.id)?.name}</p>
        </div>
      ))}
    </div>
  );
}

function Outcome({ record, archetypes, paint, fixedSpan, onSpan }: {
  record: ClusterRecord | null;
  archetypes: readonly ViewArchetype[];
  paint: Readonly<Record<string, string>>;
  fixedSpan?: number;
  onSpan?: (span: number) => void;
}) {
  const failed = record?.status === "unsuccessful";
  const passed = record?.status === "accepted";
  return (
    <div className={styles.outcome} data-status={record?.status ?? "missing"}>
      <Reading record={record} archetypes={archetypes} interactive={false} ink="white" paint={paint} distance={1.22} fixedSpan={fixedSpan} onSpan={onSpan} />
      {passed ? <StatusMark kind="pass" /> : null}
      {failed ? <StatusMark kind="fail" /> : null}
    </div>
  );
}

function EngineFrame({ engine, record, branching, archetypes, compactPaint, branchingPaint, runSpan, onSpan }: {
  engine: (typeof ENGINES)[number];
  record: ClusterRecord | null;
  branching: ClusterRecord | null;
  archetypes: readonly ViewArchetype[];
  compactPaint: Readonly<Record<string, string>>;
  branchingPaint: Readonly<Record<string, string>>;
  runSpan?: number;
  onSpan: (id: string, span: number) => void;
}) {
  const last = (record?.assembly?.growth.length ?? 1) - 1;
  return (
    <section className={styles.engineFrame} aria-label={engine.name}>
      <header className={styles.engineHead}>
        <h2 className={styles.engineName}>{engine.name}</h2>
        <p className={styles.engineNote}>{engine.note}</p>
      </header>
      <div className={styles.band}>
        <p className={styles.bandLabel}>Logic</p>
        {engine.id === "rule-based" ? <BuildLogic /> : engine.id === "graph-based" ? <GraphLogic /> : <WaveLogic />}
      </div>
      <div className={styles.band}>
        <p className={styles.bandLabel}>Growth (s0 → s{Math.max(0, last)})</p>
        {record ? <GrowthRow record={record} archetypes={archetypes} paint={compactPaint} /> : <p className={styles.gap}>No stored growth</p>}
      </div>
      <div className={styles.band}>
        <p className={styles.bandLabel}>Runs</p>
        <p className={styles.shareKey}>
          <span><i data-share="all" />Shared</span>
          <span><i data-share="two" />Two engines</span>
          <span><i data-share="one" />Only here</span>
        </p>
        <div className={styles.outcomes}>
          {MORPHOLOGIES.map((morphology) => {
            const cluster = morphology === "compact" ? record : branching;
            return (
              <div key={morphology} className={styles.outcomeColumn}>
                <p className={styles.outcomeName}>{morphology}</p>
                <Outcome record={cluster} archetypes={archetypes} paint={morphology === "compact" ? compactPaint : branchingPaint} fixedSpan={runSpan} onSpan={(value) => onSpan(`${engine.id}-${morphology}`, value)} />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** Three searches, each with its logic, growth, and runs. */
export function ClusteringDevelopmentPage() {
  const load = useClusterCatalog();
  const [runSpan, reportRun] = useSharedSpan(1);
  const compared = useMemo(() => {
    if (load.status !== "ready") return null;
    const { archetypes, clusters } = load.data;
    const compact = ENGINES.map((engine) => findCluster(clusters, engine.id, "compact", 4));
    const branchingRuns = ENGINES.map((engine) => findCluster(clusters, engine.id, "branching", 4));
    const compactCounts = presence(compact);
    const branchingCounts = presence(branchingRuns);
    return ENGINES.map((engine, index) => ({
      engine,
      archetypes,
      record: compact[index],
      branching: branchingRuns[index],
      compactPaint: paintOf(compact[index], compactCounts),
      branchingPaint: paintOf(branchingRuns[index], branchingCounts),
    }));
  }, [load]);
  if (!compared) return <Unavailable status={load.status === "ready" ? "loading" : load.status} what="the clustering engines" />;
  return (
    <div
      className={styles.page}
      data-publication-class="demo"
      data-publication-engine-source="clustering-overnight-v1"
    >
      <div className={styles.board}>
        {compared.map((frame) => (
          <EngineFrame
            key={frame.engine.id}
            engine={frame.engine}
            record={frame.record}
            branching={frame.branching}
            compactPaint={frame.compactPaint}
            branchingPaint={frame.branchingPaint}
            archetypes={frame.archetypes}
            runSpan={runSpan}
            onSpan={reportRun}
          />
        ))}
      </div>
    </div>
  );
}

const JOINT_PLATES = "/clustering/joint";
const JOINT_STEPS = [
  { name: "Tiles placed", plate: `${JOINT_PLATES}/01-tiles.webp`, lines: [`Rigid seating · ${jointRecord.direction} · ${jointRecord.placement}`, `Residual ${jointRecord.residualGap.toFixed(3)} · area ${jointRecord.contactArea.toFixed(1)}`] },
  { name: "Contact region", plate: `${JOINT_PLATES}/02-contact.webp`, lines: [`${jointRecord.sampleCount} samples · ${jointRecord.plane.join("–")} plane`, "Near contact · gap 0.05 – 0.18"] },
  { name: "Patch", plate: `${JOINT_PLATES}/03-patch.webp`, lines: [`Implicit blend · r ${jointRecord.patch.radius} · voxel ${jointRecord.patch.cell}`, `${jointRecord.patch.extent[1].toFixed(1)} × ${jointRecord.patch.extent[2].toFixed(1)} · volume ${jointRecord.patch.volume.toFixed(1)} · ${jointRecord.patch.bodies} body`] },
  { name: "Raw union", plate: `${JOINT_PLATES}/04-union.webp`, lines: [`Tiles + patch · ${jointRecord.union.solids} solid · ${jointRecord.union.cavities} cavities`, `Seam creases ${jointRecord.refined.seamCreasesBefore} · lift ${jointRecord.lift.toFixed(2)}`] },
  { name: "Refined", plate: `${JOINT_PLATES}/05-refined.webp`, lines: [`Seam fillet + rim pass · ${jointRecord.refined.solids} solid`, `Seam creases ${jointRecord.refined.seamCreasesBefore} → ${jointRecord.refined.seamCreasesAfter} · min Z 0`] },
] as const;

/** Joint refinement of the assembled pair. The plates and readings come from the Initial Cluster refine sheet. */
export function RefinementPage() {
  const [at, setAt] = useState(0);
  useEffect(() => bindPresentationInterval(1600, () => setAt((current) => (current + 1) % JOINT_STEPS.length)), []);
  return (
    <div className={styles.page} data-publication-class="demo" data-publication-source="skill6-joint-diagram">
      <section className={styles.refineFrame} aria-label="Joint refinement">
      <h2 className={styles.refineTitle}>Joint refinement</h2>
      <ol className={styles.joint}>
        {JOINT_STEPS.map((step, index) => (
          <li key={step.name} data-on={index === at ? "true" : "false"}>
            <p className={styles.jointName}><b>{String(index + 1).padStart(2, "0")}</b>{step.name}</p>
            <figure className={styles.jointFigure}>
              <img src={step.plate} alt="" />
            </figure>
            {step.lines.map((line) => <p key={line} className={styles.jointLine}>{line}</p>)}
          </li>
        ))}
      </ol>
      </section>
    </div>
  );
}

function pointOn(host: HTMLElement, el: HTMLElement, along: number, down: number) {
  const frame = host.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const scaleX = frame.width === 0 ? 1 : host.offsetWidth / frame.width;
  const scaleY = frame.height === 0 ? 1 : host.offsetHeight / frame.height;
  return {
    x: (box.left - frame.left + box.width * along) * scaleX,
    y: (box.top - frame.top + box.height * down) * scaleY,
  };
}

const COMPARED = [
  { id: "graph-based" as const, label: "Graph Based" },
  { id: "wave-function-collapse" as const, label: "Wave Function Collapse" },
];
const TILE_OPTIONS = [2, 3, 4, 5, 6, 7] as const;

/** Graph and WFC side by side. Playback visits 2 and 4. Any size from 2 through 7 can be opened by hand. */
export function GraphWfcPage() {
  const load = useClusterCatalog();
  const lab = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLSpanElement>(null);
  const hands = useRef(false);
  const place = useRef({ x: 120, y: 36 });
  const [count, setCount] = useState<(typeof TILE_OPTIONS)[number]>(2);
  useEffect(() => {
    const host = lab.current;
    if (!host) return;
    const take = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-size], canvas")) hands.current = true;
    };
    host.addEventListener("pointerdown", take);
    host.addEventListener("wheel", take, { passive: true });
    const root = document.querySelector("[data-demo-root]");
    let held = root?.hasAttribute("data-held") ?? false;
    const observer = new MutationObserver(() => {
      const next = root?.hasAttribute("data-held") ?? false;
      if (!next && held) hands.current = false;
      held = next;
    });
    if (root) observer.observe(root, { attributes: true, attributeFilter: ["data-held"] });
    return () => {
      host.removeEventListener("pointerdown", take);
      host.removeEventListener("wheel", take);
      observer.disconnect();
    };
  }, [load.status]);
  useEffect(() => {
    let frame = 0;
    const start = performance.now();
    const clock = playClock();
    let shown: (typeof TILE_OPTIONS)[number] = 2;
    const glide = (mark: HTMLSpanElement, target: { x: number; y: number }, amount: number) => {
      place.current.x += (target.x - place.current.x) * amount;
      place.current.y += (target.y - place.current.y) * amount;
      mark.style.left = `${place.current.x}px`;
      mark.style.top = `${place.current.y}px`;
    };
    const tick = (now: number) => {
      const beat = playSeconds(now, start, clock) % 24;
      if (!demoMotion()) {
        frame = requestAnimationFrame(tick);
        return;
      }
      const mark = cursor.current;
      const host = lab.current;
      const arm = beat < 12 ? { size: 2 as const, local: beat } : { size: 4 as const, local: beat - 12 };
      if (mark && host) {
        if (hands.current) {
          mark.dataset.off = "true";
        } else {
          mark.dataset.off = "false";
          const chip = host.querySelector<HTMLElement>(`[data-size="${arm.size}"]`);
          const mesh = host.querySelector<HTMLElement>("[aria-label='Graph Based'] canvas");
          if (chip && arm.local < 1.35) {
            glide(mark, pointOn(host, chip, 0.5, 0.62), 0.22);
            mark.dataset.down = arm.local > 0.72 ? "true" : "false";
            if (arm.local > 0.9 && shown !== arm.size) {
              shown = arm.size;
              setCount(arm.size);
            }
          } else if (mesh) {
            const drag = arm.local < 5.4;
            const turn = drag ? Math.max(0, (arm.local - 1.35) / 4.05) : 1;
            const along = 0.34 + Math.sin(turn * Math.PI) * 0.3;
            const down = 0.48 + Math.sin(turn * Math.PI * 2) * 0.07;
            glide(mark, pointOn(host, mesh, along, down), drag ? 0.35 : 0.12);
            mark.dataset.down = drag && arm.local > 1.5 ? "true" : "false";
            const zoomIn = Math.min(1, Math.max(0, (arm.local - 5.4) / 2.2));
            const zoomOut = Math.min(1, Math.max(0, (arm.local - 7.8) / 2.6));
            const ratio = 1 - zoomIn * 0.42 + zoomOut * 0.42;
            broadcast(
              "wf-cluster-lab",
              Math.PI / 4 + Math.sin(turn * Math.PI) * 0.95,
              0.52 + Math.sin(turn * Math.PI * 2) * 0.14,
              Math.min(1.15, Math.max(0.5, ratio)),
            );
          }
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  if (load.status !== "ready") return <Unavailable status={load.status} what="the Graph and WFC clusters" />;
  const { archetypes, clusters } = load.data;
  return (
    <div ref={lab} className={styles.lab}>
      <div className={styles.sizeRow}>
        <p className={styles.group}>Tiles</p>
        <div className={styles.choices} role="group" aria-label="Cluster size">
          {TILE_OPTIONS.map((size) => (
            <button
              key={size}
              type="button"
              data-size={size}
              data-on={count === size ? "true" : "false"}
              aria-pressed={count === size}
              onClick={() => { hands.current = true; setCount(size); }}
            >
              {size}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.compare}>
        {COMPARED.map((column) => {
          const record = findCluster(clusters, column.id, "compact", count);
          return (
            <article key={column.id} className={styles.frame} data-tone={column.id === "graph-based" ? "graph" : "wfc"} aria-label={column.label}>
              <header className={styles.benchHead}>
                <p className={styles.engine}>{column.label}</p>
              </header>
              <div className={styles.bench}>
                <RefinedReading record={record} archetypes={archetypes} syncGroup="wf-cluster-lab" ground />
                <StudyPlates record={record} archetypes={archetypes} />
              </div>
            </article>
          );
        })}
        <SearchReading
          left={findCluster(clusters, "graph-based", "compact", count)}
          right={findCluster(clusters, "wave-function-collapse", "compact", count)}
        />
      </div>
      <span ref={cursor} className={styles.cursor} aria-hidden="true">
        <svg viewBox="0 0 18 22"><path d="M1 1v17l4.6-4.2 3.2 7 3-1.4-3.2-6.8 6.4-.2z" /></svg>
      </span>
    </div>
  );
}

function radarPoint(index: number, count: number, radius: number, unit: number) {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
  return [Math.cos(angle) * radius * unit, Math.sin(angle) * radius * unit] as const;
}

function SearchReading({ left, right }: { left: ClusterRecord | null; right: ClusterRecord | null }) {
  const graph = searchSide(left);
  const wfc = searchSide(right);
  const axes = [
    { label: "Tests", graph: graph.tests, wfc: wfc.tests, graphText: graph.tests == null ? "—" : String(graph.tests), wfcText: wfc.tests == null ? "—" : String(wfc.tests) },
    { label: "Accepted", graph: graph.accepted, wfc: wfc.accepted, graphText: graph.accepted == null ? "—" : String(graph.accepted), wfcText: wfc.accepted == null ? "—" : String(wfc.accepted) },
    { label: "Refused", graph: graph.refused, wfc: wfc.refused, graphText: graph.refused == null ? "—" : String(graph.refused), wfcText: wfc.refused == null ? "—" : String(wfc.refused) },
    { label: "Backtracks", graph: graph.backtracks, wfc: wfc.backtracks, graphText: graph.backtracks == null ? "—" : String(graph.backtracks), wfcText: wfc.backtracks == null ? "—" : String(wfc.backtracks) },
    { label: "Time", graph: graph.time, wfc: wfc.time, graphText: graph.timeText, wfcText: wfc.timeText },
  ];
  const radius = 92;
  const outline = (pick: (axis: (typeof axes)[number]) => number | null) => axes.map((axis, index) => {
    const amount = pick(axis) ?? 0;
    const peak = Math.max(axis.graph ?? 0, axis.wfc ?? 0, 1);
    const [x, y] = radarPoint(index, axes.length, radius, amount / peak);
    return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return (
    <aside className={styles.frame} aria-label="Search reading">
      <header className={styles.benchHead}>
        <p className={styles.engine}>Reading</p>
        <p className={styles.key}>
          <span><i data-engine="graph" />Graph</span>
          <span><i data-engine="wfc" />WFC</span>
        </p>
      </header>
      <div className={styles.ledger}>
        <svg className={styles.radar} viewBox="-150 -158 300 316" role="img" aria-label="Graph and WFC on a shared scale" preserveAspectRatio="xMidYMid meet">
          {[0.34, 0.67, 1].map((ring) => <circle key={ring} r={radius * ring} fill="none" stroke={ring === 1 ? "rgba(242,242,238,0.32)" : "rgba(242,242,238,0.14)"} strokeWidth="1" />)}
          {axes.map((axis, index) => {
            const [x, y] = radarPoint(index, axes.length, radius, 1);
            return <line key={axis.label} x1="0" y1="0" x2={x} y2={y} stroke="rgba(242,242,238,0.16)" strokeWidth="1" />;
          })}
          <path d={`${outline((axis) => axis.graph)} Z`} fill="rgba(73,215,222,0.2)" stroke="#49d7de" strokeWidth="1.25" strokeLinejoin="round" />
          <path d={`${outline((axis) => axis.wfc)} Z`} fill="none" stroke="#c77e5f" strokeWidth="1.6" strokeDasharray="4 3" strokeLinejoin="round" />
          {axes.map((axis, index) => {
            const [x, y] = radarPoint(index, axes.length, radius + 28, 1);
            const anchor = Math.abs(x) < radius * 0.35 ? "middle" : x > 0 ? "start" : "end";
            return <text key={axis.label} x={x} y={y} textAnchor={anchor}>{axis.label}</text>;
          })}
        </svg>
        <dl className={styles.measures}>
          {axes.map((axis) => (
            <div key={axis.label}>
              <dt>{axis.label}</dt>
              <dd>{axis.graphText}</dd>
              <dd>{axis.wfcText}</dd>
            </div>
          ))}
          <div>
            <dt>Reached</dt>
            <dd>{graph.reached ? "Yes" : "No"}</dd>
            <dd>{wfc.reached ? "Yes" : "No"}</dd>
          </div>
          <div>
            <dt>Connected</dt>
            <dd>{graph.connected ? "Yes" : "No"}</dd>
            <dd>{wfc.connected ? "Yes" : "No"}</dd>
          </div>
          <div>
            <dt>Failed</dt>
            <dd>{graph.failed == null ? "—" : String(graph.failed)}</dd>
            <dd>{wfc.failed == null ? "—" : String(wfc.failed)}</dd>
          </div>
        </dl>
      </div>
    </aside>
  );
}

const TYPOLOGY: Record<string, string> = { lobby: "#c77e5f", workspace: "#f2f2ee", gathering: "#7db8b8" };
const PLATES = [
  { id: "axon", label: "Axon" },
  { id: "top", label: "Top" },
  { id: "front", label: "Front" },
  { id: "right", label: "Right" },
  { id: "back", label: "Back" },
  { id: "left", label: "Left" },
] as const;
type PlateId = (typeof PLATES)[number]["id"];

/** Plan, four elevations, and a colored axon. One renderer draws every plate. */
function StudyPlates({ record, archetypes }: { record: ClusterRecord | null; archetypes: readonly ViewArchetype[] }) {
  const nodes = useRef<(HTMLCanvasElement | null)[]>([]);
  useEffect(() => {
    if (!record) return;
    let live = true;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    } catch {
      return;
    }
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x000000, 1);
    const solidScene = new THREE.Scene();
    const tileScene = new THREE.Scene();
    const solidRoot = new THREE.Group();
    const tileRoot = new THREE.Group();
    solidScene.add(solidRoot);
    tileScene.add(tileRoot);
    const light = (scene: THREE.Scene) => {
      scene.add(new THREE.HemisphereLight(0xf2f2f0, 0x1a1a1a, 0.72));
      scene.add(new THREE.AmbientLight(0xffffff, 0.4));
      const key = new THREE.DirectionalLight(0xfff8f2, 1.15);
      key.position.set(18, -14, 22);
      scene.add(key);
    };
    light(solidScene);
    light(tileScene);
    const materials: THREE.Material[] = [];
    const cameras = new Map<PlateId, THREE.OrthographicCamera>();
    for (const plate of PLATES) cameras.set(plate.id, new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000));
    let solidBox: THREE.Box3 | null = null;
    let tileBox: THREE.Box3 | null = null;
    const aim = (camera: THREE.OrthographicCamera, box: THREE.Box3, id: PlateId, aspect: number) => {
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const span = Math.max(size.x, size.y, size.z, 1);
      const dir = id === "top" ? new THREE.Vector3(0, 0, 1)
        : id === "front" ? new THREE.Vector3(0, -1, 0)
          : id === "right" ? new THREE.Vector3(1, 0, 0)
            : id === "back" ? new THREE.Vector3(0, 1, 0)
              : id === "left" ? new THREE.Vector3(-1, 0, 0)
                : new THREE.Vector3(1, -1, 0.72).normalize();
      camera.position.copy(center).add(dir.clone().multiplyScalar(span * 3));
      camera.up.copy(id === "top" ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1));
      camera.lookAt(center);
      camera.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      const camUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
      const corner = new THREE.Vector3();
      let maxX = 0.5;
      let maxY = 0.5;
      for (const x of [box.min.x, box.max.x]) {
        for (const y of [box.min.y, box.max.y]) {
          for (const z of [box.min.z, box.max.z]) {
            corner.set(x, y, z).sub(center);
            maxX = Math.max(maxX, Math.abs(corner.dot(right)));
            maxY = Math.max(maxY, Math.abs(corner.dot(camUp)));
          }
        }
      }
      let halfW = maxX * 1.16;
      let halfH = maxY * 1.16;
      if (halfW / halfH > aspect) halfH = halfW / aspect;
      else halfW = halfH * aspect;
      camera.left = -halfW;
      camera.right = halfW;
      camera.top = halfH;
      camera.bottom = -halfH;
      camera.near = 0.1;
      camera.far = span * 10;
      camera.updateProjectionMatrix();
    };
    const paint = () => {
      for (const [index, plate] of PLATES.entries()) {
        const canvas = nodes.current[index];
        const box = plate.id === "axon" ? tileBox : solidBox;
        const camera = cameras.get(plate.id);
        if (!canvas || !box || !camera || box.isEmpty()) continue;
        const width = Math.max(1, Math.round(canvas.clientWidth));
        const height = Math.max(1, Math.round(canvas.clientHeight));
        if (width < 2 || height < 2) continue;
        canvas.width = width;
        canvas.height = height;
        aim(camera, box, plate.id, width / height);
        renderer.setSize(width, height, false);
        renderer.render(plate.id === "axon" ? tileScene : solidScene, camera);
        canvas.getContext("2d")?.drawImage(renderer.domElement, 0, 0);
      }
    };
    const tiles = seatedTilesOf(record);
    const lookup = new Map(archetypes.map((item) => [item.archetypeId, item]));
    void Promise.all([
      refinedFor(record.id, COLLECTION),
      Promise.all(tiles.map(async (tile) => {
        const source = lookup.get(tile.archetypeId);
        if (!source) return null;
        return { tile, geometry: await loadArchetypeGeometry(source) };
      })),
    ]).then(([solids, loaded]) => {
      if (!live) return;
      const solid = solids.find((item) => item.id === "refined");
      if (solid) {
        const material = new THREE.MeshLambertMaterial({ color: solid.color });
        materials.push(material);
        solidRoot.add(new THREE.Mesh(solid.geometry, material));
        solidRoot.updateMatrixWorld(true);
        solidBox = new THREE.Box3().setFromObject(solidRoot);
      }
      for (const item of loaded) {
        if (!item) continue;
        const material = new THREE.MeshLambertMaterial({ color: TYPOLOGY[item.tile.typologyId] ?? "#f2f2ee" });
        materials.push(material);
        const mesh = new THREE.Mesh(item.geometry, material);
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(poseMatrix(item.tile.pose));
        tileRoot.add(mesh);
      }
      tileRoot.updateMatrixWorld(true);
      if (tileRoot.children.length > 0) tileBox = new THREE.Box3().setFromObject(tileRoot);
      paint();
    }).catch(() => undefined);
    const observer = new ResizeObserver(() => paint());
    for (const canvas of nodes.current) if (canvas) observer.observe(canvas);
    return () => {
      live = false;
      observer.disconnect();
      for (const material of materials) material.dispose();
      renderer.dispose();
    };
  }, [record, archetypes]);
  return (
    <div className={styles.plates}>
      {PLATES.map((plate, index) => (
        <div key={plate.id} className={styles.plate}>
          <span>{plate.label}</span>
          <i><canvas ref={(node) => { nodes.current[index] = node; }} /></i>
        </div>
      ))}
    </div>
  );
}

/** The stored refined solid. The process page keeps the separate tiles. */
function RefinedReading({ record, archetypes, syncGroup, ground }: {
  record: ClusterRecord | null;
  archetypes: readonly ViewArchetype[];
  syncGroup?: string;
  ground?: boolean;
}) {
  const [extras, setExtras] = useState<ViewExtra[] | null>(() => record ? refinedCached(record.id, COLLECTION) : null);
  useEffect(() => {
    if (!record) return;
    let live = true;
    const ready = refinedCached(record.id, COLLECTION);
    if (ready) setExtras(ready);
    else setExtras(null);
    void refinedFor(record.id, COLLECTION).then((list) => { if (live) setExtras(list); }).catch(() => undefined);
    return () => { live = false; };
  }, [record]);
  return <Reading record={record} archetypes={archetypes} extras={extras ?? undefined} shown={["refined"]} hideTiles syncGroup={syncGroup} ground={ground} />;
}

function SpinCell({ record, register }: {
  record: ClusterRecord | null;
  register: (slot: SpinSlot) => () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !record) return;
    let live = true;
    let unregister = () => {};
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 800);
    const root = new THREE.Group();
    scene.add(root);
    scene.add(new THREE.HemisphereLight(0xf2f2f0, 0x1a1a1a, 0.62));
    scene.add(new THREE.AmbientLight(0xffffff, 0.38));
    const key = new THREE.DirectionalLight(0xfff8f2, 1.65);
    const fill = new THREE.DirectionalLight(0xc77e5f, 0.28);
    scene.add(key);
    scene.add(key.target);
    scene.add(fill);
    void refinedFor(record.id, COLLECTION).then((list) => {
      if (!live) return;
      const solid = list.find((item) => item.id === "refined");
      if (!solid) return;
      const mesh = new THREE.Mesh(solid.geometry, new THREE.MeshStandardMaterial({ color: solid.color, roughness: 0.62, metalness: 0.02 }));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      root.add(mesh);
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const span = Math.max(size.x, size.y, size.z, 1);
      key.castShadow = true;
      key.shadow.mapSize.set(512, 512);
      key.shadow.bias = -0.0004;
      key.position.set(center.x + span * 0.22, center.y - span * 0.42, box.max.z + span * 0.55);
      key.target.position.copy(center);
      key.target.updateMatrixWorld();
      const shadow = key.shadow.camera;
      shadow.near = 0.5;
      shadow.far = span * 4;
      shadow.left = -span * 0.55;
      shadow.right = span * 0.55;
      shadow.top = span * 0.55;
      shadow.bottom = -span * 0.55;
      shadow.updateProjectionMatrix();
      fill.position.set(center.x - span * 0.4, center.y + span * 0.2, box.max.z);
      camera.userData.center = center;
      camera.userData.fitHeight = Math.max(size.z, 0.5);
      camera.userData.fitWidth = Math.max(Math.hypot(size.x, size.y), 0.5);
      unregister = register({ canvas, scene, camera });
    }).catch(() => undefined);
    return () => {
      live = false;
      unregister();
      root.traverse((node) => {
        const mesh = node as THREE.Mesh;
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material?.dispose();
      });
    };
  }, [record, register]);
  if (!record) return <p className={styles.gap}>No stored mesh</p>;
  return <canvas ref={canvasRef} />;
}

/** Graph and WFC refined solids. One shared spin turns every mesh together. */
export function ClusterCatalogPage() {
  const load = useClusterCatalog();
  const slots = useRef<SpinSlot[]>([]);
  const register = useCallback((slot: SpinSlot) => {
    slots.current.push(slot);
    return () => { slots.current = slots.current.filter((item) => item !== slot); };
  }, []);
  useEffect(() => {
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    } catch {
      return;
    }
    renderer.setClearColor(0x000000, 1);
    renderer.setPixelRatio(1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    let frame = 0;
    const start = performance.now();
    const clock = playClock();
    const tick = (now: number) => {
      const yaw = Math.PI / 4 + playSeconds(now, start, clock) * 0.16;
      const pitch = 0.58;
      const cos = Math.cos(pitch);
      let fitHeight = 0;
      let fitWidth = 0;
      for (const slot of slots.current) {
        fitHeight = Math.max(fitHeight, slot.camera.userData.fitHeight as number);
        fitWidth = Math.max(fitWidth, slot.camera.userData.fitWidth as number);
      }
      for (const slot of slots.current) {
        const width = Math.max(1, slot.canvas.clientWidth);
        const height = Math.max(1, slot.canvas.clientHeight);
        renderer.setSize(width, height, false);
        const center = slot.camera.userData.center as THREE.Vector3;
        const vertical = (slot.camera.fov * Math.PI) / 360;
        const horizontal = Math.atan(Math.tan(vertical) * (width / height));
        const seenHeight = Math.max(fitHeight, fitHeight * Math.cos(pitch) + fitWidth * Math.sin(pitch) * 0.35);
        const distance = Math.max(seenHeight / (2 * Math.tan(vertical)), fitWidth / (2 * Math.tan(horizontal))) * (1.22 / 1.3);
        slot.camera.aspect = width / height;
        slot.camera.position.set(
          center.x + distance * cos * Math.sin(yaw),
          center.y - distance * cos * Math.cos(yaw),
          center.z + distance * Math.sin(pitch),
        );
        slot.camera.up.set(0, 0, 1);
        slot.camera.lookAt(center);
        slot.camera.updateProjectionMatrix();
        renderer.render(slot.scene, slot.camera);
        const context = slot.canvas.getContext("2d");
        if (!context) continue;
        if (slot.canvas.width !== width || slot.canvas.height !== height) {
          slot.canvas.width = width;
          slot.canvas.height = height;
        }
        context.drawImage(renderer.domElement, 0, 0, width, height);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      renderer.dispose();
    };
  }, []);
  if (load.status !== "ready") return <Unavailable status={load.status} what="the Graph and WFC catalog" />;
  const { clusters } = load.data;
  const columns = [
    { id: "graph-based" as const, label: "Graph" },
    { id: "wave-function-collapse" as const, label: "WFC" },
  ];
  return (
    <div className={styles.catalog} data-publication-class="demo" data-publication-source="clustering-overnight-v1">
      <div className={styles.sheet}>
      <div className={styles.catalogBoard}>
        <div className={styles.head}>
          <span />
          {CATALOG_SIZES.map((size) => <p key={size} className={styles.kicker}>{size}</p>)}
        </div>
        {columns.flatMap((column) => MORPHOLOGIES.map((morphology) => (
          <div key={`${column.id}-${morphology}`} className={styles.row} data-tone={column.id === "graph-based" ? "graph" : "wfc"}>
            <p className={styles.kicker}>{column.label}<span>{morphology}</span></p>
            {CATALOG_SIZES.map((size) => (
              <div key={size} className={styles.cell}>
                <SpinCell record={findCluster(clusters, column.id, morphology, size)} register={register} />
              </div>
            ))}
          </div>
        )))}
      </div>
      </div>
    </div>
  );
}
