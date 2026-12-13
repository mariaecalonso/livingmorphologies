"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { BufferAttribute, BufferGeometry, Color, CylinderGeometry, DoubleSide, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, NoToneMapping, PerspectiveCamera, Plane, Quaternion, Raycaster, ShaderMaterial, SphereGeometry, Vector2, Vector3 } from "three";
import type { CapsulePreviewWorkerReply } from "@/lib/enclosure/capsule-preview.worker";
import { VoidVolume, type AssemblySolid } from "@/components/site/cluster-assembly-layer";
import { SiteContextLayer } from "@/components/enclosure/site-context-layer";
import { RENDER_GROUP_SCALE, placePerspective, storedToWorld, type SiteFrame } from "@/lib/skill5/render-frame";
import context from "@/data/skill5/herald-site.json";
import type { SiteContext } from "@/lib/skill5/site-model";
import { highDcMarkers, centerlineProximityComponents } from "@/lib/enclosure/crawl-coverage-audit";
import { CRAWL_SDF_CONTRACT, CENTERLINE_COMPONENT_COLORS, type CrawlField, type CrawlGrid } from "@/lib/enclosure/crawl-sdf";
import { SOLID_SUPPORT_SPAN, createGrowth, finishGrowthImmediate, growthCenterlineClusterStats, readGrowth, stepGrowth, type GrowthSnapshot, type GrowthState } from "@/lib/enclosure/growth";
import { buildPorousEnvelope, advanceSlime, type PorousEnvelope } from "@/lib/enclosure/porous-envelope";
import { fillOrganismReveal } from "@/lib/enclosure/display-reveal";
import {
  encloseDisplayedNetworkChunked,
  polishDisplayedEnclosureChunked,
  prepareDisplayedEnclosureQuick,
  sealDisplayedPores,
  unifyEnclosureWithTubes,
  writeShellNormals,
  type EnclosureSealZone,
  type UnifiedEnclosureMesh,
} from "@/lib/enclosure/display-shell";
import {
  cacheFromEnvelope,
  envelopeFromCache,
  peekDisplayShellCache,
  readDisplayShellCache,
  writeDisplayShellCache,
} from "@/lib/enclosure/display-shell-cache";
import {
  solidifyDualMembrane,
} from "@/lib/enclosure/solidify-membrane";
import { DISPLAY_POLISH_ID, loadPrimaryShell, SHELL_BUILD_ID } from "@/lib/enclosure/primary-shell-client";
import { fetchFinalDisplayShell, persistFinalDisplayShell } from "@/lib/enclosure/final-display-shell";
import { buildSecondaryEnclosure, type RoomVolume } from "@/lib/enclosure/derived-enclosure";
import type { ProgramSample } from "@/lib/enclosure/program-zoning";
import {
  CATEGORY_OPENNESS,
  defaultCoverage,
  defaultOpenness,
  OPENNESS_RANGES,
  ROOM_COVERAGE,
  type ProgramAssignment,
} from "@/lib/enclosure/program-assignment";
import {
  degreeVolumesFromAssignment,
  paintVoidDegreeField,
  type DegreeVolume,
} from "@/lib/enclosure/void-degree-field";
import { DegreeHoverProbe } from "@/components/enclosure/degree-hover-probe";
import type { ExteriorSurface, PackedSubstrate } from "@/lib/enclosure/substrate";
import type { VeilRelaxation } from "@/lib/enclosure/veil";
import assignmentSeed from "@/data/skill5/enclosure-program-assignment-v1.json";
import zoningSeed from "@/data/skill5/enclosure-program-zoning-v1.json";
import { EnclosureLayersToolbar, type EnclosureLayerState } from "@/components/enclosure/enclosure-layers";
import { loadEnclosureBodies, loadEnclosureBodiesVoid, loadEnclosureSubstrate, warmEnclosurePayloads } from "@/components/enclosure/warm-payloads";

/** Local samples from the stored zoning file — avoids the slow /api/enclosure/program-zoning rebuild. */
function samplesFromZoningFile(): ProgramSample[] {
  const pockets = (zoningSeed as { pockets?: Array<{
    x: number;
    y: number;
    z: number;
    programs?: string[];
    occupancyIds?: string[];
  }> }).pockets ?? [];
  const out: ProgramSample[] = [];
  for (const pocket of pockets) {
    const kind = pocket.programs?.[0];
    if (kind !== "lobby" && kind !== "workspace" && kind !== "gathering") continue;
    out.push({
      x: pocket.x,
      y: pocket.y,
      z: pocket.z,
      kind,
      occupancyId: pocket.occupancyIds?.[0] ?? "",
    });
  }
  return out;
}

/**
 * Full generation budget ≤15s. Keep per-frame work tiny — polish/unify OOMs
 * were crashing the tab when generation kept going.
 */
const STEP_MS = 28;
const STEPS_PER_TICK = 1;
/** Soft ceiling so a lagged tab cannot burn a whole frame catching up. */
const PLAY_FRAME_MS = 5;
/** Seed cast — JSON cluster tuples are number[] at rest, narrowed at use. */
const ASSIGNMENT_SEED = assignmentSeed as unknown as ProgramAssignment;

type PackedMesh = { positions: string; indices: string; programColor?: string | null; occupancyId?: string | null; zoneId?: string | null; zoneName?: string | null; zoneKind?: string | null };
type DisplayBodies = { solids: PackedMesh[]; voidMesh: PackedMesh | null };

export { warmEnclosurePayloads };

function loadSubstrate() {
  return loadEnclosureSubstrate<PackedSubstrate>();
}

function loadBodies() {
  return loadEnclosureBodies<DisplayBodies>();
}

export function EnclosureView({
  layers,
  onLayersChange,
  presentation,
}: {
  layers: EnclosureLayerState;
  onLayersChange: (next: Partial<EnclosureLayerState>) => void;
  /** Chapter page: finished enclosure on the site, aerial approach. The lab stays unchanged. */
  presentation?: "aerial";
}) {
  const {
    showSolid,
    showVoid,
    showEnclosure,
    showGrowth,
    showSite,
    showSupport,
    showSection,
    showZoning,
    showSecondary,
    showDegree,
    showCrawlSurface,
    showCenterlines,
    showCorridors,
    bridgeR,
    includeLongCorridor,
    coverageStallN,
    pruneL,
    teroMu,
    teroIters,
    capsuleRMin,
    capsuleRMax,
    showCapsulePreview,
    showCapsuleGraph,
    capsuleFinalNonce,
  } = layers;
  const [crawlField, setCrawlField] = useState<CrawlField | null>(null);
  const [crawlFieldError, setCrawlFieldError] = useState<string | null>(null);
  const [coverageAudit, setCoverageAudit] = useState<{
    crawlConnectivity?: { componentCount: number; emptyClusters: { id: number; label: string; crawlComponentId: number | null; crawlComponentHasSeed: boolean }[] };
    centerlineEndpointComponents?: number;
    centerlineProximityComponents?: number;
    highDc?: { count: number };
    growth?: { finishReason: string; stepsRun: number; peakAgents: number; initialAgents: number; stops: Record<string, number> };
    corridors?: { fromIsland: number; toIsland: number; lengthFt: number; widthFt: number; path: number[] }[];
  } | null>(null);
  const [capsuleNote, setCapsuleNote] = useState<string | null>(null);
  const crawlStageRef = useRef({ ms: 0, reran: false });
  const growthStageRef = useRef({ ms: 0, reran: false });
  const [packed, setPacked] = useState<PackedSubstrate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [growth, setGrowth] = useState<GrowthState | null>(null);
  const [span, setSpan] = useState<Float32Array | null>(null);
  const [snap, setSnap] = useState<GrowthSnapshot | null>(null);
  const [playing, setPlaying] = useState(false);
  const [revision, setRevision] = useState(0);
  const [veil, setVeil] = useState<VeilRelaxation | null>(null);
  const [veilFrame, setVeilFrame] = useState(0);
  const [relaxing, setRelaxing] = useState(false);
  const [bodies, setBodies] = useState<DisplayBodies | null>(null);
  const [degreeRoom, setDegreeRoom] = useState<string | null>(null);
  const [openness, setOpenness] = useState<Record<string, number>>({});
  const [secondaryNote, setSecondaryNote] = useState<string>("");
  const [programSamples, setProgramSamples] = useState<ProgramSample[]>([]);
  const [assignment, setAssignment] = useState<ProgramAssignment | null>(null);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const [isolate, setIsolate] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const stamp = useRef(0);
  const aerial = presentation === "aerial";
  /** Default loads the saved finished shell; Play flips this off to replay growth. */
  const landOnFinalRef = useRef(true);
  /** Skip tube unify on saved-final land — that path was crashing the tab. */
  const skipTubesRef = useRef(true);

  const [bodiesError, setBodiesError] = useState<string | null>(null);
  const bodiesReady = Boolean(bodies?.voidMesh || bodies?.solids?.length);

  function bootGrowth(surface: ExteriorSurface, seeds: PackedSubstrate["seeds"], openness: Float32Array, spanValues: Float32Array, field = crawlField) {
    const next = field
      ? createGrowth(surface, seeds, openness, spanValues, {
        mode: "crawl-sdf",
        crawl: field,
        coverageStallN,
      })
      : createGrowth(surface, seeds, openness, spanValues, { mode: "graph", coverageStallN });
    setSpan(spanValues);
    setGrowth(next);
    return next;
  }

  useEffect(() => {
    let live = true;
    let solidsReady = false;
    setBodiesError(null);
    /** Void pack first (smaller JSON) so the viewport frames; full solids follow in parallel. */
    const full = loadBodies();
    void loadEnclosureBodiesVoid<DisplayBodies>()
      .then((voidBody) => {
        if (!live || solidsReady || !voidBody.voidMesh) return;
        /** Never overwrite a full pack — void can finish after solids on a warm cache. */
        setBodies((prev) => (prev?.solids?.length ? prev : { solids: [], voidMesh: voidBody.voidMesh }));
      })
      .catch(() => undefined);
    void full
      .then((body) => {
        if (!live) return;
        if (!body.solids?.length && !body.voidMesh) {
          setBodiesError("The building meshes came back empty.");
          setBodies({ solids: [], voidMesh: null });
          return;
        }
        solidsReady = true;
        setBodies(body);
      })
      .catch((reason: unknown) => {
        if (!live) return;
        setBodiesError(reason instanceof Error ? reason.message : "The enclosure display bodies could not be loaded.");
        setBodies({ solids: [], voidMesh: null });
      });
    return () => {
      live = false;
    };
  }, []);

  /** Crawl SDF field for growth projection (BRIDGE_R from the toolbar). */
  useEffect(() => {
    if (!bodiesReady) return undefined;
    let live = true;
    setCrawlFieldError(null);
    const crawlStarted = Date.now();
    crawlStageRef.current = { ms: 0, reran: true };
    void fetch(`/api/enclosure/crawl-field?bridgeR=${encodeURIComponent(String(bridgeR))}&longCorridor=${includeLongCorridor ? "1" : "0"}`)
      .then(async (response) => {
        const body = await response.json() as {
          error?: string;
          bridgeR?: number;
          grid?: CrawlGrid;
          dCrawl?: string;
          dCluster?: string;
          dVoid?: string;
          clusterIds?: string;
          corridorIds?: string | null;
          clusterLabels?: string[];
          corridorsBaked?: CrawlField["corridorsBaked"];
          corridorsSkipped?: CrawlField["corridorsSkipped"];
          includeLongCorridor?: boolean;
        };
        if (!response.ok) throw new Error(body.error || "Crawl field request failed.");
        if (!body.grid || !body.dCrawl || !body.dCluster || !body.dVoid || !body.clusterIds) {
          throw new Error("Crawl field payload was incomplete (need v3: dVoid + clusterIds).");
        }
        if (!live) return;
        const dCrawl = decodeF32(body.dCrawl);
        const dCluster = decodeF32(body.dCluster);
        const dVoid = decodeF32(body.dVoid);
        setCrawlField({
          contract: CRAWL_SDF_CONTRACT,
          grid: body.grid,
          dCluster,
          dVoid,
          dClosed: dCrawl,
          dCrawl,
          clusterIds: decodeU16(body.clusterIds),
          clusterLabels: body.clusterLabels ?? [],
          bridgeR: body.bridgeR ?? bridgeR,
          corridorIds: body.corridorIds ? decodeU8(body.corridorIds) : undefined,
          corridorsBaked: body.corridorsBaked,
          corridorsSkipped: body.corridorsSkipped,
          includeLongCorridor: body.includeLongCorridor === true,
        });
        crawlStageRef.current = { ms: Date.now() - crawlStarted, reran: true };
      })
      .catch((reason: unknown) => {
        if (!live) return;
        setCrawlField(null);
        setCrawlFieldError(reason instanceof Error ? reason.message : "Crawl field could not be loaded.");
      });
    return () => {
      live = false;
    };
  }, [bodiesReady, bridgeR, includeLongCorridor]);

  /** Precomputed coverage audit (islands, corridors, budget) — diagnose script cache. */
  useEffect(() => {
    if (!bodiesReady) return undefined;
    if (!showCenterlines && !showCorridors) return undefined;
    let live = true;
    void fetch(`/api/enclosure/crawl-coverage?bridgeR=${encodeURIComponent(String(bridgeR))}`)
      .then(async (response) => {
        const body = await response.json() as typeof coverageAudit & { error?: string };
        if (!response.ok) throw new Error(body?.error || "Coverage audit missing.");
        if (!live) return;
        setCoverageAudit(body);
      })
      .catch(() => {
        if (!live) return;
        setCoverageAudit(null);
      });
    return () => {
      live = false;
    };
  }, [bodiesReady, bridgeR, showCenterlines, showCorridors]);

  /** Substrate is heavy (multi‑MB JSON). Load it only after the building is on screen. */
  useEffect(() => {
    if (!bodiesReady) return undefined;
    let live = true;
    const handle = window.setTimeout(() => {
      void loadSubstrate()
        .then(async (body) => {
          if (!live) return;
          const surface = unpackSurface(body);
          const spanAll = unpackSpan(body, surface.faceCount);
          setPacked(body);
          if (!live) return;
          /**
           * Wait for crawl field when SDF growth is on; fall back to graph if it fails.
           * Growth boots again when crawlField arrives (effect below).
           */
          if (!crawlField && !crawlFieldError) {
            setPacked(body);
            setSpan(spanAll);
            return;
          }
          const growthStarted = Date.now();
          const next = crawlField
            ? createGrowth(surface, body.seeds, unpackOpenness(body, surface.faceCount), spanAll, {
              mode: "crawl-sdf",
              crawl: crawlField,
              coverageStallN,
            })
            : createGrowth(surface, body.seeds, unpackOpenness(body, surface.faceCount), spanAll, {
              mode: "graph",
              coverageStallN,
            });
          growthStageRef.current = { ms: Date.now() - growthStarted, reran: true };
          setSpan(spanAll);
          setGrowth(next);
          setSnap(readGrowth(next));
          setPlaying(false);
        })
        .catch((reason: unknown) => {
          if (live) setError(reason instanceof Error ? reason.message : "The enclosure substrate could not be built.");
        });
    }, 80);
    return () => {
      live = false;
      window.clearTimeout(handle);
    };
  }, [bodiesReady, crawlField, crawlFieldError, coverageStallN]);

  /** Secondary / degree tubes need assignment + samples once the primary network finishes. */
  const needProgram = showZoning || showSecondary || showDegree || Boolean(snap?.finished);

  useEffect(() => {
    if (!needProgram || assignment || assignmentError) return;
    setAssignment(ASSIGNMENT_SEED);
  }, [assignment, assignmentError, needProgram]);

  useEffect(() => {
    if (Object.keys(openness).length > 0) return;
    const next: Record<string, number> = {};
    for (const id of Object.keys(ROOM_COVERAGE)) next[id] = defaultOpenness(id);
    for (const item of CATEGORY_OPENNESS) next[item.id] = defaultOpenness(item.id);
    setOpenness(next);
  }, [openness]);

  async function moveRoom(occupancyId: string, roomId: string | null) {
    const response = await fetch("/api/enclosure/program-assignment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ occupancyId, roomId }),
    });
    const body = await response.json() as ProgramAssignment & { error?: string };
    if (response.ok && body.clusters) setAssignment(body);
  }

  useEffect(() => {
    if (!needProgram) return;
    if (programSamples.length) return;
    setProgramSamples(samplesFromZoningFile());
  }, [needProgram, programSamples.length]);

  useEffect(() => {
    if (!playing || !growth) return undefined;
    let raf = 0;
    let acc = 0;
    let last = performance.now();
    let paintEvery = 0;
    const tick = (now: number) => {
      acc += Math.min(48, now - last);
      last = now;
      let stepped = 0;
      const deadline = performance.now() + PLAY_FRAME_MS;
      while (
        acc >= STEP_MS
        && stepped < STEPS_PER_TICK
        && !growth.finished
        && performance.now() < deadline
      ) {
        acc -= STEP_MS;
        stepGrowth(growth);
        stepped += 1;
      }
      /** If the tab lagged, drop backlog instead of catching up in one hitch. */
      if (acc > STEP_MS * STEPS_PER_TICK) acc = STEP_MS * STEPS_PER_TICK;
      if (stepped > 0) {
        stamp.current = performance.now();
        paintEvery += 1;
        /** Paint every other step — halves React + reveal work during crawl. */
        if (paintEvery % 2 === 0 || growth.finished) {
          setRevision((value) => value + 1);
        }
        if (growth.finished) {
          setSnap(readGrowth(growth));
          setPlaying(false);
          return;
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [playing, growth]);

  useEffect(() => {
    if (!relaxing || !veil) return undefined;
    const last = veil.frames.length - 1;
    const frame = { current: veilFrame };
    const timer = window.setInterval(() => {
      const next = Math.min(frame.current + 1, last);
      frame.current = next;
      setVeilFrame(next);
      if (next >= last) setRelaxing(false);
    }, 240);
    return () => window.clearInterval(timer);
  }, [relaxing, veil, veilFrame]);

  const play = () => {
    if (!growth) return;
    if (growth.finished) {
      if (!packed) return;
      /** Replay growth from the base shell — do not land on the saved final. */
      landOnFinalRef.current = false;
      /** Tubes stay off — unify was crashing mid-generation. */
      skipTubesRef.current = true;
      const surface = unpackSurface(packed);
      const spanAll = unpackSpan(packed, surface.faceCount);
      const next = bootGrowth(surface, packed.seeds, unpackOpenness(packed, surface.faceCount), spanAll);
      stamp.current = performance.now();
      setSnap(readGrowth(next));
      setVeil(null);
      setVeilFrame(0);
      setRelaxing(false);
      setRevision((value) => value + 1);
      setPlaying(false);
      setSecondaryNote("");
      return;
    }
    if (growth.step === 0) {
      const next = stepGrowth(growth);
      stamp.current = performance.now();
      setSnap(next);
      setRevision((value) => value + 1);
      if (next.finished) {
        setPlaying(false);
        return;
      }
    }
    stamp.current = performance.now();
    setPlaying(true);
  };

  useEffect(() => {
    if (!(showCapsulePreview || showCapsuleGraph) || !growth) return undefined;
    if (growth.tubes.length && growth.finished) return undefined;
    if (growth.finished && !growth.tubes.length) {
      if (!packed) {
        setCapsuleNote("Capsules: failed - no growth substrate to recover centerlines.");
        return undefined;
      }
      landOnFinalRef.current = true;
      skipTubesRef.current = true;
      const surface = unpackSurface(packed);
      const spanAll = unpackSpan(packed, surface.faceCount);
      const next = bootGrowth(surface, packed.seeds, unpackOpenness(packed, surface.faceCount), spanAll);
      setSnap(readGrowth(next));
      setRevision((value) => value + 1);
      setCapsuleNote("Capsules: growing centerlines…");
      return undefined;
    }
    let live = true;
    setPlaying(false);
    setCapsuleNote("Capsules: growing centerlines…");
    const run = () => {
      if (!live) return;
      try {
        const deadline = performance.now() + 40;
        while (!growth.finished && performance.now() < deadline) stepGrowth(growth);
      } catch (reason) {
        setCapsuleNote(`Capsules: failed - ${reason instanceof Error ? reason.message : "growth step error"}`);
        return;
      }
      if (growth.step % 24 === 0 || growth.finished) {
        setSnap(readGrowth(growth));
        setRevision((value) => value + 1);
        setCapsuleNote("Capsules: growing centerlines…");
      }
      if (!growth.finished) {
        window.setTimeout(run, 0);
        return;
      }
      if (!growth.tubes.length) {
        setCapsuleNote("Capsules: failed - growth finished with no centerlines.");
      }
    };
    const handle = window.setTimeout(run, 0);
    return () => {
      live = false;
      window.clearTimeout(handle);
    };
  }, [showCapsulePreview, showCapsuleGraph, growth, packed, crawlField]);

  const beginCrawlPlayRef = useRef<() => void>(() => undefined);
  beginCrawlPlayRef.current = () => {
    if (!growth || growth.finished || playing) return;
    stamp.current = performance.now();
    /**
     * Stay on step 0 for one frame so advanceSlime can plant seed faces.
     * Stepping first skipped seeding and the organism never crawled.
     */
    setSnap(readGrowth(growth));
    setRevision((value) => value + 1);
    setPlaying(true);
  };
  const pause = () => {
    setPlaying(false);
    setRelaxing(false);
  };
  const stepOnce = () => {
    if (playing) return;
    if (!growth || growth.finished) return;
    const next = stepGrowth(growth);
    stamp.current = performance.now();
    setSnap(next);
    setRevision((value) => value + 1);
    if (next.finished) setPlaying(false);
  };
  const reset = () => {
    if (!packed) return;
    /** Reset returns to the saved finished enclosure when one exists. */
    landOnFinalRef.current = true;
    const surface = unpackSurface(packed);
    const spanAll = unpackSpan(packed, surface.faceCount);
    const next = bootGrowth(surface, packed.seeds, unpackOpenness(packed, surface.faceCount), spanAll);
    stamp.current = performance.now();
    setSnap(readGrowth(next));
    setPlaying(false);
    setVeil(null);
    setVeilFrame(0);
    setRelaxing(false);
    setRevision((value) => value + 1);
  };

  return (
    <div className="site-frame site-enclosure-gen-frame" data-enclosure-test="true" data-presentation={aerial ? "aerial" : undefined} data-aerial={aerial ? "overhead" : undefined}>
      {aerial ? null : <header className="site-frame-bar site-enclosure-gen-bar">
        <div className="site-pages site-enclosure-playback" role="toolbar" aria-label="Growth playback">
          <button type="button" className="site-enclosure-icon-btn" aria-label="Play" onClick={play} disabled={!growth || playing}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>
          </button>
          <button type="button" className="site-enclosure-icon-btn" aria-label="Pause" onClick={pause} disabled={!playing}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z" /></svg>
          </button>
          <button
            type="button"
            className="site-enclosure-icon-btn"
            aria-label="Step"
            onClick={stepOnce}
            disabled={!growth || playing || growth.finished}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14l8.5-7zm9.5 0H18v14h-2.5z" /></svg>
          </button>
          <button type="button" className="site-enclosure-icon-btn" aria-label="Reset" onClick={reset} disabled={!growth}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5V2L8 6l4 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z" /></svg>
          </button>
        </div>
        <EnclosureLayersToolbar layers={layers} onChange={onLayersChange} />
      </header>}
      <div className="site-viewport site-enclosure-gen-view">
        {aerial ? null : (
        <div className="site-enclosure-field" aria-hidden="true">
          <svg className="site-enclosure-field-marks" viewBox="0 0 1600 900" preserveAspectRatio="none">
            <defs>
              <radialGradient id="encFieldGlow" cx="50%" cy="48%" r="42%">
                <stop offset="0%" stopColor="rgba(73,215,222,0.12)" />
                <stop offset="100%" stopColor="rgba(73,215,222,0)" />
              </radialGradient>
            </defs>
            <ellipse cx="800" cy="430" rx="520" ry="280" fill="url(#encFieldGlow)" />
            <g fill="none" strokeWidth="1.1">
              <path stroke="rgba(73,215,222,0.22)" d="M40 780 C 260 620, 420 840, 640 700 S 980 520, 1180 610 S 1480 760, 1560 680" />
              <path stroke="rgba(199,126,95,0.18)" d="M60 160 C 280 240, 420 80, 640 180 S 980 340, 1220 220 S 1500 80, 1560 140" />
              <path stroke="rgba(73,215,222,0.12)" d="M120 420 C 340 360, 520 500, 760 430 S 1120 300, 1400 390" />
              <path stroke="rgba(199,126,95,0.1)" strokeDasharray="3 7" d="M180 560 C 400 500, 620 640, 860 560 S 1240 440, 1460 520" />
            </g>
            <g stroke="rgba(232,236,238,0.16)" strokeWidth="1">
              <path d="M70 70 h22 M70 70 v22" />
              <path d="M1530 70 h-22 M1530 70 v22" />
              <path d="M70 830 h22 M70 830 v-22" />
              <path d="M1530 830 h-22 M1530 830 v-22" />
              <circle cx="800" cy="450" r="3.5" fill="rgba(73,215,222,0.4)" stroke="none" />
              <path d="M784 450 h32 M800 434 v32" stroke="rgba(73,215,222,0.35)" />
              <rect x="792" y="442" width="16" height="16" fill="none" stroke="rgba(199,126,95,0.28)" />
            </g>
          </svg>
        </div>
        )}
        {aerial ? null : <div className="site-enclosure-brackets" aria-hidden="true" />}
        {error ? <p className="site-note">{error}</p> : null}
        {bodiesError ? <p className="site-note">{bodiesError}</p> : null}
        {!bodiesReady && !bodiesError ? <p className="site-note">Loading the building…</p> : null}
        {bodiesReady && !growth && !error ? <p className="site-note">Preparing the enclosure…</p> : null}
        {aerial ? null : growth && !playing && !growth.finished && !secondaryNote.includes("Finished") ? (
          <p className="site-note">Preparing the enclosure mesh…</p>
        ) : null}
        {aerial ? null : showCrawlSurface ? (
          <p className="site-note">Crawl surface debug — clusters ∪ (closing ∩ void). BRIDGE_R {bridgeR.toFixed(1)} ft.</p>
        ) : null}
        {aerial ? null : crawlFieldError ? (
          <p className="site-note">Crawl field: {crawlFieldError} — growth falls back to the face graph.</p>
        ) : null}
        {aerial ? null : showCenterlines && growth ? (() => {
          const stats = growthCenterlineClusterStats(growth);
          const proximity = crawlField
            ? centerlineProximityComponents(crawlField, growth.tubes)
            : null;
          const high = crawlField ? highDcMarkers(crawlField, growth.tubes, 0.5) : null;
          const crawlN = coverageAudit?.crawlConnectivity?.componentCount;
          const clusterTotal = crawlField?.clusterLabels.length ?? stats.emptyClusters.length;
          const empty = stats.emptyClusters.length
            ? ` · empty clusters ${stats.emptyClusters.length}/${clusterTotal}`
            : " · all clusters covered";
          return (
            <p className="site-note">
              Centerlines · |dC| max {stats.max.toFixed(3)} · p95 {stats.p95.toFixed(3)} · p99 {stats.p99.toFixed(3)} ft
              · bridge {stats.bridgeCount}
              · endpoint CC {stats.componentCount}
              · proximity CC {proximity?.componentCount ?? "—"}
              · crawl islands {crawlN ?? "—"}
              · |dC|&gt;0.5 markers {high?.count ?? 0}
              {empty}
              · mode {growth.mode}
            </p>
          );
        })() : null}
        {aerial ? null : showCorridors ? (
          <p className="site-note">
            Corridors (proposed, not in growth) · MST through void · width ~BRIDGE_R {bridgeR.toFixed(1)} ft
            · {coverageAudit?.corridors?.length ?? 0} links
            · crawl islands {coverageAudit?.crawlConnectivity?.componentCount ?? "—"}
            {coverageAudit?.corridors?.length
              ? ` · ${coverageAudit.corridors.map((c) => `${c.fromIsland}↔${c.toIsland} ${c.lengthFt.toFixed(0)}ft`).join(" · ")}`
              : coverageAudit ? "" : " · run diagnose-crawl-coverage.ts to cache"}
          </p>
        ) : null}
        {aerial ? null : showCapsulePreview ? (
          <p className="site-note">
            {capsuleNote ?? "Capsules: waiting to build…"}
          </p>
        ) : null}
        {aerial ? null : growth && playing ? <p className="site-note">Growing the enclosure network…</p> : null}
        {aerial ? null : snap?.finished && !playing ? (
          <p className="site-note">{secondaryNote || "Enclosure generation complete."}</p>
        ) : null}
        {bodiesReady || (growth && snap) ? (
          <Crawl
            growth={growth && snap ? growth : null}
            revision={revision}
            playing={playing}
            bodies={bodies}
            showSolid={showSolid || showCenterlines || showCorridors || showCapsulePreview}
            showVoid={showCrawlSurface || showCenterlines || showCorridors || showCapsulePreview ? false : showVoid}
            showEnclosure={showCrawlSurface || showCenterlines || showCorridors || showCapsulePreview ? false : showEnclosure}
            showGrowth={showCrawlSurface || showCenterlines || showCorridors || showCapsulePreview ? false : showGrowth}
            showCrawlSurface={showCrawlSurface}
            showCenterlines={showCenterlines}
            showCorridors={showCorridors}
            showCapsulePreview={showCapsulePreview || showCapsuleGraph}
            showCapsuleGraph={showCapsuleGraph}
            pruneL={pruneL}
            teroMu={teroMu}
            teroIters={teroIters}
            capsuleRMin={capsuleRMin}
            capsuleRMax={capsuleRMax}
            capsuleFinalNonce={capsuleFinalNonce}
            includeLongCorridor={includeLongCorridor}
            onCapsuleNote={setCapsuleNote}
            crawlStageRef={crawlStageRef}
            growthStageRef={growthStageRef}
            corridors={[
              ...(crawlField?.corridorsBaked ?? []),
              ...(showCorridors ? (crawlField?.corridorsSkipped ?? []) : []),
            ]}
            crawlField={crawlField}
            bridgeR={bridgeR}
            showSite={showSite}
            showSupport={showSupport}
            showSection={showSection}
            showZoning={showZoning}
            showSecondary={showSecondary}
            showDegree={showDegree}
            programSamples={programSamples}
            assignment={assignment}
            assignmentError={assignmentError}
            openness={openness}
            degreeRoom={degreeRoom}
            isolate={isolate}
            onSelect={setSelectedId}
            onSecondary={setSecondaryNote}
            onReadyToPlay={() => beginCrawlPlayRef.current()}
            onSettle={(next) => {
              setSnap(next);
              setRevision((value) => value + 1);
            }}
            landOnFinalRef={landOnFinalRef}
            skipTubesRef={skipTubesRef}
            span={span}
            presentFinal={aerial}
          />
        ) : null}
        {aerial ? null : snap?.finished || showZoning || showDegree ? (
          <div className="site-enclosure-coverage-legend" data-tone="terra" aria-hidden="true">
            <span>Enclosure degree e</span>
            <i />
            <em>Low · e→0</em>
            <em>Medium</em>
            <em>High · e→1</em>
          </div>
        ) : null}
        {aerial ? null : snap?.finished && secondaryNote ? <p className="site-note site-enclosure-secondary">{secondaryNote}</p> : null}
        {aerial ? null : snap?.finished ? (
          <DegreePanel
            openness={openness}
            room={degreeRoom}
            onOpenness={(id, value) => setOpenness((current) => ({ ...current, [id]: value }))}
            onRoom={setDegreeRoom}
          />
        ) : null}
        {aerial ? null : showZoning ? (
          <AssignmentLegend
            assignment={assignment}
            error={assignmentError}
            isolate={isolate}
            selectedId={selectedId}
            onIsolate={setIsolate}
            onAssign={moveRoom}
          />
        ) : null}
      </div>
    </div>
  );
}

const SLIME_NOISE = `
float slimeHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float slimeNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(slimeHash(i), slimeHash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(slimeHash(i + vec3(0.0, 1.0, 0.0)), slimeHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(slimeHash(i + vec3(0.0, 0.0, 1.0)), slimeHash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(slimeHash(i + vec3(0.0, 1.0, 1.0)), slimeHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}
float slimeFbm(vec3 p) {
  float value = 0.0;
  float weight = 0.56;
  for (int octave = 0; octave < 3; octave++) {
    value += weight * slimeNoise(p);
    p = p * 2.17 + vec3(7.1, 3.4, 11.2);
    weight *= 0.48;
  }
  return value;
}
`;

const SLIME_SHADE = `
vec3 slimeShade(vec3 n, vec3 world, float fresh) {
  vec3 key = normalize(vec3(0.32, 0.86, 0.22));
  vec3 fill = normalize(vec3(-0.4, 0.15, -0.35));
  vec3 viewDir = normalize(cameraPosition - world);
  float ndl = dot(n, key);
  float wrap = clamp(ndl * 0.42 + 0.34, 0.0, 1.0);
  float sky = clamp(n.y * 0.4 + 0.42, 0.0, 1.0);
  float bounce = clamp(dot(n, fill) * 0.5 + 0.5, 0.0, 1.0);
  float cavity = clamp(wrap * 0.48 + sky * 0.34 + bounce * 0.18, 0.0, 1.0);
  vec3 pale = vec3(0.72, 0.725, 0.71);
  vec3 shade = vec3(0.34, 0.352, 0.342);
  vec3 color = mix(shade, pale, wrap);
  color *= mix(0.36, 1.0, cavity);
  vec3 halfDir = normalize(key + viewDir);
  float spec = pow(max(dot(n, halfDir), 0.0), mix(28.0, 46.0, fresh));
  color += vec3(0.88, 0.89, 0.87) * spec * mix(0.028, 0.08, fresh);
  return color;
}
`;

const ENVELOPE_VERT = `
  attribute float aCover;
  attribute float aAge;
  attribute float aPore;
  attribute float aRim;
  attribute float aSpan;
  attribute float aZoning;
  attribute float aAlong;
  attribute float aMember;
  attribute vec3 aTarget;
  uniform float uScanFront;
  uniform float uScanWidth;
  uniform float uScanDone;
  varying float vCover;
  varying float vAge;
  varying float vPore;
  varying float vRim;
  varying float vSpan;
  varying float vZoning;
  varying float vAlong;
  varying float vMember;
  varying float vScanAxis;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    vec3 n = normalize(normal);
    /** Scan morph on GPU — rest in position, settled shell in aTarget. */
    float axis = position.x * 0.55 + position.z * 0.35 + position.y * 0.2;
    float soft = max(uScanWidth, 0.001);
    float t = 1.0 - smoothstep(uScanFront - soft, uScanFront + soft * 0.45, axis);
    float ease = t * t * (3.0 - 2.0 * t);
    if (uScanDone > 0.5) ease = 1.0;
    vec3 placed = mix(position, aTarget, ease);
    vCover = aCover;
    vAge = aAge;
    vPore = aPore;
    vRim = aRim;
    vSpan = aSpan;
    vZoning = aZoning;
    vAlong = aAlong;
    vMember = aMember;
    vScanAxis = axis;
    vNormal = normalize(normalMatrix * n);
    vWorld = (modelMatrix * vec4(placed, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(placed, 1.0);
  }
`;

// Soft white enclosure shade — one even membrane texture (no facet grain).
const CLUSTER_WHITE = `
vec3 clusterWhite(vec3 n) {
  vec3 normal = normalize(n);
  if (dot(normal, vec3(0.0, 0.0, 1.0)) < 0.0) normal = -normal;
  float lambert = clamp(dot(normal, normalize(vec3(0.38, 0.78, 0.48))), 0.0, 1.0);
  float wrap = clamp(lambert * 0.55 + 0.45, 0.0, 1.0);
  float sky = clamp(normal.y * 0.22 + 0.78, 0.0, 1.0);
  float shadeLit = mix(0.5, 0.78, wrap) * sky;
  return vec3(0.975, 0.975, 0.968) * shadeLit;
}
`;

const ENCLOSURE_SHADE = `
${CLUSTER_WHITE}
vec3 enclosureShade(vec3 n, vec3 world) {
  return clusterWhite(n);
}
float enclosureFront(float cover, vec3 world) {
  return smoothstep(0.08, 0.88, cover);
}
`;

const ENVELOPE_FRAG = `
  precision highp float;
  varying float vCover;
  varying float vAge;
  varying float vPore;
  varying float vRim;
  varying float vSpan;
  varying float vZoning;
  varying float vAlong;
  varying float vMember;
  varying float vScanAxis;
  varying vec3 vNormal;
  varying vec3 vWorld;
  ${SLIME_NOISE}
  ${ENCLOSURE_SHADE}
  uniform float uClip;
  uniform float uCoverage;
  uniform float uTubeReveal;
  uniform float uScanFront;
  uniform float uScanWidth;
  uniform float uScanGlow;
  uniform float uScanDone;
  uniform vec3 uClipOrigin;
  uniform vec3 uClipNormal;
  void main() {
    if (uClip > 0.5 && dot(vWorld - uClipOrigin, uClipNormal) > 0.0) discard;
    /** Grow with the crawl — uncovered membrane stays hidden. */
    if (enclosureFront(vCover, vWorld) < 0.14) discard;
    /** Tubes grow from midspan outward — both tips reach the network together. */
    if (vMember > 0.5 && abs(vAlong - 0.5) * 2.0 > uTubeReveal + 0.02) discard;
    float opened = smoothstep(0.3, 0.95, vAge);
    float threshold = mix(1.02, 0.52, opened);
    if (vRim > 0.5 && opened < 0.4) discard;
    if (vMember < 0.5 && vRim < 0.5 && vPore > threshold) discard;
    vec3 n = normalize(vNormal);
    if (dot(n, normalize(cameraPosition - vWorld)) < 0.0) n = -n;
    vec3 body = enclosureShade(n, vWorld);
    /** Cyan calm-scan band — already-scanned side settles cooler/smoother. */
    if (uScanGlow > 0.01) {
      float d = vScanAxis - uScanFront;
      float width = max(uScanWidth, 0.001);
      float band = exp(-((d * d) / (width * width * 0.42)));
      float passed = 1.0 - smoothstep(-width, width * 0.35, d);
      vec3 scan = vec3(0.286, 0.843, 0.871);
      body = mix(body, scan, band * 0.72 * uScanGlow);
      body = mix(body, body * vec3(0.97, 1.01, 1.03), passed * 0.22 * uScanGlow);
    }
    gl_FragColor = vec4(body, 1.0);
  }
`;

const COAT_VERT = `
  attribute float aCrawl;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying float vCrawl;
  void main() {
    vec3 n = normalize(normal);
    /** Flush on the cluster exterior — no offset film / air gap. */
    vNormal = normalize(normalMatrix * n);
    vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
    vCrawl = aCrawl;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const COAT_FRAG = `
  precision highp float;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying float vCrawl;
  ${CLUSTER_WHITE}
  void main() {
    if (vCrawl < 0.06) discard;
    vec3 n = normalize(vNormal);
    /** Keep shading the same whether the face is front or back. */
    if (dot(n, normalize(cameraPosition - vWorld)) < 0.0) n = -n;
    /** Bright leading tip so the flush crawl reads on the cluster exterior. */
    float tip = 1.0 - smoothstep(0.05, 0.55, vCrawl);
    vec3 ink = clusterWhite(n);
    ink = mix(ink, vec3(1.0, 1.0, 1.0), 0.42 + tip * 0.48);
    gl_FragColor = vec4(ink, 1.0);
  }
`;

const DEPOSIT_VERT = `
  attribute float aDeposit;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying float vDeposit;
  void main() {
    vDeposit = aDeposit;
    vNormal = normalize(normalMatrix * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const DEPOSIT_FRAG = `
  precision highp float;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying float vDeposit;
  ${SLIME_SHADE}
  ${CLUSTER_WHITE}
  void main() {
    vec3 n = normalize(vNormal);
    if (dot(n, normalize(cameraPosition - vWorld)) < 0.0) n = -n;
    vec3 body = mix(clusterWhite(n), slimeShade(n, vWorld, 0.62), clamp(vDeposit, 0.0, 1.0));
    gl_FragColor = vec4(body, 1.0);
  }
`;

const SECONDARY_VERT = `
  attribute vec3 aInk;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying vec3 vInk;
  void main() {
    vInk = aInk;
    vNormal = normalize(normalMatrix * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SECONDARY_FRAG = `
  precision highp float;
  uniform float uClip;
  uniform float uDegree;
  uniform vec3 uClipOrigin;
  uniform vec3 uClipNormal;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying vec3 vInk;
  ${SLIME_NOISE}
  ${ENCLOSURE_SHADE}
  void main() {
    if (uClip > 0.5 && dot(vWorld - uClipOrigin, uClipNormal) > 0.0) discard;
    vec3 silver = enclosureShade(normalize(vNormal), vWorld);
    /** Degree tints the pocket-spanning tubes. */
    gl_FragColor = vec4(mix(silver, vInk, uDegree * 0.42), 1.0);
  }
`;

const SOLID_VERT = `
  attribute float aCrawl;
  attribute float aExterior;
  attribute float aDeposit;
  attribute vec3 aProgram;
  varying float vHide;
  varying float vDeposit;
  varying vec3 vWorld;
  varying vec3 vProgram;
  varying vec3 vNormal;
  void main() {
    vHide = step(0.5, aExterior) * step(0.86, aCrawl);
    vDeposit = aDeposit;
    vProgram = aProgram;
    vNormal = normalize(normalMatrix * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SOLID_FRAG = `
  precision highp float;
  uniform float uClip;
  uniform float uZoning;
  uniform float uShowSolid;
  uniform float uAssigned;
  uniform float uUseRoom;
  uniform float uFade;
  uniform vec3 uRoom;
  uniform vec3 uClipOrigin;
  uniform vec3 uClipNormal;
  varying float vHide;
  varying float vDeposit;
  varying vec3 vWorld;
  varying vec3 vProgram;
  varying vec3 vNormal;
  ${CLUSTER_WHITE}
  void main() {
    if (uShowSolid < 0.5 && vHide > 0.5) discard;
    if (uClip > 0.5 && dot(vWorld - uClipOrigin, uClipNormal) > 0.0) discard;
    if (uZoning > 0.5 && uFade < 0.5) discard;
    if (uFade <= 0.001) discard;
    vec3 n = normalize(vNormal);
    vec3 roomInk = mix(vec3(0.718, 0.698, 0.667), uRoom, uAssigned);
    vec3 zoned = mix(vProgram, roomInk, uUseRoom);
    // Deposited exterior uses the same white body shade as the clusters.
    vec3 base = mix(clusterWhite(n), zoned, uZoning);
    vec3 ink = mix(base, clusterWhite(n), clamp(vDeposit, 0.0, 1.0));
    gl_FragColor = vec4(ink, clamp(uFade, 0.0, 1.0));
  }
`;

function solidFromPacked(mesh: NonNullable<DisplayBodies["solids"]>[number], withNormals: boolean) {
  const geometry = new BufferGeometry();
  const positions = decodeF32(mesh.positions);
  const count = positions.length / 3;
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(decodeU32(mesh.indices), 1));
  if (withNormals) geometry.computeVertexNormals();
  else geometry.setAttribute("normal", new BufferAttribute(new Float32Array(positions.length), 3));
  /** White program ink + zero stubs — TypedArrays start zeroed so skip explicit fills. */
  const program = new Float32Array(positions.length);
  program.fill(1);
  geometry.setAttribute("aProgram", new BufferAttribute(program, 3));
  geometry.setAttribute("aDeposit", new BufferAttribute(new Float32Array(count), 1));
  geometry.setAttribute("aCrawl", new BufferAttribute(new Float32Array(count), 1));
  geometry.setAttribute("aExterior", new BufferAttribute(new Float32Array(count), 1));
  geometry.userData = {
    occupancyId: mesh.occupancyId ?? "",
    zoneId: mesh.zoneId ?? "",
    zoneName: mesh.zoneName ?? "",
    zoneKind: mesh.zoneKind ?? "",
  };
  return geometry;
}

function seatCoat(smoothed: Float32Array, source: Float32Array, faces: Int32Array) {
  for (let vertex = 0; vertex < faces.length; vertex += 1) {
    if (faces[vertex] >= 0) continue;
    const at = vertex * 3;
    smoothed[at] = source[at];
    smoothed[at + 1] = source[at + 1];
    smoothed[at + 2] = source[at + 2];
  }
}

function buildCoat(geometry: BufferGeometry, surface: ExteriorSurface, span: Float32Array | null) {
  /**
   * Flush crawl on the outer cluster table (solid-span growth faces).
   * Cluster solid morphologies are never rewritten — coat owns its own buffer.
   * Void-facing cluster interior is not on this substrate and stays untouched.
   */
  const sourceAttr = geometry.getAttribute("position");
  const source = sourceAttr.array as Float32Array;
  if (!geometry.userData.organismOrigin) {
    geometry.userData.organismOrigin = Float32Array.from(source);
  } else {
    source.set(geometry.userData.organismOrigin as Float32Array);
    sourceAttr.needsUpdate = true;
  }
  const index = geometry.getIndex();
  const indices = index ? Uint32Array.from(index.array) : new Uint32Array();
  if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
  /** Solid-span exterior only — that is the outer table the crawl must cover. */
  const faces = bindCoatFaces(source, surface, span);
  /** Own buffer flush on the solid — no soften here so Play lights up immediately. */
  const coatPositions = Float32Array.from(source);
  const coat = new BufferGeometry();
  coat.setAttribute("position", new BufferAttribute(coatPositions, 3));
  coat.setIndex(geometry.getIndex());
  const normals = geometry.getAttribute("normal");
  if (normals) coat.setAttribute("normal", normals);
  else coat.computeVertexNormals();
  coat.setAttribute("aCrawl", new BufferAttribute(new Float32Array(source.length / 3), 1));
  if (!geometry.getAttribute("aCrawl")) {
    geometry.setAttribute("aCrawl", new BufferAttribute(new Float32Array(source.length / 3), 1));
  }
  const exterior = new Float32Array(source.length / 3);
  for (let vertex = 0; vertex < faces.length; vertex += 1) exterior[vertex] = faces[vertex] >= 0 ? 1 : 0;
  geometry.setAttribute("aExterior", new BufferAttribute(exterior, 1));
  return { geometry: coat, faces, solid: geometry };
}

/** Smooth the enclosure coat on the outer table only — solids stay morphologically intact. */
function softenOuterEnclosureSkin(
  positions: Float32Array,
  indices: Uint32Array,
  outer: Uint8Array,
  passes: number,
  maxDrift: number,
) {
  const links = shellLinks(indices, positions.length / 3);
  const source = positions.slice();
  const next = new Float32Array(positions.length);
  const vertexCount = outer.length;
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const at = vertex * 3;
      if (!outer[vertex] || links.offset[vertex] === links.offset[vertex + 1]) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      let count = 0;
      for (let index = links.offset[vertex]; index < links.offset[vertex + 1]; index += 1) {
        const neighbor = links.neighbors[index];
        if (!outer[neighbor]) continue;
        const nAt = neighbor * 3;
        x += positions[nAt];
        y += positions[nAt + 1];
        z += positions[nAt + 2];
        count += 1;
      }
      if (count === 0) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      x /= count;
      y /= count;
      z /= count;
      let dx = (x - positions[at]) * 0.68;
      let dy = (y - positions[at + 1]) * 0.68;
      let dz = (z - positions[at + 2]) * 0.68;
      const step = Math.hypot(dx, dy, dz);
      if (step > 0.42) {
        const scale = 0.42 / step;
        dx *= scale;
        dy *= scale;
        dz *= scale;
      }
      let nx = positions[at] + dx;
      let ny = positions[at + 1] + dy;
      let nz = positions[at + 2] + dz;
      const drift = Math.hypot(nx - source[at], ny - source[at + 1], nz - source[at + 2]);
      if (drift > maxDrift) {
        const scale = maxDrift / drift;
        nx = source[at] + (nx - source[at]) * scale;
        ny = source[at + 1] + (ny - source[at + 1]) * scale;
        nz = source[at + 2] + (nz - source[at + 2]) * scale;
      }
      next[at] = nx;
      next[at + 1] = ny;
      next[at + 2] = nz;
    }
    positions.set(next);
  }
}

function paintCoatCrawl(
  coat: { geometry: BufferGeometry; faces: Int32Array; solid: BufferGeometry },
  growth: GrowthState,
) {
  const crawl = coat.geometry.getAttribute("aCrawl");
  const solidCrawl = coat.solid.getAttribute("aCrawl");
  const values = crawl.array as Float32Array;
  const solidValues = solidCrawl.array as Float32Array;
  const { covered, coveredAt, deposit, step, finished } = growth;
  for (let vertex = 0; vertex < coat.faces.length; vertex += 1) {
    const face = coat.faces[vertex];
    if (face < 0) {
      values[vertex] = 0;
      solidValues[vertex] = 0;
      continue;
    }
    const strength = deposit[face] ?? 0;
    const on = covered[face] || strength >= 0.08;
    if (!on) {
      values[vertex] = 0;
      solidValues[vertex] = 0;
      continue;
    }
    /** Finished enclosure locks to a full flush skin on the cluster face. */
    if (finished) {
      values[vertex] = 1;
      solidValues[vertex] = 1;
      continue;
    }
    const age = coveredAt[face] >= 0 ? step - coveredAt[face] : 0;
    const body = Math.min(1, Math.max(covered[face] ? 0.72 : 0, strength / 2.2));
    const leading = age <= 8 ? (1 - age / 9) * 0.35 : 0;
    const value = Math.min(1, body + leading);
    values[vertex] = value;
    solidValues[vertex] = value;
  }
  crawl.needsUpdate = true;
  solidCrawl.needsUpdate = true;
}

const SUPPORT_VERT = `
  attribute float aSupport;
  attribute float aCovered;
  varying float vSupport;
  varying float vCovered;
  void main() {
    vSupport = aSupport;
    vCovered = aCovered;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SUPPORT_FRAG = `
  precision highp float;
  varying float vSupport;
  varying float vCovered;
  void main() {
    vec3 solid = vec3(1.0, 1.0, 1.0);
    vec3 across = vec3(0.2, 0.78, 0.74);
    vec3 color = mix(solid, across, step(0.5, vSupport));
    gl_FragColor = vec4(color * mix(0.22, 1.0, step(0.5, vCovered)), 1.0);
  }
`;

const FALLBACK_CRAWL_FRAG = `
  precision highp float;
  varying float vSupport;
  varying float vCovered;
  ${CLUSTER_WHITE}
  void main() {
    if (vCovered < 0.08) discard;
    if (vSupport > 0.5) discard;
    vec3 n = vec3(0.2, 0.9, 0.3);
    gl_FragColor = vec4(clusterWhite(n) * (0.92 + vCovered * 0.18), 1.0);
  }
`;

function buildSupportMesh(surface: ExteriorSurface, span: Float32Array | null) {
  const count = surface.faceCount;
  const positions = new Float32Array(count * 18);
  const support = new Float32Array(count * 6);
  const covered = new Float32Array(count * 6);
  const quad = [0, 1, 2, 0, 2, 3];
  for (let face = 0; face < count; face += 1) {
    const corner = face * 12;
    const kind = (span?.[face] ?? 0) < SOLID_SUPPORT_SPAN ? 0 : 1;
    for (let vertex = 0; vertex < 6; vertex += 1) {
      const source = quad[vertex];
      const at = (face * 6 + vertex) * 3;
      positions[at] = surface.corners[corner + source * 3];
      positions[at + 1] = surface.corners[corner + source * 3 + 1];
      positions[at + 2] = surface.corners[corner + source * 3 + 2];
      support[face * 6 + vertex] = kind;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aSupport", new BufferAttribute(support, 1));
  geometry.setAttribute("aCovered", new BufferAttribute(covered, 1));
  return geometry;
}

function bindCoatFaces(positions: Float32Array, surface: ExteriorSurface, span: Float32Array | null) {
  const faces = new Int32Array(positions.length / 3).fill(-1);
  if (!span) return faces;
  /** Wider cell so welded display solids still find solid-span growth faces. */
  const cell = 12;
  const buckets = new Map<string, number[]>();
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 1) > 0.55) continue;
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${Math.floor(z / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    if (list.length < 36) list.push(face);
  }
  const maxDist = 14 * 14;
  for (let vertex = 0; vertex < faces.length; vertex += 1) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let best = maxDist;
    let chosen = -1;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const list = buckets.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
          if (!list) continue;
          for (let index = 0; index < list.length; index += 1) {
            const face = list[index];
            const distance = (surface.centers[face * 3] - x) ** 2
              + (surface.centers[face * 3 + 1] - y) ** 2
              + (surface.centers[face * 3 + 2] - z) ** 2;
            if (distance >= best) continue;
            best = distance;
            chosen = face;
          }
        }
      }
    }
    faces[vertex] = chosen;
  }
  return faces;
}

function ignoreRaycast() {
  return undefined;
}

function DegreePanel({
  openness,
  room,
  onOpenness,
  onRoom,
}: {
  openness: Record<string, number>;
  room: string | null;
  onOpenness: (id: string, value: number) => void;
  onRoom: (id: string | null) => void;
}) {
  const rows = [...OPENNESS_RANGES, ...CATEGORY_OPENNESS];
  return (
    <div className="site-enclosure-degree">
      <p className="site-note">Enclosure degree. High cover shrinks network pockets near that room and densifies secondary. Assignments stay editable.</p>
      {rows.map((item) => {
        const open = openness[item.id] ?? defaultOpenness(item.id);
        const coverage = Math.max(0, Math.min(1, 1 - open));
        const target = defaultCoverage(item.id);
        return (
          <label key={item.id}>
            <button type="button" aria-pressed={room === item.id} onClick={() => onRoom(room === item.id ? null : item.id)}>
              {item.name}
            </button>
            <span>{Math.round(coverage * 100)}% cover · target {Math.round(target * 100)}%</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(coverage * 100)}
              onChange={(event) => onOpenness(item.id, 1 - Number(event.target.value) / 100)}
            />
          </label>
        );
      })}
    </div>
  );
}

function AssignmentLegend({
  assignment,
  error,
  isolate,
  selectedId,
  onIsolate,
  onAssign,
}: {
  assignment: ProgramAssignment | null;
  error: string | null;
  isolate: string | null;
  selectedId: string | null;
  onIsolate: (roomId: string | null) => void;
  onAssign: (occupancyId: string, roomId: string | null) => void;
}) {
  const selected = assignment?.clusters.find((cluster) => cluster.occupancyId === selectedId) ?? null;
  const choices = selected ? assignment?.rooms.filter((room) => selected.kinds.includes(room.kind)) ?? [] : [];
  return (
    <div className="site-enclosure-legend">
      <p className="site-note">Assignments stay editable. The secondary enclosure reads the room behind each surface. {assignment ? `${assignment.emptyZones} empty zoning regions stay unassigned.` : "Empty zoning regions stay unassigned."}</p>
      {error ? <p className="site-note">{error}</p> : null}
      {!assignment && !error ? <p className="site-note">Scoring the placed clusters.</p> : null}
      {assignment?.rooms.map((room) => (
        <button key={room.id} type="button" aria-pressed={isolate === room.id} onClick={() => onIsolate(isolate === room.id ? null : room.id)}>
          <i style={{ background: room.color }} />
          {room.name} · {room.count}
        </button>
      ))}
      {selected ? (
        <div className="site-enclosure-adjust">
          <p className="site-note">{selected.occupancyId}. {selected.reason}</p>
          {choices.map((room) => (
            <button key={room.id} type="button" aria-pressed={selected.roomId === room.id} onClick={() => onAssign(selected.occupancyId, room.id)}>
              {room.name}
            </button>
          ))}
          <button type="button" onClick={() => onAssign(selected.occupancyId, null)}>Clear</button>
        </div>
      ) : <p className="site-note">Select a volume to move its room. A room can use more than one cluster.</p>}
    </div>
  );
}

function Crawl({
  growth,
  revision,
  playing,
  bodies,
  showSolid,
  showVoid,
  showEnclosure,
  showGrowth,
  showCrawlSurface,
  showCenterlines,
  showCorridors,
  showCapsulePreview,
  showCapsuleGraph,
  pruneL,
  teroMu,
  teroIters,
  capsuleRMin,
  capsuleRMax,
  capsuleFinalNonce,
  includeLongCorridor,
  onCapsuleNote,
  crawlStageRef,
  growthStageRef,
  corridors,
  crawlField,
  bridgeR,
  showSite,
  showSupport,
  showSection,
  showZoning,
  showSecondary,
  showDegree,
  programSamples,
  assignment,
  assignmentError,
  openness,
  degreeRoom,
  isolate,
  onSelect,
  onSecondary,
  onReadyToPlay,
  onSettle,
  landOnFinalRef,
  skipTubesRef,
  span,
  presentFinal = false,
}: {
  growth: GrowthState | null;
  revision: number;
  playing: boolean;
  bodies: DisplayBodies | null;
  showSolid: boolean;
  showVoid: boolean;
  showEnclosure: boolean;
  showGrowth: boolean;
  showCrawlSurface: boolean;
  showCenterlines: boolean;
  showCorridors: boolean;
  showCapsulePreview: boolean;
  showCapsuleGraph: boolean;
  pruneL: number;
  teroMu: number;
  teroIters: number;
  capsuleRMin: number;
  capsuleRMax: number;
  capsuleFinalNonce: number;
  includeLongCorridor: boolean;
  onCapsuleNote: (note: string | null) => void;
  crawlStageRef: MutableRefObject<{ ms: number; reran: boolean }>;
  growthStageRef: MutableRefObject<{ ms: number; reran: boolean }>;
  corridors: { fromIsland: number; toIsland: number; lengthFt: number; widthFt: number; path: number[] }[];
  crawlField: CrawlField | null;
  bridgeR: number;
  showSite: boolean;
  showSupport: boolean;
  showSection: boolean;
  showZoning: boolean;
  showSecondary: boolean;
  showDegree: boolean;
  programSamples: ProgramSample[];
  assignment: ProgramAssignment | null;
  assignmentError: string | null;
  openness: Record<string, number>;
  degreeRoom: string | null;
  isolate: string | null;
  onSelect: (occupancyId: string) => void;
  onSecondary: (note: string) => void;
  onReadyToPlay: () => void;
  onSettle: (snap: GrowthSnapshot) => void;
  landOnFinalRef: MutableRefObject<boolean>;
  skipTubesRef: MutableRefObject<boolean>;
  span: Float32Array | null;
  presentFinal?: boolean;
}) {
  // Frame the visible solids + void when ready; fall back to the growth surface until then.
  const bounds = useMemo(() => {
    const fromBodies = boundsOfBodies(bodies);
    if (fromBodies) return fromBodies;
    if (growth) return boundsOf(growth.surface);
    return { center: new Vector3(0, 0, 0), radius: 40 };
  }, [bodies, growth]);
  // Prefer body bounds once solids/void exist so open always lands on the building.
  const aimToken = bodies?.solids?.length || bodies?.voidMesh ? "bodies" : "surface";
  const clipOrigin = useMemo(() => {
    const world = storedToWorld(bounds.center.x, bounds.center.y, bounds.center.z);
    return new Vector3(world.x, world.y, world.z);
  }, [bounds]);
  const clipNormal = useMemo(() => new Vector3(1, 0, 0), []);
  const [envelope, setEnvelope] = useState<PorousEnvelope | null>(null);
  const [shellStatus, setShellStatus] = useState<string | null>(null);
  const [crawlGeometry, setCrawlGeometry] = useState<BufferGeometry | null>(null);
  const [crawlStatus, setCrawlStatus] = useState<string | null>(null);
  const centerlineLayers = useMemo(() => {
    if (!showCenterlines || !growth?.tubes.length) return [] as { geometry: BufferGeometry; color: string }[];
    const proximity = crawlField
      ? centerlineProximityComponents(crawlField, growth.tubes)
      : growthCenterlineClusterStats(growth);
    const built: { geometry: BufferGeometry; color: string }[] = [];
    growth.tubes.forEach((tube, tubeIndex) => {
      const pts = tube.points;
      if (pts.length < 6) return;
      const componentId = proximity.tubeComponent[tubeIndex] ?? -1;
      const color = componentId >= 0
        ? (proximity.components[componentId]?.color
          ?? CENTERLINE_COMPONENT_COLORS[componentId % CENTERLINE_COMPONENT_COLORS.length])
        : "#666666";
      const segments = new Float32Array((pts.length / 3 - 1) * 6);
      let cursor = 0;
      for (let i = 0; i + 5 < pts.length; i += 3) {
        segments[cursor++] = pts[i];
        segments[cursor++] = pts[i + 1];
        segments[cursor++] = pts[i + 2];
        segments[cursor++] = pts[i + 3];
        segments[cursor++] = pts[i + 4];
        segments[cursor++] = pts[i + 5];
      }
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(segments, 3));
      built.push({ geometry, color });
    });
    return built;
  }, [growth, revision, showCenterlines, crawlField]);
  useEffect(() => () => {
    for (const layer of centerlineLayers) layer.geometry.dispose();
  }, [centerlineLayers]);

  const highDcPoints = useMemo(() => {
    if (!showCenterlines || !growth?.tubes.length || !crawlField) return null as Float32Array | null;
    const { markers } = highDcMarkers(crawlField, growth.tubes, 0.5);
    if (!markers.length) return null;
    const positions = new Float32Array(markers.length * 3);
    markers.forEach((marker, index) => {
      positions[index * 3] = marker.x;
      positions[index * 3 + 1] = marker.y;
      positions[index * 3 + 2] = marker.z;
    });
    return positions;
  }, [growth, revision, showCenterlines, crawlField]);

  const highDcGeometry = useMemo(() => {
    if (!highDcPoints) return null;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(highDcPoints, 3));
    return geometry;
  }, [highDcPoints]);
  useEffect(() => () => {
    highDcGeometry?.dispose();
  }, [highDcGeometry]);

  const corridorLayers = useMemo(() => {
    if (!showCorridors || !corridors.length) return [] as { geometry: BufferGeometry; color: string }[];
    return corridors.map((corridor, index) => {
      const pts = corridor.path;
      const segments = new Float32Array(Math.max(0, pts.length / 3 - 1) * 6);
      let cursor = 0;
      for (let i = 0; i + 5 < pts.length; i += 3) {
        segments[cursor++] = pts[i];
        segments[cursor++] = pts[i + 1];
        segments[cursor++] = pts[i + 2];
        segments[cursor++] = pts[i + 3];
        segments[cursor++] = pts[i + 4];
        segments[cursor++] = pts[i + 5];
      }
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(segments, 3));
      return {
        geometry,
        color: CENTERLINE_COMPONENT_COLORS[index % CENTERLINE_COMPONENT_COLORS.length],
      };
    });
  }, [showCorridors, corridors]);
  useEffect(() => () => {
    for (const layer of corridorLayers) layer.geometry.dispose();
  }, [corridorLayers]);

  const [capsuleGeometry, setCapsuleGeometry] = useState<BufferGeometry | null>(null);
  const [capsuleGraphGeometry, setCapsuleGraphGeometry] = useState<BufferGeometry | null>(null);
  const [capsulePreviewGraph, setCapsulePreviewGraph] = useState<{
    nodes: number[][];
    edges: number[][];
  } | null>(null);
  const capsuleWorkerRef = useRef<Worker | null>(null);
  const capsuleRequestRef = useRef(0);
  const lastFinalNonce = useRef(capsuleFinalNonce);
  useEffect(() => {
    if (!showCapsulePreview) {
      setCapsuleGeometry((current) => {
        current?.dispose();
        return null;
      });
      setCapsuleGraphGeometry((current) => {
        current?.dispose();
        return null;
      });
      setCapsulePreviewGraph(null);
      onCapsuleNote(null);
      return undefined;
    }
    if (!growth?.tubes.length) {
      setCapsuleGeometry((current) => {
        current?.dispose();
        return null;
      });
      onCapsuleNote(
        growth?.finished
          ? "Capsules: waiting for centerlines…"
          : "Capsules: growing centerlines…",
      );
      return undefined;
    }
    if (!growth.finished) {
      onCapsuleNote("Capsules: growing centerlines…");
      return undefined;
    }
    const mode = capsuleFinalNonce !== lastFinalNonce.current ? "final" : "preview";
    lastFinalNonce.current = capsuleFinalNonce;
    if (mode === "preview") {
      setCapsuleGeometry((current) => {
        current?.dispose();
        return null;
      });
    }
    let live = true;
    const requestId = capsuleRequestRef.current + 1;
    capsuleRequestRef.current = requestId;
    capsuleWorkerRef.current?.terminate();
    capsuleWorkerRef.current = null;
    onCapsuleNote(mode === "final" ? "Capsules: building final mesh…" : "Capsules: updating preview…");
    const visitedClusterIds: number[] = [];
    for (let id = 1; id < growth.clusterVisited.length; id += 1) {
      if (growth.clusterVisited[id]) visitedClusterIds.push(id);
    }
    const payload = {
      bridgeR,
      pruneL,
      includeLongCorridor,
      mu: teroMu,
      teroIters,
      rMin: capsuleRMin,
      rMax: capsuleRMax,
      mode,
      visitedClusterIds,
      tubes: growth.tubes.map((tube) => ({ radius: tube.radius, points: tube.points })),
    };
    const applyBody = (body: {
      error?: string;
      positions?: string;
      normals?: string;
      indices?: string;
      voxelSizeFt?: number;
      triangleCount?: number;
      totalMs?: number;
      warning?: string | null;
      edgeCount?: number;
      nodeCount?: number;
      graphComponents?: number;
      meshComponents?: number;
      centerlineComponents?: number;
      graphSource?: string;
      mode?: string;
      belowThreshold?: number;
      afterTero?: { removedByD?: number; belowThreshold?: number };
      stages?: { name: string; ms: number; cached: boolean }[];
      reran?: string[];
      graph?: { nodes?: number[][]; edges?: number[][] };
    }) => {
      if (!live || capsuleRequestRef.current !== requestId) return;
      const graph = body.graph;
      if (!graph?.nodes?.length || !graph.edges?.length) {
        throw new Error("build returned an empty graph");
      }
      setCapsulePreviewGraph({ nodes: graph.nodes, edges: graph.edges });
      if (mode === "final") {
        if (!body.positions || !body.indices || !body.triangleCount) {
          throw new Error("final build returned an empty mesh");
        }
        const geometry = new BufferGeometry();
        geometry.setAttribute("position", new BufferAttribute(decodeF32(body.positions), 3));
        if (body.normals) geometry.setAttribute("normal", new BufferAttribute(decodeF32(body.normals), 3));
        geometry.setIndex(new BufferAttribute(decodeU32(body.indices), 1));
        setCapsuleGeometry((current) => {
          current?.dispose();
          return geometry;
        });
      }
      const nodeAt = new Map<number, [number, number, number]>();
      for (const row of graph.nodes) nodeAt.set(row[0], [row[1], row[2], row[3]]);
      let minFlux = Infinity;
      let maxFlux = -Infinity;
      for (const edge of graph.edges) {
        const q = edge[2] ?? 0;
        minFlux = Math.min(minFlux, q);
        maxFlux = Math.max(maxFlux, q);
      }
      const fluxSpan = Math.max(maxFlux - minFlux, 1e-6);
      const positions = new Float32Array(graph.edges.length * 6);
      const colors = new Float32Array(graph.edges.length * 6);
      let cursor = 0;
      for (const edge of graph.edges) {
        const a = nodeAt.get(edge[0]);
        const b = nodeAt.get(edge[1]);
        if (!a || !b) continue;
        const t = Math.max(0, Math.min(1, ((edge[2] ?? 0) - minFlux) / fluxSpan));
        const r = 0.78 * (1 - t) + 0.29 * t;
        const g = 0.49 * (1 - t) + 0.84 * t;
        const bl = 0.37 * (1 - t) + 0.87 * t;
        positions[cursor] = a[0];
        positions[cursor + 1] = a[1];
        positions[cursor + 2] = a[2];
        colors[cursor] = r;
        colors[cursor + 1] = g;
        colors[cursor + 2] = bl;
        positions[cursor + 3] = b[0];
        positions[cursor + 4] = b[1];
        positions[cursor + 5] = b[2];
        colors[cursor + 3] = r;
        colors[cursor + 4] = g;
        colors[cursor + 5] = bl;
        cursor += 6;
      }
      const graphGeometry = new BufferGeometry();
      graphGeometry.setAttribute("position", new BufferAttribute(positions.subarray(0, cursor), 3));
      graphGeometry.setAttribute("color", new BufferAttribute(colors.subarray(0, cursor), 3));
      setCapsuleGraphGeometry((current) => {
        current?.dispose();
        return graphGeometry;
      });
      const stageText = (body.stages ?? [])
        .map((stage) => `${stage.name} ${stage.cached ? "cached" : `${stage.ms}ms`}`)
        .join(" · ");
      const reran = body.reran?.length ? body.reran.join(", ") : "none";
      const nodes = body.nodeCount ?? 0;
      const edges = body.edgeCount ?? 0;
      const below = body.belowThreshold ?? body.afterTero?.belowThreshold ?? 0;
      const removed = body.afterTero?.removedByD ?? 0;
      const warn = body.warning ? ` ${body.warning}` : "";
      const upstream = `crawl field ${crawlStageRef.current.ms}ms · growth ${growthStageRef.current.ms}ms`;
      if (mode === "final") {
        onCapsuleNote(
          `Capsules: final ${body.triangleCount} tris in ${((body.totalMs ?? 0) / 1000).toFixed(1)}s`
          + ` · voxel ${(body.voxelSizeFt ?? 0).toFixed(2)} ft.`
          + ` Reran ${reran}. ${upstream} · ${stageText}.`
          + ` Graph ${nodes} nodes / ${edges} edges · Tero removed ${removed} · below D ${below}`
          + ` · graph CC ${body.graphComponents ?? "—"} · centerline CC ${body.centerlineComponents ?? "—"}`
          + ` · mesh CC ${body.meshComponents ?? "—"} · ${body.graphSource ?? "graph"}.`
          + warn,
        );
      } else {
        onCapsuleNote(
          `Capsules: preview ${((body.totalMs ?? 0) / 1000).toFixed(2)}s.`
          + ` Reran ${reran}. ${upstream} · ${stageText}.`
          + ` Graph ${nodes} nodes / ${edges} edges · Tero removed ${removed} · below D ${below}`
          + ` · graph CC ${body.graphComponents ?? "—"} · centerline CC ${body.centerlineComponents ?? "—"}`
          + ` · ${body.graphSource ?? "graph"}.`,
        );
      }
    };
    const fail = (reason: unknown) => {
      if (!live || capsuleRequestRef.current !== requestId) return;
      const message = reason instanceof Error ? reason.message : "Capsule preview failed.";
      onCapsuleNote(`Capsules: failed - ${message}`);
    };
    try {
      const worker = new Worker(
        new URL("../../lib/enclosure/capsule-preview.worker.ts", import.meta.url),
        { type: "module" },
      );
      capsuleWorkerRef.current = worker;
      worker.onmessage = (event: MessageEvent<CapsulePreviewWorkerReply>) => {
        if (event.data.id !== requestId) return;
        try {
          if (!event.data.ok) {
            const err = event.data.body as { error?: string } | null;
            throw new Error(event.data.error || err?.error || "Capsule preview failed.");
          }
          applyBody(event.data.body as Parameters<typeof applyBody>[0]);
        } catch (reason) {
          fail(reason);
        } finally {
          worker.terminate();
          if (capsuleWorkerRef.current === worker) capsuleWorkerRef.current = null;
        }
      };
      worker.onerror = () => fail(new Error("Capsule preview worker failed."));
      worker.postMessage({ id: requestId, body: payload });
    } catch {
      void fetch("/api/enclosure/capsule-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
        .then(async (response) => {
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || "Capsule preview failed.");
          applyBody(body);
        })
        .catch(fail);
    }
    return () => {
      live = false;
      capsuleWorkerRef.current?.terminate();
      capsuleWorkerRef.current = null;
    };
  }, [showCapsulePreview, growth?.finished, growth?.tubes.length, playing, bridgeR, pruneL, teroMu, teroIters, capsuleRMin, capsuleRMax, capsuleFinalNonce, includeLongCorridor, onCapsuleNote]);
  useEffect(() => () => {
    capsuleWorkerRef.current?.terminate();
    capsuleWorkerRef.current = null;
  }, []);
  useEffect(() => () => {
    capsuleGeometry?.dispose();
  }, [capsuleGeometry]);
  useEffect(() => () => {
    capsuleGraphGeometry?.dispose();
  }, [capsuleGraphGeometry]);
  /** Local bump for in-place pore / catch-up / polish updates (parent `revision` is growth-only). */
  const [shellTick, setShellTick] = useState(0);
  /** Cyan calm-scan while the smoothing morph plays (generation beat). */
  const [polishScan, setPolishScan] = useState(false);
  const [unified, setUnified] = useState<UnifiedEnclosureMesh | null>(null);
  const tubeBuiltKey = useRef<string | null>(null);
  const envelopeRef = useRef<PorousEnvelope | null>(null);
  envelopeRef.current = envelope;
  const growthSessionRef = useRef(0);
  const growthIdentityRef = useRef<GrowthState | null>(null);
  const baseReadySessionRef = useRef(-1);
  const polishedSessionRef = useRef(-1);
  const catchUpRafRef = useRef(0);
  type PolishedShell = PorousEnvelope & {
    _poreBase?: Float32Array;
    _poreStamp?: string;
    _polishRest?: Float32Array;
  };
  /** New growth object = new generation session (Play / Reset / first load). */
  if (growth !== growthIdentityRef.current) {
    growthIdentityRef.current = growth;
    growthSessionRef.current += 1;
    polishedSessionRef.current = -1;
    baseReadySessionRef.current = -1;
  }
  /** Debug crawl surface: clusters ∪ (closing ∩ void) for the current BRIDGE_R. */
  useEffect(() => {
    if (!showCrawlSurface) {
      setCrawlGeometry((current) => {
        current?.dispose();
        return null;
      });
      setCrawlStatus(null);
      return undefined;
    }
    let live = true;
    setCrawlStatus("Building crawl surface…");
    const timer = window.setTimeout(() => {
      void fetch(`/api/enclosure/crawl-surface?bridgeR=${encodeURIComponent(String(bridgeR))}`)
        .then(async (response) => {
          const body = await response.json() as {
            error?: string;
            positions?: string;
            normals?: string;
            indices?: string;
            triangleCount?: number;
            cell?: number;
          };
          if (!response.ok) throw new Error(body.error || "Crawl surface request failed.");
          if (!body.positions || !body.normals || !body.indices) throw new Error("Crawl surface payload was incomplete.");
          if (!live) return;
          const geometry = new BufferGeometry();
          geometry.setAttribute("position", new BufferAttribute(decodeF32(body.positions), 3));
          geometry.setAttribute("normal", new BufferAttribute(decodeF32(body.normals), 3));
          geometry.setIndex(new BufferAttribute(decodeU32(body.indices), 1));
          geometry.computeBoundingSphere();
          setCrawlGeometry((current) => {
            current?.dispose();
            return geometry;
          });
          setCrawlStatus(
            `Crawl surface · ${body.triangleCount ?? 0} tris · cell ${body.cell?.toFixed?.(2) ?? "?"} ft · BRIDGE_R ${bridgeR.toFixed(1)} ft`,
          );
        })
        .catch((reason: unknown) => {
          if (!live) return;
          setCrawlGeometry((current) => {
            current?.dispose();
            return null;
          });
          setCrawlStatus(reason instanceof Error ? reason.message : "Crawl surface could not be built.");
        });
    }, 40);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [showCrawlSurface, bridgeR]);

  /**
   * Phase 1 — default lands the disk-saved finished shell only (no polish / tubes).
   * Play clears landOnFinal so this loads the base and starts the crawl.
   */
  useEffect(() => {
    if (!growth || !span) {
      setEnvelope(null);
      setShellStatus(null);
      return undefined;
    }
    const session = growthSessionRef.current;
    const wantFinal = landOnFinalRef.current;
    let live = true;
    const yieldFrame = () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
      });
    const zones = () => workspaceSealZones(assignment, openness);

    const landFinished = async (
      shell: PolishedShell,
      poreBase: Float32Array,
      opts?: { persist?: boolean; note?: string; markPolished?: boolean },
    ) => {
      /** Capsule preview needs a real crawl; finishGrowthImmediate leaves tubes empty. */
      const settled = showCapsulePreview && !growth.tubes.length
        ? readGrowth(growth)
        : finishGrowthImmediate(growth);
      shell._poreBase = poreBase;
      shell.basePore = poreBase;
      if (shell.pore !== poreBase) shell.pore.set(poreBase);
      sealDisplayedPores(shell.positions, shell.pore, shell.span, zones(), poreBase);
      shell._poreStamp = poreStamp(zones());
      delete shell._polishRest;
      shell.shown.fill(1);
      shell.shownAt.fill(0);
      (shell as { _catchUpStep?: number })._catchUpStep = Math.max(1, settled.step);
      baseReadySessionRef.current = session;
      /** Unsmoothed disk saves must leave Phase 2 free to polish + rewrite the final. */
      polishedSessionRef.current = opts?.markPolished === false ? -1 : session;
      skipTubesRef.current = true;
      setEnvelope(shell);
      setShellTick((value) => value + 1);
      setPolishScan(false);
      setUnified(null);
      tubeBuiltKey.current = null;
      setShellStatus(null);
      onSettle(settled);
      landOnFinalRef.current = true;
      if (opts?.persist) {
        setShellStatus("Saving the finished enclosure…");
        const ok = await persistFinalDisplayShell(shell, { smoothed: true });
        if (!live) return;
        void writeDisplayShellCache(
          cacheFromEnvelope(
            { ...shell, pore: poreBase, basePore: poreBase },
            SHELL_BUILD_ID,
            DISPLAY_POLISH_ID,
            "polished",
          ),
        ).catch(() => undefined);
        setShellStatus(null);
        onSecondary(ok ? "Finished enclosure saved." : (opts.note ?? "Enclosure ready."));
      } else {
        onSecondary(opts?.note ?? "Enclosure generation complete.");
      }
    };

    void (async () => {
      try {
        if (wantFinal) {
          setShellStatus("Loading the finished enclosure…");
          /**
           * Disk / public gzip is the durable finished shell.
           * IndexedDB is only a fast second chance — it has held unpolished base meshes.
           */
          let diskHit: Awaited<ReturnType<typeof fetchFinalDisplayShell>> = null;
          try {
            diskHit = await fetchFinalDisplayShell((label) => {
              if (live) setShellStatus(label);
            });
          } catch {
            diskHit = null;
          }
          if (!live) return;
          if (diskHit) {
            const disk = diskHit.envelope;
            const poreBase =
              disk.basePore.length === disk.pore.length ? disk.basePore : detachOpenPores(disk);
            await landFinished(disk as PolishedShell, poreBase, {
              note: diskHit.smoothed ? "Finished enclosure loaded." : "Smoothing the saved enclosure…",
              markPolished: diskHit.smoothed,
            });
            if (diskHit.smoothed) {
              void writeDisplayShellCache(
                cacheFromEnvelope(
                  {
                    ...disk,
                    pore: poreBase,
                    basePore: poreBase,
                  },
                  SHELL_BUILD_ID,
                  DISPLAY_POLISH_ID,
                  "polished",
                ),
              ).catch(() => undefined);
            }
            return;
          }

          const polishedHit =
            peekDisplayShellCache(SHELL_BUILD_ID, DISPLAY_POLISH_ID, "polished")
            ?? await readDisplayShellCache(SHELL_BUILD_ID, DISPLAY_POLISH_ID, "polished");
          if (!live) return;
          if (polishedHit) {
            const shell = envelopeFromCache(polishedHit) as PolishedShell;
            const poreBase =
              shell.basePore.length === shell.pore.length ? shell.basePore : detachOpenPores(shell);
            await landFinished(shell, poreBase, {
              persist: true,
              note: "Finished enclosure restored.",
            });
            return;
          }

          /**
           * Finished default must not rebuild Primary / polish — that path OOMs the tab.
           * Only Play (wantFinal false) may build from base.
           */
          setShellStatus("Finished enclosure not found. Press Play to generate and save it.");
          onSecondary("No finished enclosure on disk yet.");
          return;
        }

        let next: PolishedShell | null = null;
        let poreBase: Float32Array | null = null;
        const baseHit =
          peekDisplayShellCache(SHELL_BUILD_ID, DISPLAY_POLISH_ID, "base")
          ?? await readDisplayShellCache(SHELL_BUILD_ID, DISPLAY_POLISH_ID, "base");
        if (!live) return;
        if (baseHit) {
          next = envelopeFromCache(baseHit) as PolishedShell;
          poreBase =
            next.basePore.length === next.pore.length
              ? next.basePore
              : detachOpenPores(next);
        } else {
          setShellStatus("Building the Primary Enclosure…");
          const built = await loadPrimaryShell({
            surface: growth.surface,
            openness: growth.openness,
            span,
            seeds: growth.seeds.map((seed) => seed.point),
          });
          if (!live) return;
          if (!built) {
            setEnvelope(null);
            setShellStatus("Primary Enclosure could not be built.");
            return;
          }
          await yieldFrame();
          if (!live) return;
          const quick = prepareDisplayedEnclosureQuick(built);
          await yieldFrame();
          if (!live) return;
          const prepareKey = `${SHELL_BUILD_ID}|${DISPLAY_POLISH_ID}|base`;
          const gPrep = globalThis as typeof globalThis & {
            __lmDisplayBasePrep?: { key: string; promise: Promise<PolishedShell | null> };
          };
          if (!gPrep.__lmDisplayBasePrep || gPrep.__lmDisplayBasePrep.key !== prepareKey) {
            gPrep.__lmDisplayBasePrep = {
              key: prepareKey,
              promise: (async () => {
                await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
                const solidified = solidifyDualMembrane({
                  ...built,
                  positions: quick.positions,
                  normals: quick.normals,
                }) as PolishedShell;
                const pores = detachOpenPores(solidified);
                solidified._poreBase = pores;
                solidified.basePore = pores;
                solidified.pore.set(pores);
                await writeDisplayShellCache(
                  cacheFromEnvelope(
                    { ...solidified, pore: pores, basePore: pores },
                    SHELL_BUILD_ID,
                    DISPLAY_POLISH_ID,
                    "base",
                  ),
                );
                return solidified;
              })(),
            };
          }
          const prepared = await gPrep.__lmDisplayBasePrep.promise;
          if (!live) return;
          const cached =
            peekDisplayShellCache(SHELL_BUILD_ID, DISPLAY_POLISH_ID, "base")
            ?? await readDisplayShellCache(SHELL_BUILD_ID, DISPLAY_POLISH_ID, "base");
          if (!live) return;
          if (!prepared && !cached) {
            setEnvelope(null);
            setShellStatus("Primary Enclosure could not be built.");
            return;
          }
          next = (cached ? envelopeFromCache(cached) : prepared) as PolishedShell;
          poreBase =
            next.basePore.length === next.pore.length
              ? next.basePore
              : detachOpenPores(next);
        }

        next._poreBase = poreBase!;
        next.basePore = poreBase!;
        if (next.pore !== poreBase) next.pore.set(poreBase!);
        sealDisplayedPores(next.positions, next.pore, next.span, zones(), poreBase!);
        next._poreStamp = poreStamp(zones());
        delete next._polishRest;

        /** Play / replay — slime starts at seeds only. */
        (next as { _catchUpStep?: number })._catchUpStep = 0;
        next.shown.fill(0);
        next.shownAt.fill(-1);
        for (const seed of growth.seeds) next.shown[seed.face] = 0.42;
        baseReadySessionRef.current = session;
        polishedSessionRef.current = -1;
        skipTubesRef.current = true;
        setEnvelope(next);
        setShellTick((value) => value + 1);
        setPolishScan(false);
        setUnified(null);
        tubeBuiltKey.current = null;
        setShellStatus(null);
        if (!growth.finished) onReadyToPlay();
      } catch (reason) {
        if (!live) return;
        setEnvelope(null);
        setShellStatus(reason instanceof Error ? reason.message : "Primary Enclosure could not be built.");
      }
    })();
    return () => {
      live = false;
    };
  }, [growth, span]);

  /**
   * Phase 2 — after the crawl finishes, smooth every generation on a copy,
   * then play the cyan glow morph (rest → polished).
   * Do not depend on shellTick/revision — those aborted polish mid-flight.
   */
  useEffect(() => {
    if (!growth || !span || !envelope) return undefined;
    if (!growth.finished || playing || polishScan) return undefined;
    const session = growthSessionRef.current;
    if (baseReadySessionRef.current !== session) return undefined;
    if (polishedSessionRef.current === session) return undefined;

    /** Snap slime catch-up so polish is not blocked behind a long reveal backlog. */
    (envelope as { _catchUpStep?: number })._catchUpStep = growth.step;
    if (catchUpRafRef.current) {
      cancelAnimationFrame(catchUpRafRef.current);
      catchUpRafRef.current = 0;
    }

    let live = true;
    let startedScan = false;
    /** Claim this session immediately so catch-up ticks cannot start a second polish. */
    polishedSessionRef.current = session;
    const yieldFrame = () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
      });
    const zones = () => workspaceSealZones(assignment, openness);
    void (async () => {
      try {
        const source = envelopeRef.current as PolishedShell | null;
        if (!source) {
          if (live) polishedSessionRef.current = -1;
          return;
        }
        const poreBase = source._poreBase
          ? new Float32Array(source._poreBase)
          : detachOpenPores(source);
        source.shown.fill(1);
        source.shownAt.fill(0);
        (source as { _catchUpStep?: number })._catchUpStep = growth.step;
        delete source._polishRest;
        /**
         * Save immediately so a polish crash cannot leave reload empty.
         * Then try a light smooth and overwrite the save.
         */
        const target = new Float32Array(source.positions);
        const targetNormals = new Float32Array(source.normals);
        setShellStatus("Smoothing the enclosure network…");
        try {
          await polishDisplayedEnclosureChunked(
            target,
            source.indices,
            source.span,
            targetNormals,
            yieldFrame,
          );
          if (!live) {
            polishedSessionRef.current = -1;
            return;
          }
          writeShellNormals(target, source.indices, targetNormals);
          const liveShell = envelopeRef.current as PolishedShell | null;
          if (live && liveShell) {
            liveShell.positions.set(target);
            liveShell.normals.set(targetNormals);
            liveShell._poreBase = poreBase;
            liveShell.basePore = poreBase;
            liveShell.pore.set(poreBase);
            sealDisplayedPores(liveShell.positions, liveShell.pore, liveShell.span, zones(), poreBase);
            liveShell._poreStamp = poreStamp(zones());
            setShellStatus("Saving the finished enclosure…");
            await persistFinalDisplayShell(liveShell, { smoothed: true });
            void writeDisplayShellCache(
              cacheFromEnvelope(
                { ...liveShell, pore: poreBase, basePore: poreBase },
                SHELL_BUILD_ID,
                DISPLAY_POLISH_ID,
                "polished",
              ),
            ).catch(() => undefined);
          }
        } catch {
          /** Still persist the landed shell so reload is not empty — mark unsmoothed. */
          setShellStatus("Saving the finished enclosure…");
          await persistFinalDisplayShell(source, { smoothed: false });
        }
        if (!live) {
          polishedSessionRef.current = -1;
          return;
        }
        landOnFinalRef.current = true;
        skipTubesRef.current = true;
        startedScan = true;
        setPolishScan(false);
        setShellStatus(null);
        setShellTick((value) => value + 1);
        onSecondary("Finished enclosure saved.");
      } catch (reason) {
        if (!live) return;
        polishedSessionRef.current = -1;
        setShellStatus(reason instanceof Error ? reason.message : "Finished enclosure could not be saved.");
        setPolishScan(false);
      }
    })();
    return () => {
      live = false;
      /** Only release the claim if the glow scan never started. */
      if (!startedScan && polishedSessionRef.current === session) {
        polishedSessionRef.current = -1;
      }
    };
  }, [assignment, envelope, growth, growth?.finished, openness, playing, polishScan, span]);
  /**
   * Degree zones can shrink pockets from the open pore base.
   * With no zones, keep the open network pore field.
   */
  useEffect(() => {
    if (!envelope) return;
    const tagged = envelope as PolishedShell;
    const base = tagged._poreBase;
    if (!base || base.length !== envelope.pore.length) return;
    const zones = workspaceSealZones(assignment, openness);
    const nextStamp = poreStamp(zones);
    if (tagged._poreStamp === nextStamp) return;
    sealDisplayedPores(envelope.positions, envelope.pore, envelope.span, zones, base);
    tagged._poreStamp = nextStamp;
    setShellTick((value) => value + 1);
  }, [assignment, envelope, openness]);
  /** Decode solids in chunks so the page stays clickable while the pack lands. */
  const [solidGeometries, setSolidGeometries] = useState<BufferGeometry[]>([]);
  useEffect(() => {
    const solids = bodies?.solids ?? [];
    if (!solids.length) {
      setSolidGeometries([]);
      return undefined;
    }
    let live = true;
    let cursor = 0;
    const out: BufferGeometry[] = [];
    const pump = () => {
      if (!live) return;
      const end = Math.min(cursor + 12, solids.length);
      for (; cursor < end; cursor += 1) {
        /** Normals for the first wave only — rest stay flat until idle. */
        out.push(solidFromPacked(solids[cursor], cursor < 12));
      }
      setSolidGeometries(out.slice());
      if (cursor < solids.length) {
        window.setTimeout(pump, 0);
        return;
      }
      /** Fill remaining normals off the critical path, a few per tick. */
      let normalAt = 12;
      const fillNormals = () => {
        if (!live) return;
        const stop = Math.min(normalAt + 8, out.length);
        for (; normalAt < stop; normalAt += 1) out[normalAt].computeVertexNormals();
        if (normalAt < out.length) {
          window.setTimeout(fillNormals, 0);
          return;
        }
        setSolidGeometries(out.slice());
      };
      window.setTimeout(fillNormals, 0);
    };
    window.setTimeout(pump, 0);
    return () => {
      live = false;
    };
  }, [bodies?.solids]);
  /**
   * Flush organism coat on the real cluster meshes (same positions as the solids).
   * Built in chunks so Play stays live — never the floating substrate ribbon.
   */
  const [coats, setCoats] = useState<Array<{ geometry: BufferGeometry; faces: Int32Array; solid: BufferGeometry }>>([]);
  useEffect(() => {
    if (!growth || !span || solidGeometries.length === 0) {
      for (const geometry of solidGeometries) {
        const origin = geometry.userData.organismOrigin as Float32Array | undefined;
        if (!origin) continue;
        const positions = geometry.getAttribute("position").array as Float32Array;
        positions.set(origin);
        geometry.getAttribute("position").needsUpdate = true;
        geometry.computeVertexNormals();
      }
      setCoats([]);
      return undefined;
    }
    let live = true;
    let cursor = 0;
    const out: Array<{ geometry: BufferGeometry; faces: Int32Array; solid: BufferGeometry }> = [];
    const surface = growth.surface;
    const pump = () => {
      if (!live) return;
      const end = Math.min(cursor + 6, solidGeometries.length);
      for (; cursor < end; cursor += 1) out.push(buildCoat(solidGeometries[cursor], surface, span));
      setCoats(out.slice());
      if (cursor < solidGeometries.length) window.setTimeout(pump, 0);
    };
    window.setTimeout(pump, 0);
    return () => {
      live = false;
    };
  }, [growth, solidGeometries, span]);
  const supportGeometry = useMemo(
    () => (growth ? buildSupportMesh(growth.surface, span) : null),
    [growth, span],
  );
  const onlyKey = showDegree ? degreeRoom : null;
  // Stage 2 after primary crawl + cyan smoothing scan finish.
  const secondaryArmed = Boolean(
    growth?.finished && !playing && !polishScan && !skipTubesRef.current,
  );
  const [unifyNote, setUnifyNote] = useState<string | null>(null);
  /** Calm-scan running — kept as a boolean so the scan itself does not re-render React every frame. */
  const [scanning, setScanning] = useState(false);
  const scanUniforms = useMemo(
    () => ({
      uScanFront: { value: 0 },
      uScanWidth: { value: 8 },
      uScanGlow: { value: 0 },
      uScanDone: { value: 1 },
      uTubeReveal: { value: 1.05 },
    }),
    [],
  );
  const showSecondaryLive = showSecondary || secondaryArmed;
  const opennessKey = useMemo(
    () => Object.keys(openness).sort().map((id) => `${id}:${openness[id]?.toFixed?.(3) ?? openness[id]}`).join("|"),
    [openness],
  );
  /** Rebuild tubes only when display polish / degree isolation changes — not on every remount. */
  const tubeRebuildKey = `${SHELL_BUILD_ID}|${DISPLAY_POLISH_ID}|${onlyKey ?? ""}|${opennessKey}`;
  useEffect(() => {
    if (!secondaryArmed) {
      setUnified(null);
      setUnifyNote(null);
      setScanning(false);
      tubeBuiltKey.current = null;
      scanUniforms.uScanGlow.value = 0;
      scanUniforms.uScanDone.value = 1;
      scanUniforms.uTubeReveal.value = 1.05;
      return;
    }
    const env = envelopeRef.current;
    if (!env || !growth) {
      setUnifyNote("Primary membrane is still landing…");
      return;
    }
    if (assignmentError) {
      setUnifyNote(assignmentError);
      return;
    }
    if (!assignment || programSamples.length === 0) {
      setUnifyNote("Reading the room assignment.");
      return;
    }
    /** Do not tear down a finished / in-flight scan for the same tube key. */
    if (tubeBuiltKey.current === tubeRebuildKey) return;
    setUnifyNote("Seating pocket tubes…");
    scanUniforms.uScanGlow.value = 0;
    scanUniforms.uScanDone.value = 1;
    scanUniforms.uTubeReveal.value = 0;
    let live = true;
    const volumes: RoomVolume[] = (assignment.clusters ?? []).map((cluster) => ({
      key: cluster.roomId ?? cluster.kinds[0] ?? "unassigned",
      min: cluster.min,
      max: cluster.max,
    }));
    const seeds = growth.seeds.map((seed) => seed.point);
    const yieldFrame = () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
      });
    const key = tubeRebuildKey;
    void (async () => {
      try {
        await yieldFrame();
        if (!live) return;
        const tagged = env as PolishedShell;
        /** Pockets + display openings both use the open pore base. */
        const openPore = tagged._poreBase ?? env.basePore;
        const pocketEnv = openPore && openPore.length === env.pore.length
          ? { ...env, pore: openPore }
          : env;
        const built = buildSecondaryEnclosure(pocketEnv, programSamples, seeds, volumes, openness, onlyKey);
        if (!live) return;
        if (built.positions.length < 9) {
          setUnified(null);
          setUnifyNote(built.summary);
          return;
        }
        await yieldFrame();
        if (!live) return;
        const displayEnv =
          openPore && openPore.length === env.pore.length ? { ...env, pore: openPore } : env;
        let merged: UnifiedEnclosureMesh | null = null;
        try {
          merged = unifyEnclosureWithTubes(displayEnv, built);
        } catch {
          setUnified(null);
          setUnifyNote("Tube join skipped to keep the page stable.");
          tubeBuiltKey.current = key;
          return;
        }
        if (!live || !merged) return;
        tubeBuiltKey.current = key;
        setUnified(merged);
        setScanning(true);
        setUnifyNote(merged.summary);
        onSecondary("Scanning the enclosure…");
      } catch (reason) {
        if (!live) return;
        setUnified(null);
        setUnifyNote(reason instanceof Error ? reason.message : "Tubes could not be merged into the enclosure.");
      }
    })();
    return () => {
      live = false;
    };
  }, [assignment, assignmentError, growth, onlyKey, onSecondary, openness, programSamples, scanUniforms, secondaryArmed, tubeRebuildKey]);

  const envelopeGeometry = useMemo(() => {
    if (unified) {
      const count = unified.target.length / 3;
      const member = new Float32Array(count);
      for (let i = unified.primaryCount; i < count; i += 1) member[i] = 1;
      const geometry = new BufferGeometry();
      /** Share buffers — cloning rest+target of the unified mesh OOMed the tab. */
      geometry.setAttribute("position", new BufferAttribute(unified.rest, 3));
      geometry.setAttribute("aTarget", new BufferAttribute(unified.target, 3));
      geometry.setAttribute("normal", new BufferAttribute(unified.normals, 3));
      geometry.setAttribute("aPore", new BufferAttribute(unified.pore, 1));
      geometry.setAttribute("aRim", new BufferAttribute(unified.rim, 1));
      geometry.setAttribute("aSpan", new BufferAttribute(unified.span, 1));
      geometry.setAttribute("aCover", new BufferAttribute(new Float32Array(count).fill(1), 1));
      geometry.setAttribute("aAge", new BufferAttribute(new Float32Array(count).fill(1), 1));
      geometry.setAttribute("aZoning", new BufferAttribute(new Float32Array(count), 1));
      geometry.setAttribute("aAlong", new BufferAttribute(unified.along, 1));
      geometry.setAttribute("aMember", new BufferAttribute(member, 1));
      geometry.setIndex(new BufferAttribute(unified.indices, 1));
      return geometry;
    }
    if (!envelope) return null;
    const polished = envelope as PolishedShell;
    const polishRest = polishScan ? polished._polishRest : null;
    const geometry = new BufferGeometry();
    /** During smoothing scan: rest → polished target with the cyan band. */
    if (polishRest && polishRest.length === envelope.positions.length) {
      geometry.setAttribute("position", new BufferAttribute(polishRest, 3));
      geometry.setAttribute("aTarget", new BufferAttribute(envelope.positions, 3));
    } else {
      geometry.setAttribute("position", new BufferAttribute(envelope.positions, 3));
      geometry.setAttribute("aTarget", new BufferAttribute(envelope.positions, 3));
    }
    geometry.setAttribute("normal", new BufferAttribute(envelope.normals, 3));
    geometry.setAttribute("aPore", new BufferAttribute(envelope.pore, 1));
    geometry.setAttribute("aRim", new BufferAttribute(envelope.rim, 1));
    geometry.setAttribute("aSpan", new BufferAttribute(envelope.span, 1));
    /** Finished land starts fully revealed — zeros here hid void-span until slime catch-up. */
    geometry.setAttribute("aCover", new BufferAttribute(new Float32Array(envelope.vertexCount).fill(1), 1));
    geometry.setAttribute("aAge", new BufferAttribute(new Float32Array(envelope.vertexCount).fill(1), 1));
    geometry.setAttribute("aZoning", new BufferAttribute(new Float32Array(envelope.vertexCount), 1));
    geometry.setAttribute("aAlong", new BufferAttribute(new Float32Array(envelope.vertexCount), 1));
    geometry.setAttribute("aMember", new BufferAttribute(new Float32Array(envelope.vertexCount), 1));
    geometry.setIndex(new BufferAttribute(envelope.indices, 1));
    return geometry;
  }, [envelope, polishScan, unified]);

  useEffect(() => {
    const geometry = envelopeGeometry;
    return () => {
      geometry?.dispose();
    };
  }, [envelopeGeometry]);

  const [voidSolid, setVoidSolid] = useState<AssemblySolid | null>(null);
  useEffect(() => {
    const packed = bodies?.voidMesh;
    if (!packed) {
      setVoidSolid(null);
      return undefined;
    }
    let live = true;
    const handle = window.setTimeout(() => {
      if (!live) return;
      setVoidSolid({
        id: "habitable-void",
        positions: decodeF32(packed.positions),
        indices: decodeU32(packed.indices),
        color: "#0f7377",
        opacity: 1,
      });
    }, 0);
    return () => {
      live = false;
      window.clearTimeout(handle);
    };
  }, [bodies?.voidMesh]);
  const degreeVolumes = useMemo<DegreeVolume[]>(() => {
    const source = assignment ?? ASSIGNMENT_SEED;
    if (!source?.clusters?.length) return [];
    return degreeVolumesFromAssignment(source.clusters, source.rooms, openness);
  }, [assignment, openness]);
  // Sequence: before Play only Solid / Void / Zoning (and Site). Growth layers wait for Play.
  const growthStarted = Boolean(growth && (playing || growth.step > 0 || growth.finished));
  const sectionActive = growthStarted && showSection;
  /** Support (gray / teal quads) only when that layer is on — never as a Play stand-in. */
  const supportVisible = growthStarted && showSupport;
  /** Coverage / Zoning: terracotta enclosure-degree gradient on the habitable void. */
  const degreeOnVoid = (showDegree || showZoning) && !supportVisible;
  const [voidCoverage, setVoidCoverage] = useState<Float32Array | null>(null);
  useEffect(() => {
    if (!voidSolid || !degreeOnVoid) {
      setVoidCoverage(null);
      return undefined;
    }
    let live = true;
    const handle = window.setTimeout(() => {
      const painted = paintVoidDegreeField(voidSolid.positions, degreeVolumes);
      if (live) setVoidCoverage(painted);
    }, 0);
    return () => {
      live = false;
      window.clearTimeout(handle);
    };
  }, [degreeOnVoid, degreeVolumes, voidSolid]);
  /**
   * Primary porous network — one cohesive membrane that grows on Play.
   * Stays visible with secondary tubes after finish.
   */
  const skinVisible =
    (growthStarted || presentFinal)
    && (showEnclosure || (showGrowth && !showZoning))
    && Boolean(envelopeGeometry)
    && !showSupport;
  const coatVisible =
    growthStarted
    && showGrowth
    && !growth?.finished
    && !showSupport
    && !showZoning
    && coats.length > 0;
  const crawlFallbackVisible =
    growthStarted
    && (showGrowth || showEnclosure)
    && !showSupport
    && !showZoning
    && coats.length === 0
    && !skinVisible
    && !shellStatus
    && Boolean(supportGeometry);
  const stacked = [
    showSolid,
    showVoid || degreeOnVoid,
    skinVisible || coatVisible,
  ].filter(Boolean).length > 1;

  useEffect(() => () => {
    if (catchUpRafRef.current) cancelAnimationFrame(catchUpRafRef.current);
  }, []);
  useLayoutEffect(() => {
    if (!growth) return;
    /**
     * Keep the porous network reveal in step with the crawl.
     * Catch up in bounded chunks — never a 0ms setState storm (that froze the page).
     */
    if (envelope && !polishScan) {
      const tagged = envelope as { _catchUpStep?: number };
      const caught = Number(tagged._catchUpStep ?? 0);
      const lag = growth.step - caught;
      if (lag > 0) {
        /**
         * Keep slime within a couple of growth steps of Play.
         * Big catch-up chunks + shellTick storms were the visible hitch.
         */
        const chunk = growth.finished
          ? Math.min(24, Math.max(8, Math.ceil(lag / 6)))
          : playing
            ? Math.min(STEPS_PER_TICK + 1, Math.max(1, lag))
            : 4;
        const budget = Math.min(growth.step, caught + chunk);
        for (let step = caught; step < budget; step += 1) advanceSlime(envelope, growth);
        tagged._catchUpStep = budget;
        if (budget < growth.step) {
          if (catchUpRafRef.current) cancelAnimationFrame(catchUpRafRef.current);
          catchUpRafRef.current = requestAnimationFrame(() => {
            catchUpRafRef.current = 0;
            setShellTick((value) => value + 1);
          });
        }
      } else if (playing || !growth.finished) {
        advanceSlime(envelope, growth);
        tagged._catchUpStep = growth.step;
      }
    }
    for (const coat of coats) {
      paintCoatCrawl(coat, growth);
    }
    if (envelope && envelopeGeometry && growthStarted && !unified) {
      const cover = envelopeGeometry.getAttribute("aCover");
      const age = envelopeGeometry.getAttribute("aAge");
      const coverValues = cover.array as Float32Array;
      const ageValues = age.array as Float32Array;
      if (presentFinal || growth.finished) {
        /** Finished / saved / aerial shell — full membrane including void-span network. */
        coverValues.fill(1);
        ageValues.fill(1);
      } else {
        /** Slime-only cover — do not force the cluster coat on (that made the shell pop). */
        fillOrganismReveal(envelope, growth.step, coverValues, ageValues);
      }
      cover.needsUpdate = true;
      age.needsUpdate = true;
      /** Crawl only mutates cover/age — skip pore/position/normal uploads and bbox. */
    }
    if (supportGeometry && (supportVisible || crawlFallbackVisible)) {
      const covered = supportGeometry.getAttribute("aCovered");
      const values = covered.array as Float32Array;
      for (let face = 0; face < growth.surface.faceCount; face += 1) {
        let flag = 0;
        if (supportVisible) {
          flag = growth.covered[face] ? 1 : 0;
        } else {
          const onSolid = (span?.[face] ?? 1) < 0.55;
          if (onSolid && (growth.covered[face] || (growth.deposit[face] ?? 0) >= 0.08)) {
            flag = Math.min(1, Math.max(0.72, (growth.deposit[face] ?? 0) / 2.2));
          }
        }
        const base = face * 6;
        for (let vertex = 0; vertex < 6; vertex += 1) values[base + vertex] = flag;
      }
      covered.needsUpdate = true;
    }
  }, [coats, crawlFallbackVisible, envelope, envelopeGeometry, growth, growthStarted, playing, polishScan, presentFinal, revision, shellTick, span, supportGeometry, supportVisible, unified]);

  useEffect(() => {
    if (!showSecondaryLive || !secondaryArmed) return;
    if (scanning) {
      onSecondary("Scanning the enclosure…");
      return;
    }
    if (unified) {
      onSecondary("Enclosure generation complete.");
      return;
    }
    onSecondary(unifyNote ?? "Program map is still loading.");
  }, [onSecondary, scanning, secondaryArmed, showSecondaryLive, unifyNote, unified]);

  const [hoverTip, setHoverTip] = useState<{
    name: string;
    coverage: number;
    x: number;
    y: number;
  } | null>(null);

  return (
    <>
    {shellStatus ? <p className="site-note">{shellStatus}</p> : null}
    {crawlStatus ? <p className="site-note">{crawlStatus}</p> : null}
    <Canvas
      className="site-canvas"
      dpr={1}
      frameloop={playing || scanning || polishScan || presentFinal ? "always" : "demand"}
      gl={{ antialias: false, alpha: false, powerPreference: "high-performance" }}
      camera={{ fov: 30, near: 0.04, far: 50000, position: [0, 0, 1] }}
      onCreated={(state) => {
        state.gl.setClearColor(new Color("#000000"));
        state.gl.toneMapping = NoToneMapping;
      }}
      onPointerLeave={() => setHoverTip(null)}
    >
      {presentFinal ? <AerialApproach bounds={bounds} ready={Boolean(envelope)} /> : <Orbit bounds={bounds} reveal={showSite} aimToken={aimToken} />}
      {polishScan && envelope && !unified ? (
        <CalmScanDriver
          positions={(envelope as PolishedShell)._polishRest ?? envelope.positions}
          scanUniforms={scanUniforms}
          duration={1.0}
          revealTubes={false}
          onDone={() => {
            const polished = envelopeRef.current as PolishedShell | null;
            if (polished) {
              delete polished._polishRest;
              const pore = polished._poreBase ?? polished.basePore;
              void writeDisplayShellCache(
                cacheFromEnvelope(
                  { ...polished, pore, basePore: pore },
                  SHELL_BUILD_ID,
                  DISPLAY_POLISH_ID,
                  "polished",
                ),
              ).catch(() => undefined);
              /** Durable default for reload — disk, not only IndexedDB. */
              void persistFinalDisplayShell(polished, { smoothed: true }).then((ok) => {
                if (ok) onSecondary("Finished enclosure saved.");
              });
            }
            landOnFinalRef.current = true;
            skipTubesRef.current = true;
            setPolishScan(false);
            setShellStatus(null);
            setShellTick((value) => value + 1);
          }}
        />
      ) : null}
      {unified && scanning ? (
        <CalmScanDriver
          positions={unified.rest}
          scanUniforms={scanUniforms}
          duration={0.8}
          revealTubes
          onDone={() => {
            setScanning(false);
            onSecondary("Enclosure generation complete.");
          }}
        />
      ) : null}
      <ambientLight intensity={0.72} />
      <directionalLight position={[120, 180, 60]} intensity={0.85} />
      <group scale={RENDER_GROUP_SCALE}>
      {showSite ? <SiteContextLayer /> : null}
      {(showSolid || showZoning || showCrawlSurface || showCenterlines || showCorridors || showCapsulePreview) && !supportVisible ? solidGeometries.map((geometry, index) => {
        const occupancyId = (geometry.userData as { occupancyId?: string }).occupancyId ?? "";
        const placed = assignment?.clusters.find((cluster) => cluster.occupancyId === occupancyId) ?? null;
        const room = placed?.roomId ? assignment?.rooms.find((item) => item.id === placed.roomId) ?? null : null;
        const hidden = Boolean(isolate && room?.id !== isolate);
        return (
        <mesh key={`solid-${index}`} geometry={geometry} frustumCulled={false} onClick={(event) => {
          if (!showZoning) return;
          event.stopPropagation();
          if (occupancyId) onSelect(occupancyId);
        }}>
          <shaderMaterial
            key={sectionActive ? "solid-section" : "solid-full"}
            vertexShader={SOLID_VERT}
            fragmentShader={SOLID_FRAG}
            toneMapped={false}
            side={DoubleSide}
            uniforms={{
              uClip: { value: sectionActive ? 1 : 0 },
              // Clusters stay neutral — enclosure-degree / program color reads on the void only.
              uZoning: { value: 0 },
              uShowSolid: { value: 1 },
              uAssigned: { value: 0 },
              uUseRoom: { value: 0 },
              uFade: { value: hidden ? 0 : 1 },
              uRoom: { value: new Color("#e8ecee") },
              uClipOrigin: { value: clipOrigin },
              uClipNormal: { value: clipNormal },
            }}
          />
        </mesh>
        );
      }) : null}
      {showCrawlSurface && crawlGeometry ? (
        <mesh geometry={crawlGeometry} frustumCulled={false} renderOrder={8}>
          <meshStandardMaterial
            color="#49d7de"
            metalness={0.08}
            roughness={0.55}
            transparent
            opacity={0.72}
            side={DoubleSide}
            depthWrite={false}
          />
        </mesh>
      ) : null}
      {showCenterlines && centerlineLayers.map((layer, index) => (
        <lineSegments key={`centerline-${index}`} geometry={layer.geometry} frustumCulled={false} renderOrder={12}>
          <lineBasicMaterial color={layer.color} linewidth={1} />
        </lineSegments>
      ))}
      {showCenterlines && highDcGeometry ? (
        <points geometry={highDcGeometry} frustumCulled={false} renderOrder={13}>
          <pointsMaterial color="#ff4d6d" size={2.4} sizeAttenuation depthTest={false} />
        </points>
      ) : null}
      {showCorridors && corridorLayers.map((layer, index) => (
        <lineSegments key={`corridor-${index}`} geometry={layer.geometry} frustumCulled={false} renderOrder={14}>
          <lineBasicMaterial color={layer.color} linewidth={2} />
        </lineSegments>
      ))}
      {showCapsulePreview && capsuleGeometry ? (
        <mesh geometry={capsuleGeometry} frustumCulled={false} renderOrder={24}>
          <meshStandardMaterial
            color="#49d7de"
            metalness={0.08}
            roughness={0.42}
            transparent
            opacity={0.92}
            side={DoubleSide}
            depthWrite={false}
            depthTest={false}
            toneMapped={false}
          />
        </mesh>
      ) : null}
      {showCapsulePreview && !capsuleGeometry && capsulePreviewGraph ? (
        <CapsulePreviewSolids graph={capsulePreviewGraph} />
      ) : null}
      {showCapsuleGraph && capsuleGraphGeometry ? (
        <CapsuleGraphLines geometry={capsuleGraphGeometry} />
      ) : null}
      {(showVoid || degreeOnVoid) && !supportVisible && !sectionActive && voidSolid ? (
        <VoidVolume
          solid={voidSolid}
          alpha={degreeOnVoid ? 0.72 : stacked ? 0.58 : 0.64}
          degreeMode={degreeOnVoid}
          coverage={voidCoverage}
        />
      ) : null}
      <DegreeHoverProbe
        volumes={degreeVolumes}
        enabled={degreeOnVoid}
        onHover={setHoverTip}
      />
      {supportVisible && supportGeometry ? (
        <mesh geometry={supportGeometry} frustumCulled={false} renderOrder={15}>
          <shaderMaterial
            vertexShader={SUPPORT_VERT}
            fragmentShader={SUPPORT_FRAG}
            depthWrite
            side={DoubleSide}
            toneMapped={false}
            polygonOffset
            polygonOffsetFactor={-2}
            polygonOffsetUnits={-2}
          />
        </mesh>
      ) : null}
      {crawlFallbackVisible && supportGeometry ? (
        <mesh geometry={supportGeometry} frustumCulled={false} renderOrder={14}>
          <shaderMaterial
            key="crawl-fallback"
            vertexShader={SUPPORT_VERT}
            fragmentShader={FALLBACK_CRAWL_FRAG}
            depthTest={false}
            depthWrite={false}
            transparent={false}
            side={DoubleSide}
            toneMapped={false}
          />
        </mesh>
      ) : null}
      {coatVisible ? coats.map((coat, index) => (
        <mesh key={`coat-${index}`} geometry={coat.geometry} frustumCulled={false} renderOrder={16} raycast={showZoning ? ignoreRaycast : Mesh.prototype.raycast}>
          <shaderMaterial
            key="flush-coat-white"
            vertexShader={COAT_VERT}
            fragmentShader={COAT_FRAG}
            depthTest
            depthWrite
            transparent={false}
            side={DoubleSide}
            toneMapped={false}
            polygonOffset
            polygonOffsetFactor={-4}
            polygonOffsetUnits={-4}
          />
        </mesh>
      )) : null}
      {skinVisible && envelopeGeometry ? (
        <mesh geometry={envelopeGeometry} frustumCulled={false} renderOrder={13}>
          <shaderMaterial
            key={unified ? "enclosure-growing-tubes" : sectionActive ? "veil-section" : "veil-full"}
            vertexShader={ENVELOPE_VERT}
            fragmentShader={ENVELOPE_FRAG}
            depthWrite
            side={DoubleSide}
            toneMapped={false}
            polygonOffset
            polygonOffsetFactor={-1}
            polygonOffsetUnits={-1}
            uniforms={{
              uClip: { value: sectionActive ? 1 : 0 },
              uCoverage: { value: 1 },
              uTubeReveal: scanUniforms.uTubeReveal,
              uScanFront: scanUniforms.uScanFront,
              uScanWidth: scanUniforms.uScanWidth,
              uScanGlow: scanUniforms.uScanGlow,
              uScanDone: scanUniforms.uScanDone,
              uClipOrigin: { value: clipOrigin },
              uClipNormal: { value: clipNormal },
            }}
          />
        </mesh>
      ) : null}
      </group>
    </Canvas>
    {hoverTip ? (
      <div
        className="site-enclosure-hover-tip"
        style={{ left: hoverTip.x + 14, top: hoverTip.y + 12 }}
        role="status"
      >
        <strong>{hoverTip.name}</strong>
        <span>{Math.round(hoverTip.coverage * 100)}% coverage</span>
      </div>
    ) : null}
    </>
  );
}

/**
 * West workspace pore seal — currently off so the network stays open.
 * Degree / west-close can return here once openings read correctly again.
 */
function workspaceSealZones(
  _assignment: ProgramAssignment | null,
  _openness: Record<string, number> = {},
): EnclosureSealZone[] {
  return [];
}

/**
 * Primary sets `basePore` to the same buffer as `pore`. Seal mutates `pore` in place
 * and was wiping the durable openings. Always detach before any seal/cache write.
 */
function detachOpenPores<T extends PorousEnvelope>(env: T): Float32Array {
  const open = new Float32Array(env.pore);
  env.basePore = new Float32Array(open);
  env.pore = new Float32Array(open);
  return open;
}

function poreStamp(zones: readonly EnclosureSealZone[]) {
  if (!zones.length) return "open";
  return zones
    .map((zone) => `${zone.seal.toFixed(3)}:${zone.min.join(",")}:${zone.max.join(",")}`)
    .join("|");
}

function shellScanAxis(x: number, y: number, z: number) {
  return x * 0.55 + z * 0.35 + y * 0.2;
}

function shellScanRange(positions: Float32Array) {
  let min = Infinity;
  let max = -Infinity;
  /** Stride the bound so large shells do not hitch on mount. */
  const stride = Math.max(3, Math.floor(positions.length / 12000) * 3);
  for (let i = 0; i < positions.length; i += stride) {
    const axis = shellScanAxis(positions[i], positions[i + 1], positions[i + 2]);
    if (axis < min) min = axis;
    if (axis > max) max = axis;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max - min < 1e-3) {
    return { min: 0, max: 1, width: 8 };
  }
  return { min, max, width: Math.max(4, (max - min) * 0.07) };
}

/** Cyan calm-scan: uniforms only — vertex shader morphs rest→target on the GPU. */
function CalmScanDriver({
  positions,
  scanUniforms,
  duration,
  revealTubes,
  onDone,
}: {
  positions: Float32Array;
  scanUniforms: {
    uScanFront: { value: number };
    uScanWidth: { value: number };
    uScanGlow: { value: number };
    uScanDone: { value: number };
    uTubeReveal: { value: number };
  };
  duration: number;
  revealTubes: boolean;
  onDone: () => void;
}) {
  const { invalidate } = useThree();
  const progress = useRef(0);
  const last = useRef(performance.now());
  const finished = useRef(false);
  const range = useMemo(() => shellScanRange(positions), [positions]);
  useLayoutEffect(() => {
    progress.current = 0;
    finished.current = false;
    last.current = performance.now();
    scanUniforms.uScanDone.value = 0;
    scanUniforms.uScanGlow.value = 1;
    scanUniforms.uScanWidth.value = range.width;
    scanUniforms.uScanFront.value = range.min - range.width;
    scanUniforms.uTubeReveal.value = revealTubes ? 0 : 1.05;
    invalidate();
  }, [invalidate, range, revealTubes, scanUniforms]);
  useFrame(() => {
    if (finished.current) return;
    const now = performance.now();
    const dt = Math.min(0.05, (now - last.current) / 1000);
    last.current = now;
    const next = Math.min(1, progress.current + dt / Math.max(0.8, duration));
    progress.current = next;
    const span = Math.max(1e-3, range.max - range.min);
    scanUniforms.uScanFront.value = range.min + span * next;
    scanUniforms.uScanWidth.value = range.width;
    scanUniforms.uScanGlow.value = 1;
    scanUniforms.uScanDone.value = 0;
    if (revealTubes) scanUniforms.uTubeReveal.value = Math.min(1.05, next * 1.15);
    if (next >= 1) {
      finished.current = true;
      scanUniforms.uScanFront.value = range.max + range.width;
      scanUniforms.uScanGlow.value = 0;
      scanUniforms.uScanDone.value = 1;
      if (revealTubes) scanUniforms.uTubeReveal.value = 1.05;
      onDone();
    }
    invalidate();
  });
  return null;
}

function EnclosureSheet({ veil, frame }: { veil: VeilRelaxation; frame: number }) {
  const links = useMemo(() => shellLinks(veil.indices, veil.frames[0].length / 3), [veil]);
  const shown = useRef<{ veil: VeilRelaxation | null; frames: Float32Array[] }>({ veil: null, frames: [] });
  const geometry = useMemo(() => {
    const next = new BufferGeometry();
    next.setAttribute("position", new BufferAttribute(new Float32Array(veil.frames[0]), 3));
    next.setIndex(new BufferAttribute(veil.indices, 1));
    next.computeVertexNormals();
    return next;
  }, [veil]);
  const materialRef = useRef<ShaderMaterial>(null);
  useLayoutEffect(() => {
    if (shown.current.veil !== veil) shown.current = { veil, frames: [] };
    const index = Math.max(0, Math.min(frame, veil.frames.length - 1));
    if (!shown.current.frames[index]) {
      const copy = new Float32Array(veil.frames[index]);
      softenWithLinks(copy, links, 2, 0.32);
      shown.current.frames[index] = copy;
    }
    const positions = geometry.getAttribute("position");
    const source = shown.current.frames[index];
    (positions.array as Float32Array).set(source);
    positions.needsUpdate = true;
    geometry.computeVertexNormals();
    const reveal = veil.frames.length <= 1 ? 1 : frame / (veil.frames.length - 1);
    const material = materialRef.current;
    if (material) {
      material.uniforms.uReveal.value = reveal;
      material.depthWrite = reveal > 0.82;
    }
  }, [geometry, links, veil, frame]);
  return (
    <mesh geometry={geometry} frustumCulled={false} renderOrder={16}>
      <shaderMaterial
        ref={materialRef}
        vertexShader={MEMBRANE_VERT}
        fragmentShader={MEMBRANE_FRAG}
        uniforms={{ uReveal: { value: 0 } }}
        transparent
        depthWrite={false}
        side={DoubleSide}
        toneMapped={false}
        polygonOffset
        polygonOffsetFactor={-2}
        polygonOffsetUnits={-2}
      />
    </mesh>
  );
}

function SlimeSkin({ slime, stamp, quiet }: { slime: SlimeDisplay; stamp: { current: number }; quiet: boolean }) {
  const materialRef = useRef<ShaderMaterial>(null);
  const settled = useRef(false);
  useFrame(() => {
    const blend = Math.min(1, (performance.now() - stamp.current) / STEP_MS);
    const material = materialRef.current;
    if (material) {
      material.uniforms.uQuiet.value = quiet ? 1 : 0;
      material.depthWrite = !quiet;
    }
    if (quiet && blend >= 1 && settled.current) return;
    const cover = slime.geometry.getAttribute("aCover");
    const front = slime.geometry.getAttribute("aFront");
    const coverArray = cover.array as Float32Array;
    const frontArray = front.array as Float32Array;
    for (let index = 0; index < coverArray.length; index += 1) {
      coverArray[index] = slime.shownCover[index] + (slime.targetCover[index] - slime.shownCover[index]) * blend;
      frontArray[index] = slime.shownFront[index] + (slime.targetFront[index] - slime.shownFront[index]) * blend;
    }
    cover.needsUpdate = true;
    front.needsUpdate = true;
    settled.current = blend >= 1;
  });
  return (
    <mesh geometry={slime.geometry} frustumCulled={false} renderOrder={14}>
      <shaderMaterial
        ref={materialRef}
        vertexShader={SLIME_VERT}
        fragmentShader={SLIME_FRAG}
        uniforms={{ uQuiet: { value: 0 } }}
        transparent
        depthWrite={false}
        depthTest
        side={DoubleSide}
        toneMapped={false}
        polygonOffset
        polygonOffsetFactor={-4}
        polygonOffsetUnits={-4}
      />
    </mesh>
  );
}

/**
 * Chapter aerial for the wide sheet. North runs to the right so the long parcel
 * fills the frame, then the camera eases closer and holds.
 */
function AerialApproach({ bounds, ready }: { bounds: Bounds; ready: boolean }) {
  const { camera, gl, size, invalidate } = useThree();
  const began = useRef(0);
  useFrame(() => {
    if (!(camera instanceof PerspectiveCamera)) return;
    const width = Math.max(size.width, gl.domElement.clientWidth);
    const height = Math.max(size.height, gl.domElement.clientHeight);
    if (width > 8 && height > 8 && (Math.abs(gl.domElement.width - Math.round(width)) > 2 || Math.abs(gl.domElement.height - Math.round(height)) > 2)) {
      gl.setSize(width, height, false);
    }
    if (!ready) began.current = 0;
    if (ready && began.current === 0) began.current = performance.now();
    const t = ready && began.current > 0 ? Math.min(1, (performance.now() - began.current) / 16000) : 0;
    const ease = t * t * (3 - 2 * t);
    const parcel = parcelFrame();
    const aspect = width / Math.max(1, height);
    const fov = 32;
    const vHalf = Math.tan((fov * Math.PI) / 360);
    const across = Math.max(parcel.width, bounds.radius * 1.15, 80);
    const along = Math.max(parcel.depth, bounds.radius * 2.1, across);
    const margin = 1.72 - 0.48 * ease;
    const heightForShort = (across * 0.5 * margin) / vHalf;
    const heightForLong = (along * 0.5 * margin) / (vHalf * Math.max(aspect, 0.2));
    const heightFt = Math.max(heightForShort, heightForLong, 120);
    const slide = parcel.depth * (0.08 - 0.06 * ease);
    const eye = storedToWorld(bounds.center.x, bounds.center.y + heightFt, bounds.center.z + slide);
    const focus = storedToWorld(bounds.center.x, bounds.center.y * 0.45, bounds.center.z);
    camera.fov = fov;
    camera.aspect = aspect;
    camera.near = 0.4;
    camera.far = 50000;
    camera.up.set(-1, 0, 0);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.lookAt(focus.x, focus.y, focus.z);
    camera.updateProjectionMatrix();
    invalidate();
  });
  return null;
}

function CapsulePreviewSolids({ graph }: { graph: { nodes: number[][]; edges: number[][] } }) {
  const { invalidate } = useThree();
  const solids = useMemo(() => {
    const nodeAt = new Map<number, [number, number, number]>();
    for (const row of graph.nodes) nodeAt.set(row[0], [row[1], row[2], row[3]]);
    const nodeRadius = new Map<number, number>();
    for (const edge of graph.edges) {
      const radius = Math.max(0.12, edge[3] ?? 0.55);
      nodeRadius.set(edge[0], Math.max(nodeRadius.get(edge[0]) ?? 0, radius));
      nodeRadius.set(edge[1], Math.max(nodeRadius.get(edge[1]) ?? 0, radius));
    }
    const shaft = new CylinderGeometry(1, 1, 1, 8, 1, false);
    const ball = new SphereGeometry(1, 10, 8);
    const material = new MeshStandardMaterial({
      color: "#49d7de",
      metalness: 0.08,
      roughness: 0.42,
      toneMapped: false,
      depthTest: false,
      depthWrite: false,
    });
    const cylinders = new InstancedMesh(shaft, material, graph.edges.length);
    const spheres = new InstancedMesh(ball, material.clone(), graph.nodes.length);
    const dummy = new Matrix4();
    const start = new Vector3();
    const end = new Vector3();
    const mid = new Vector3();
    const dir = new Vector3();
    const quat = new Quaternion();
    const scale = new Vector3();
    const yAxis = new Vector3(0, 1, 0);
    graph.edges.forEach((edge, index) => {
      const a = nodeAt.get(edge[0]);
      const b = nodeAt.get(edge[1]);
      if (!a || !b) return;
      start.set(a[0], a[1], a[2]);
      end.set(b[0], b[1], b[2]);
      dir.subVectors(end, start);
      const length = Math.max(dir.length(), 1e-4);
      mid.copy(start).add(end).multiplyScalar(0.5);
      quat.setFromUnitVectors(yAxis, dir.normalize());
      const radius = Math.max(0.12, edge[3] ?? 0.55);
      scale.set(radius, length, radius);
      dummy.compose(mid, quat, scale);
      cylinders.setMatrixAt(index, dummy);
    });
    graph.nodes.forEach((node, index) => {
      const radius = Math.max(0.12, nodeRadius.get(node[0]) ?? 0.55);
      dummy.compose(
        new Vector3(node[1], node[2], node[3]),
        new Quaternion(),
        new Vector3(radius, radius, radius),
      );
      spheres.setMatrixAt(index, dummy);
    });
    cylinders.instanceMatrix.needsUpdate = true;
    spheres.instanceMatrix.needsUpdate = true;
    cylinders.frustumCulled = false;
    spheres.frustumCulled = false;
    cylinders.renderOrder = 24;
    spheres.renderOrder = 25;
    return { cylinders, spheres };
  }, [graph]);
  useLayoutEffect(() => {
    invalidate();
  }, [invalidate, solids]);
  useEffect(() => () => {
    solids.cylinders.geometry.dispose();
    solids.spheres.geometry.dispose();
    (solids.cylinders.material as MeshStandardMaterial).dispose();
    (solids.spheres.material as MeshStandardMaterial).dispose();
  }, [solids]);
  return (
    <>
      <primitive object={solids.cylinders} />
      <primitive object={solids.spheres} />
    </>
  );
}

function CapsuleGraphLines({ geometry }: { geometry: BufferGeometry }) {
  const { invalidate } = useThree();
  const lines = useMemo(() => {
    const position = geometry.getAttribute("position");
    const color = geometry.getAttribute("color");
    if (!position || !color || position.count < 2) return null;
    const count = Math.floor(position.count / 2);
    const shaft = new CylinderGeometry(0.11, 0.11, 1, 5, 1, false);
    const material = new MeshBasicMaterial({
      toneMapped: false,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new InstancedMesh(shaft, material, count);
    const dummy = new Matrix4();
    const start = new Vector3();
    const end = new Vector3();
    const mid = new Vector3();
    const dir = new Vector3();
    const quat = new Quaternion();
    const scale = new Vector3();
    const yAxis = new Vector3(0, 1, 0);
    const tint = new Color();
    for (let i = 0; i < count; i += 1) {
      start.fromBufferAttribute(position, i * 2);
      end.fromBufferAttribute(position, i * 2 + 1);
      dir.subVectors(end, start);
      const length = Math.max(dir.length(), 1e-4);
      mid.copy(start).add(end).multiplyScalar(0.5);
      quat.setFromUnitVectors(yAxis, dir.normalize());
      scale.set(1, length, 1);
      dummy.compose(mid, quat, scale);
      mesh.setMatrixAt(i, dummy);
      tint.setRGB(color.getX(i * 2), color.getY(i * 2), color.getZ(i * 2));
      mesh.setColorAt(i, tint);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false;
    mesh.renderOrder = 26;
    return mesh;
  }, [geometry]);
  useLayoutEffect(() => {
    invalidate();
  }, [invalidate, lines]);
  useEffect(() => () => {
    if (!lines) return;
    lines.geometry.dispose();
    (lines.material as MeshBasicMaterial).dispose();
  }, [lines]);
  if (!lines) return null;
  return <primitive object={lines} />;
}

function Orbit({ bounds, reveal, aimToken }: { bounds: Bounds; reveal: boolean; aimToken: string }) {
  const { camera, gl, size, invalidate } = useThree();
  const target = useRef(new Vector3());
  const placedKey = useRef("");
  const revealRef = useRef(reveal);
  const heldView = useRef<{ position: Vector3; target: Vector3 } | null>(null);
  const maxDistance = Math.max(parcelFrame().span * 6, 5200);
  /** Keep orbit + wheel on the same floor — orbit used to snap back out to 30. */
  const minDistance = 0.12;
  const boundsRef = useRef(bounds);
  const tokenRef = useRef(aimToken);
  boundsRef.current = bounds;
  tokenRef.current = aimToken;

  const applyAim = (width: number, height: number, token: string, next: Bounds) => {
    if (!(camera instanceof PerspectiveCamera)) return false;
    if (width < 8 || height < 8) return false;
    // Presentation / iframe sheets often leave the drawing buffer at 300×150 while CSS is full-stage.
    if (Math.abs(gl.domElement.width - Math.round(width)) > 2 || Math.abs(gl.domElement.height - Math.round(height)) > 2) {
      gl.setSize(width, height, false);
    }
    const aspect = width / Math.max(1, height);
    const key = `${next.center.x.toFixed(1)}:${next.center.y.toFixed(1)}:${next.center.z.toFixed(1)}:${next.radius.toFixed(1)}:${Math.round(width)}x${Math.round(height)}:${token}:v5`;
    if (placedKey.current === key) return false;
    placedKey.current = key;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    const aim = aimEnclosure(next);
    target.current.copy(aim.target);
    camera.up.set(0, 1, 0);
    camera.position.copy(aim.eye);
    camera.lookAt(target.current);
    invalidate();
    return true;
  };

  useLayoutEffect(() => {
    const width = Math.max(size.width, gl.domElement.clientWidth);
    const height = Math.max(size.height, gl.domElement.clientHeight);
    applyAim(width, height, aimToken, bounds);
  }, [aimToken, bounds, camera, gl, invalidate, size.height, size.width]);

  // Keep framing until the canvas has real pixels and body bounds land (bodies can take ~40s).
  useEffect(() => {
    let alive = true;
    const tick = () => {
      if (!alive) return;
      const width = gl.domElement.clientWidth;
      const height = gl.domElement.clientHeight;
      applyAim(width, height, tokenRef.current, boundsRef.current);
    };
    tick();
    const raf = window.requestAnimationFrame(tick);
    const pulse = window.setInterval(tick, 500);
    return () => {
      alive = false;
      window.cancelAnimationFrame(raf);
      window.clearInterval(pulse);
    };
  }, [aimToken, bounds, camera, gl, invalidate]);

  useEffect(() => {
    if (reveal === revealRef.current) return;
    revealRef.current = reveal;
    if (!(camera instanceof PerspectiveCamera)) return;
    if (reveal) {
      heldView.current = { position: camera.position.clone(), target: target.current.clone() };
      const view = { width: Math.max(1, size.width), height: Math.max(1, size.height) };
      const placedTarget = placePerspective(camera, view, parcelFrame(), "site");
      target.current.copy(placedTarget);
      return;
    }
    const held = heldView.current;
    if (!held) return;
    camera.position.copy(held.position);
    target.current.copy(held.target);
    camera.up.set(0, 1, 0);
    camera.lookAt(target.current);
  }, [camera, reveal, size.height, size.width]);

  useEffect(() => {
    const element = gl.domElement;
    const right = new Vector3();
    const up = new Vector3();
    const offset = new Vector3();
    const pan = new Vector3();
    const pointer = new Vector2();
    const raycaster = new Raycaster();
    const plane = new Plane();
    const hit = new Vector3();
    const held = new Vector3();
    let last: { x: number; y: number; button: number; moved: boolean } | null = null;

    const panBy = (dx: number, dy: number) => {
      camera.updateMatrixWorld();
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      up.setFromMatrixColumn(camera.matrixWorld, 1);
      const width = camera instanceof PerspectiveCamera
        ? 2 * Math.tan((camera.fov * Math.PI) / 360) * camera.position.distanceTo(target.current) * camera.aspect
        : 1;
      const feetPerPixel = width / Math.max(1, element.clientWidth);
      pan.copy(right).multiplyScalar(-dx * feetPerPixel).addScaledVector(up, dy * feetPerPixel);
      target.current.add(pan);
      camera.position.add(pan);
    };
    const orbitBy = (dx: number, dy: number) => {
      offset.copy(camera.position).sub(target.current);
      const radius = Math.max(minDistance, offset.length());
      let theta = Math.atan2(offset.x, offset.z);
      let phi = Math.acos(Math.min(1, Math.max(-1, offset.y / radius)));
      theta -= dx * 0.005;
      phi = Math.min(2.95, Math.max(0.08, phi - dy * 0.005));
      offset.set(radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi), radius * Math.sin(phi) * Math.cos(theta));
      camera.position.copy(target.current).add(offset);
      camera.up.set(0, 1, 0);
      camera.lookAt(target.current);
    };
    const pointUnderCursor = (clientX: number, clientY: number) => {
      const rect = element.getBoundingClientRect();
      pointer.set(
        ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      camera.getWorldDirection(offset);
      plane.setFromNormalAndCoplanarPoint(offset, target.current);
      return raycaster.ray.intersectPlane(plane, hit);
    };
    const zoomBy = (delta: number, clientX: number, clientY: number) => {
      if (!(camera instanceof PerspectiveCamera)) return;
      const before = pointUnderCursor(clientX, clientY);
      if (before) held.copy(before);
      const distance = Math.max(minDistance, camera.position.distanceTo(target.current));
      /** Mix scale + step so close-up scrolls keep moving instead of stalling at the floor. */
      const scaled = distance * Math.exp(delta);
      const stepped = distance + delta * Math.max(distance * 0.35, 8);
      const next = Math.min(maxDistance, Math.max(minDistance, delta > 0 ? Math.max(scaled, stepped) : Math.min(scaled, stepped)));
      if (Math.abs(next - distance) < 1e-5) return;
      offset.copy(camera.position).sub(target.current).setLength(next);
      camera.position.copy(target.current).add(offset);
      camera.updateMatrixWorld();
      if (!before) return;
      const after = pointUnderCursor(clientX, clientY);
      if (!after) return;
      pan.copy(held).sub(after);
      camera.position.add(pan);
      target.current.add(pan);
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 && event.button !== 2) return;
      last = { x: event.clientX, y: event.clientY, button: event.button, moved: false };
      element.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!last) return;
      if (!last.moved && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 3) return;
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      last.moved = true;
      last.x = event.clientX;
      last.y = event.clientY;
      if (last.button === 2) panBy(dx, dy);
      else orbitBy(dx, dy);
      invalidate();
    };
    const release = (event: PointerEvent) => {
      if (event.type !== "pointercancel" && event.button !== 0 && event.button !== 2) return;
      last = null;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
      zoomBy(event.deltaY * unit * 0.0018, event.clientX, event.clientY);
      invalidate();
    };
    const menu = (event: Event) => event.preventDefault();
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", release);
    element.addEventListener("pointercancel", release);
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("contextmenu", menu);
    return () => {
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", release);
      element.removeEventListener("pointercancel", release);
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("contextmenu", menu);
    };
  }, [camera, gl, invalidate, maxDistance, minDistance]);

  return null;
}

function parcelFrame(): SiteFrame {
  const ring = (context as SiteContext).site.ring;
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
  const width = maxX - minX;
  const depth = maxZ - minZ;
  return { cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2, width, depth, span: Math.max(width, depth) };
}

function aimEnclosure(bounds: Bounds) {
  // Fill the generation pane without cropping — closer now that the left panel is gone.
  const span = Math.max(bounds.radius * 2, 80);
  const reach = 0.38;
  const eye = storedToWorld(
    bounds.center.x - span * reach * 0.85,
    bounds.center.y + span * reach * 0.32,
    bounds.center.z + span * reach * 0.55,
  );
  const focus = storedToWorld(bounds.center.x, bounds.center.y * 0.82, bounds.center.z);
  return {
    eye: new Vector3(eye.x, eye.y, eye.z),
    target: new Vector3(focus.x, focus.y, focus.z),
  };
}

const SLIME_VERT = `
  attribute float aCover;
  attribute float aFront;
  attribute float aSpan;
  varying float vCover;
  varying float vFront;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    vec3 n = normalize(normal);
    float presence = smoothstep(0.04, 0.22, aCover);
    float mass = clamp(aCover, 0.0, 1.0);
    float thin = presence * (0.05 + 0.18 * mass);
    float thick = presence * (0.32 + 1.35 * mass);
    float lift = mix(thin, thick, clamp(aSpan, 0.0, 1.0));
    vec3 displaced = position + n * lift;
    vCover = aCover;
    vFront = aFront;
    vNormal = normalize(mat3(modelMatrix) * n);
    vWorld = (modelMatrix * vec4(displaced, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const SLIME_FRAG = `
  precision highp float;
  uniform float uQuiet;
  varying float vCover;
  varying float vFront;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    float presence = smoothstep(0.04, 0.18, vCover);
    if (presence < 0.02) discard;
    vec3 n = normalize(vNormal);
    vec3 viewDir = normalize(cameraPosition - vWorld);
    vec3 key = normalize(vec3(0.32, 0.86, 0.28));
    vec3 fill = normalize(vec3(-0.4, 0.22, -0.45));
    float wrap = clamp(dot(n, key) * 0.55 + 0.55, 0.0, 1.0);
    float bounce = clamp(dot(n, fill) * 0.4 + 0.55, 0.0, 1.0);
    float spec = pow(max(dot(reflect(-key, n), viewDir), 0.0), 48.0);
    vec3 skin = vec3(0.95, 0.95, 0.93);
    vec3 shade = vec3(0.70, 0.72, 0.71);
    vec3 color = mix(shade, skin, wrap);
    color = mix(color, skin, bounce * 0.18);
    color += vec3(1.0) * spec * 0.12;
    color += vec3(1.0) * smoothstep(0.2, 0.9, vFront) * 0.05;
    float alpha = presence * mix(1.0, 0.05, uQuiet);
    if (alpha < 0.03) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

const MEMBRANE_VERT = `
  uniform float uReveal;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    vec3 n = normalize(normal);
    vec3 displaced = position;
    vNormal = normalize(mat3(modelMatrix) * n);
    vWorld = (modelMatrix * vec4(displaced, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const MEMBRANE_FRAG = `
  precision highp float;
  uniform float uReveal;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    if (uReveal < 0.02) discard;
    vec3 n = normalize(vNormal);
    vec3 viewDir = normalize(cameraPosition - vWorld);
    vec3 key = normalize(vec3(0.32, 0.86, 0.28));
    float wrap = clamp(dot(n, key) * 0.5 + 0.58, 0.0, 1.0);
    float spec = pow(max(dot(reflect(-key, n), viewDir), 0.0), 40.0);
    vec3 skin = vec3(0.94, 0.94, 0.91);
    vec3 shade = vec3(0.66, 0.68, 0.67);
    vec3 color = mix(shade, skin, wrap) + spec * 0.1;
    gl_FragColor = vec4(color, uReveal);
  }
`;

type SlimeDisplay = {
  geometry: BufferGeometry;
  faceVerts: Int32Array;
  degree: Float32Array;
  neighbors: Int32Array[];
  shownCover: Float32Array;
  shownFront: Float32Array;
  targetCover: Float32Array;
  targetFront: Float32Array;
  scratchCover: Float32Array;
  scratchFront: Float32Array;
};

function buildSlimeDisplay(surface: ExteriorSurface): SlimeDisplay {
  const welded = new Map<string, number>();
  const coords: number[] = [];
  const weld = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * 100) / 100}:${Math.round(y * 100) / 100}:${Math.round(z * 100) / 100}`;
    const found = welded.get(key);
    if (found != null) return found;
    const id = coords.length / 3;
    coords.push(x, y, z);
    welded.set(key, id);
    return id;
  };
  const cornerOf = new Int32Array(surface.faceCount * 4);
  for (let face = 0; face < surface.faceCount; face += 1) {
    const base = face * 12;
    for (let corner = 0; corner < 4; corner += 1) {
      const at = base + corner * 3;
      cornerOf[face * 4 + corner] = weld(surface.corners[at], surface.corners[at + 1], surface.corners[at + 2]);
    }
  }
  const edges = new Map<string, number>();
  const add = (x: number, y: number, z: number) => {
    const id = coords.length / 3;
    coords.push(x, y, z);
    return id;
  };
  const midpoint = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const found = edges.get(key);
    if (found != null) return found;
    const id = add(
      (coords[a * 3] + coords[b * 3]) * 0.5,
      (coords[a * 3 + 1] + coords[b * 3 + 1]) * 0.5,
      (coords[a * 3 + 2] + coords[b * 3 + 2]) * 0.5,
    );
    edges.set(key, id);
    return id;
  };
  const indices: number[] = [];
  const faceVerts = new Int32Array(surface.faceCount * 9);
  faceVerts.fill(-1);
  const push = (a: number, b: number, c: number) => {
    if (a === b || b === c || c === a) return;
    indices.push(a, b, c);
  };
  for (let face = 0; face < surface.faceCount; face += 1) {
    const a = cornerOf[face * 4];
    const b = cornerOf[face * 4 + 1];
    const c = cornerOf[face * 4 + 2];
    const d = cornerOf[face * 4 + 3];
    if (a === b || b === c || c === d || d === a) continue;
    const m01 = midpoint(a, b);
    const m12 = midpoint(b, c);
    const m23 = midpoint(c, d);
    const m30 = midpoint(d, a);
    const center = add(
      (coords[a * 3] + coords[b * 3] + coords[c * 3] + coords[d * 3]) * 0.25,
      (coords[a * 3 + 1] + coords[b * 3 + 1] + coords[c * 3 + 1] + coords[d * 3 + 1]) * 0.25,
      (coords[a * 3 + 2] + coords[b * 3 + 2] + coords[c * 3 + 2] + coords[d * 3 + 2]) * 0.25,
    );
    const slot = face * 9;
    faceVerts[slot] = a;
    faceVerts[slot + 1] = b;
    faceVerts[slot + 2] = c;
    faceVerts[slot + 3] = d;
    faceVerts[slot + 4] = m01;
    faceVerts[slot + 5] = m12;
    faceVerts[slot + 6] = m23;
    faceVerts[slot + 7] = m30;
    faceVerts[slot + 8] = center;
    push(a, m01, center);
    push(m01, b, center);
    push(b, m12, center);
    push(m12, c, center);
    push(c, m23, center);
    push(m23, d, center);
    push(d, m30, center);
    push(m30, a, center);
  }
  const vertexCount = coords.length / 3;
  const degree = new Float32Array(vertexCount);
  for (let index = 0; index < faceVerts.length; index += 1) {
    const vertex = faceVerts[index];
    if (vertex >= 0) degree[vertex] += 1;
  }
  const indexArray = Uint32Array.from(indices);
  const neighbors: number[][] = Array.from({ length: vertexCount }, () => []);
  const seen: Set<number>[] = Array.from({ length: vertexCount }, () => new Set<number>());
  const link = (a: number, b: number) => {
    if (a === b || seen[a].has(b)) return;
    seen[a].add(b);
    neighbors[a].push(b);
  };
  for (let index = 0; index < indexArray.length; index += 3) {
    const a = indexArray[index];
    const b = indexArray[index + 1];
    const c = indexArray[index + 2];
    link(a, b); link(b, a);
    link(b, c); link(c, b);
    link(c, a); link(a, c);
  }
  const geometry = new BufferGeometry();
  const positions = Float32Array.from(coords);
  softenDisplayedShell(positions, indexArray, 4, 0.4);
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(indexArray, 1));
  geometry.computeVertexNormals();
  geometry.setAttribute("aCover", new BufferAttribute(new Float32Array(vertexCount), 1));
  geometry.setAttribute("aFront", new BufferAttribute(new Float32Array(vertexCount), 1));
  geometry.setAttribute("aSpan", new BufferAttribute(new Float32Array(vertexCount), 1));
  return {
    geometry,
    faceVerts,
    degree,
    neighbors: neighbors.map((ring) => Int32Array.from(ring)),
    shownCover: new Float32Array(vertexCount),
    shownFront: new Float32Array(vertexCount),
    targetCover: new Float32Array(vertexCount),
    targetFront: new Float32Array(vertexCount),
    scratchCover: new Float32Array(vertexCount),
    scratchFront: new Float32Array(vertexCount),
  };
}

function paintSlime(growth: GrowthState, slime: SlimeDisplay, span: Float32Array | null) {
  const cover = slime.targetCover;
  const front = slime.targetFront;
  cover.fill(0);
  front.fill(0);
  const { deposit, coveredAt, step } = growth;
  for (let face = 0; face < growth.surface.faceCount; face += 1) {
    const strength = deposit[face];
    if (strength < 0.08) continue;
    const norm = 0.42 + 0.58 * Math.min(1, strength / 2.4);
    const age = coveredAt[face] >= 0 ? step - coveredAt[face] : 99;
    const leading = age >= 0 && age <= 6 ? (1 - age / 7) * norm : 0;
    const slot = face * 9;
    for (let corner = 0; corner < 9; corner += 1) {
      const vertex = slime.faceVerts[slot + corner];
      if (vertex < 0) continue;
      cover[vertex] += norm;
      if (leading > 0) front[vertex] += leading;
    }
  }
  const softCover = slime.scratchCover;
  const softFront = slime.scratchFront;
  for (let vertex = 0; vertex < cover.length; vertex += 1) {
    const weight = slime.degree[vertex] || 1;
    cover[vertex] /= weight;
    front[vertex] = Math.min(1, front[vertex] / weight);
  }
  for (let blur = 0; blur < 2; blur += 1) {
    for (let vertex = 0; vertex < cover.length; vertex += 1) {
      const ring = slime.neighbors[vertex];
      let coverSum = 0;
      let frontSum = 0;
      for (let index = 0; index < ring.length; index += 1) {
        coverSum += cover[ring[index]];
        frontSum += front[ring[index]];
      }
      const count = ring.length || 1;
      const leaked = cover[vertex] < 0.02 ? 0.06 : 0.28;
      softCover[vertex] = cover[vertex] * (1 - leaked) + (coverSum / count) * leaked;
      softFront[vertex] = front[vertex] * (1 - leaked) + (frontSum / count) * leaked;
    }
    cover.set(softCover);
    front.set(softFront);
  }
  const attribute = slime.geometry.getAttribute("aSpan");
  const values = attribute.array as Float32Array;
  if (span && span.length === growth.surface.faceCount) {
    values.fill(0);
    const weight = new Float32Array(values.length);
    for (let face = 0; face < growth.surface.faceCount; face += 1) {
      const value = span[face];
      const slot = face * 9;
      for (let corner = 0; corner < 9; corner += 1) {
        const vertex = slime.faceVerts[slot + corner];
        if (vertex < 0) continue;
        values[vertex] += value;
        weight[vertex] += 1;
      }
    }
    for (let vertex = 0; vertex < values.length; vertex += 1) {
      if (weight[vertex] > 0) values[vertex] /= weight[vertex];
    }
  }
  attribute.needsUpdate = true;
}

function softenDisplayedShell(
  positions: Float32Array,
  indices: Uint32Array,
  passes: number,
  maxDrift: number,
  pinBoundary = true,
  maxStep = 0.7,
) {
  softenWithLinks(positions, shellLinks(indices, positions.length / 3), passes, maxDrift, pinBoundary, maxStep);
}

function shellLinks(indices: Uint32Array, vertexCount: number) {
  const degree = new Int32Array(vertexCount);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(vertexCount + 1);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[vertexCount]);
  const cursor = new Int32Array(offset);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  const pin = new Uint8Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const start = offset[vertex];
    const end = offset[vertex + 1];
    for (let index = start; index < end; index += 1) {
      const neighbor = neighbors[index];
      let count = 0;
      for (let scan = start; scan < end; scan += 1) if (neighbors[scan] === neighbor) count += 1;
      if (count === 1) {
        pin[vertex] = 1;
        break;
      }
    }
  }
  return { offset, neighbors, pin };
}

function softenWithLinks(
  positions: Float32Array,
  links: { offset: Int32Array; neighbors: Int32Array; pin: Uint8Array },
  passes = 14,
  maxDrift = 4,
  pinBoundary = true,
  maxStep = 0.7,
) {
  const source = positions.slice();
  const next = new Float32Array(positions.length);
  const vertexCount = links.pin.length;
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const at = vertex * 3;
      if ((pinBoundary && links.pin[vertex]) || links.offset[vertex] === links.offset[vertex + 1]) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      let count = 0;
      for (let index = links.offset[vertex]; index < links.offset[vertex + 1]; index += 1) {
        const neighbor = links.neighbors[index] * 3;
        x += positions[neighbor];
        y += positions[neighbor + 1];
        z += positions[neighbor + 2];
        count += 1;
      }
      x /= count;
      y /= count;
      z /= count;
      const lx = x - positions[at];
      const ly = y - positions[at + 1];
      const lz = z - positions[at + 2];
      const length = Math.hypot(lx, ly, lz);
      if (length <= 0.03) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      const response = Math.min(1, (length - 0.03) / 0.08);
      let dx = lx * 0.75 * response;
      let dy = ly * 0.75 * response;
      let dz = lz * 0.75 * response;
      const step = Math.hypot(dx, dy, dz);
      if (step > maxStep) {
        const scale = maxStep / step;
        dx *= scale;
        dy *= scale;
        dz *= scale;
      }
      next[at] = positions[at] + dx;
      next[at + 1] = positions[at + 1] + dy;
      next[at + 2] = positions[at + 2] + dz;
      const drift = Math.hypot(next[at] - source[at], next[at + 1] - source[at + 1], next[at + 2] - source[at + 2]);
      if (drift > maxDrift) {
        const scale = maxDrift / drift;
        next[at] = source[at] + (next[at] - source[at]) * scale;
        next[at + 1] = source[at + 1] + (next[at + 1] - source[at + 1]) * scale;
        next[at + 2] = source[at + 2] + (next[at + 2] - source[at + 2]) * scale;
      }
    }
    positions.set(next);
  }
}

type Bounds = { center: Vector3; radius: number };

function boundsOf(surface: ExteriorSurface): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < surface.centers.length; index += 3) {
    minX = Math.min(minX, surface.centers[index]);
    minY = Math.min(minY, surface.centers[index + 1]);
    minZ = Math.min(minZ, surface.centers[index + 2]);
    maxX = Math.max(maxX, surface.centers[index]);
    maxY = Math.max(maxY, surface.centers[index + 1]);
    maxZ = Math.max(maxZ, surface.centers[index + 2]);
  }
  const center = new Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const radius = Math.max(20, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.55);
  return { center, radius };
}

function boundsOfBodies(bodies: DisplayBodies | null): Bounds | null {
  if (!bodies) return null;
  // Void wraps the mass — one decode is enough for a stable open framing.
  const fromVoid = boundsFromPacked(bodies.voidMesh);
  if (fromVoid) return fromVoid;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let counted = 0;
  for (const solid of bodies.solids ?? []) {
    const next = samplePackedExtents(solid);
    if (!next) continue;
    minX = Math.min(minX, next.minX);
    minY = Math.min(minY, next.minY);
    minZ = Math.min(minZ, next.minZ);
    maxX = Math.max(maxX, next.maxX);
    maxY = Math.max(maxY, next.maxY);
    maxZ = Math.max(maxZ, next.maxZ);
    counted += 1;
    if (counted >= 12) break;
  }
  if (counted < 1 || !Number.isFinite(minX)) return null;
  const center = new Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const radius = Math.max(20, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.55);
  return { center, radius };
}

function boundsFromPacked(packed: PackedMesh | null | undefined): Bounds | null {
  const extents = samplePackedExtents(packed);
  if (!extents) return null;
  const center = new Vector3((extents.minX + extents.maxX) / 2, (extents.minY + extents.maxY) / 2, (extents.minZ + extents.maxZ) / 2);
  const radius = Math.max(20, Math.hypot(extents.maxX - extents.minX, extents.maxY - extents.minY, extents.maxZ - extents.minZ) * 0.55);
  return { center, radius };
}

function samplePackedExtents(packed: PackedMesh | null | undefined) {
  if (!packed?.positions) return null;
  const positions = decodeF32(packed.positions);
  if (positions.length < 9) return null;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const stride = Math.max(3, Math.floor(positions.length / 9000) * 3);
  for (let index = 0; index + 2 < positions.length; index += stride) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function unpackSpan(packed: PackedSubstrate, faceCount: number) {
  if (!packed.span) return new Float32Array(faceCount);
  const field = decodeF32(packed.span);
  if (field.length !== faceCount) return new Float32Array(faceCount);
  return field;
}

function unpackOpenness(packed: PackedSubstrate, faceCount: number) {
  if (!packed.openness) return new Float32Array(faceCount).fill(0.45);
  const field = decodeF32(packed.openness);
  if (field.length !== faceCount) return new Float32Array(faceCount).fill(0.45);
  return field;
}

function unpackSurface(packed: PackedSubstrate): ExteriorSurface {
  return {
    faceCount: packed.faceCount,
    centers: decodeF32(packed.centers),
    normals: decodeF32(packed.normals),
    areas: decodeF32(packed.areas),
    neighbors: decodeI32(packed.neighbors),
    corners: decodeF32(packed.corners),
  };
}

function decodeF32(value: string) {
  const bytes = decodeBytes(value);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function decodeU16(value: string) {
  const bytes = decodeBytes(value);
  return new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
}

function decodeU8(value: string) {
  return decodeBytes(value);
}

function decodeU32(value: string) {
  const bytes = decodeBytes(value);
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function decodeI32(value: string) {
  const bytes = decodeBytes(value);
  return new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function decodeBytes(value: string) {
  const binary = atob(value);
  const length = binary.length;
  const bytes = new Uint8Array(length);
  let index = 0;
  for (; index + 3 < length; index += 4) {
    bytes[index] = binary.charCodeAt(index);
    bytes[index + 1] = binary.charCodeAt(index + 1);
    bytes[index + 2] = binary.charCodeAt(index + 2);
    bytes[index + 3] = binary.charCodeAt(index + 3);
  }
  for (; index < length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
