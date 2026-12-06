"use client";

import { useEffect, useState } from "react";
import { CompatibilityFilm } from "@/components/hybrid/final-cluster-method";
import { SiteWorkspace } from "@/components/site/site-workspace";
import { ProcessGeneration } from "@/components/process-generation-view";
import { WindRose } from "@/components/site/wind-rose";
import { ProcessMorphology, type SampleFrame } from "@/components/vertical-process-stage";
import type { DevelopPlate } from "@/components/process-develop-view";
import { playClock, playSeconds } from "@/components/demo-workflow/explain-clock";
import { InterpretationSelectionFilm } from "@/components/demo-workflow/interpretation-process-board";
import { decodeSolidifiedMesh, type EncodedSolidifiedMesh } from "@/lib/skill3/solidified-mesh";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { windSummary } from "@/lib/skill5/wind";
import styles from "@/components/demo-workflow/process-overview.module.css";

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function Still({ src, label, cover = false }: { src: string; label: string; cover?: boolean }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img className={styles.film} src={src} alt="" draggable={false} aria-label={label} data-cover={cover ? "true" : undefined} />
  );
}

function DevelopFilm() {
  const [plates, setPlates] = useState<DevelopPlate[]>([]);
  const [meshes, setMeshes] = useState<Record<number, IsoMesh>>({});
  const [solid, setSolid] = useState<IsoMesh | null>(null);
  const [phase, setPhase] = useState<"develop" | "solid">("develop");
  const [cycle, setCycle] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ archetype: "vertical-void", candidate: "351", continuation: "N24" });
    fetch(`/api/vertical/process-replay?${params}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => (response.ok ? response.json() as Promise<{ trailSize: number; decisions: { iteration: number; reason: SampleFrame["reason"] }[]; plates: string }> : null))
      .then((body) => {
        if (controller.signal.aborted || !body?.plates || !body.decisions?.length) return;
        const binary = atob(body.plates);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        const cell = body.trailSize * body.trailSize;
        const frames = body.decisions.map((decision, index) => ({
          iteration: decision.iteration,
          trails: bytes.subarray(index * cell, (index + 1) * cell),
          trailSize: body.trailSize,
          peak: 255,
          reason: decision.reason,
        }));
        const kept = frames.filter((frame) => frame.reason).sort((left, right) => left.iteration - right.iteration);
        if (kept.length < 2) return;
        const span = Math.max(1, kept[kept.length - 1].iteration - kept[0].iteration);
        setPlates(kept.map((frame) => ({
          iteration: frame.iteration,
          z: (frame.iteration - kept[0].iteration) / span,
          trails: frame.trails,
          trailSize: frame.trailSize,
          peak: frame.peak,
        })));
      })
      .catch(() => undefined);
    fetch(`/api/vertical/process-form?${params}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => (response.ok ? response.json() as Promise<{ frames?: { retained: number; geometry?: EncodedSolidifiedMesh }[] }> : null))
      .then((body) => {
        if (controller.signal.aborted) return;
        const next: Record<number, IsoMesh> = {};
        for (const frame of body?.frames ?? []) {
          if (!frame.geometry?.positions || !frame.geometry.normals || !frame.geometry.indices) continue;
          next[frame.retained] = decodeSolidifiedMesh(frame.geometry);
        }
        setMeshes(next);
      })
      .catch(() => undefined);
    fetch("/api/vertical/solidified?archetype=vertical-void&candidate=351&continuation=N24", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => (response.ok ? response.json() as Promise<{ geometry?: EncodedSolidifiedMesh }> : null))
      .then((body) => {
        if (!controller.signal.aborted && body?.geometry) setSolid(decodeSolidifiedMesh(body.geometry));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (phase !== "solid") return;
    const timer = window.setTimeout(() => {
      setPhase("develop");
      setCycle((value) => value + 1);
    }, 2800);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (reducedMotion()) {
    return solid ? <ProcessMorphology mesh={solid} cacheIdentity="overview-solid-still" frame="module" insideBox /> : null;
  }
  if (phase === "solid" && solid) {
    return <ProcessMorphology mesh={solid} cacheIdentity="overview-solid" frame="module" insideBox />;
  }
  return (
    <ProcessGeneration
      key={cycle}
      plates={plates}
      meshes={meshes}
      autoplay
      onEngage={() => undefined}
      onComplete={() => setPhase("solid")}
    />
  );
}

const WIND_ROSES = (["spring", "summer", "autumn", "winter"] as const).map((id) => ({
  id,
  label: id === "spring" ? "Spring" : id === "summer" ? "Summer" : id === "autumn" ? "Fall" : "Winter",
  summary: windSummary(id, 0, "all"),
}));

const WIND_SPEEDS = WIND_ROSES.flatMap((rose) => rose.summary.sectors.filter((sector) => sector.hours > 0).map((sector) => sector.meanSpeed));
const WIND_SLOW = WIND_SPEEDS.length ? Math.min(...WIND_SPEEDS) : 0;
const WIND_FAST = WIND_SPEEDS.length ? Math.max(...WIND_SPEEDS) : 1;

/** The four site wind roses, Spring through Winter, each held in turn. */
function WindRosesFilm() {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (reducedMotion()) return;
    let frame = 0;
    const started = performance.now();
    const clock = playClock();
    let shown = 0;
    const tick = (now: number) => {
      const next = Math.floor(playSeconds(now, started, clock) / 2.6) % WIND_ROSES.length;
      if (next !== shown) {
        shown = next;
        setIndex(next);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  const rose = WIND_ROSES[index];
  const moving = Math.max(1, rose.summary.sectors.reduce((sum, sector) => sum + sector.hours, 0));
  return (
    <div className={styles.plate} aria-label={`Site wind, ${rose.label}`}>
      <WindRose
        sectors={rose.summary.sectors}
        movingHours={moving}
        prevailingIndex={rose.summary.prevailing?.index ?? null}
        slow={WIND_SLOW}
        fast={WIND_FAST}
      />
    </div>
  );
}

/** One interior still from the Rendering catalogue. The Interior category is preferred. */
function InteriorRenderFilm() {
  const [picture, setPicture] = useState<{ src: string; label: string } | null>(null);

  useEffect(() => {
    let live = true;
    void fetch("/api/rendering/catalogue", { cache: "no-store" })
      .then(async (response) => (response.ok ? response.json() as Promise<{ renders?: { id: string; title: string; category: string; order: number; updatedAt: string; showInPresentation?: boolean; media?: { kind?: string } }[] }> : null))
      .then((body) => {
        if (!live || !body?.renders) return;
        const images = body.renders.filter((item) => item.media?.kind === "image" && item.showInPresentation !== false);
        const interiors = images.filter((item) => item.category === "interior").sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
        const chosen = interiors[0] ?? images.find((item) => item.id === "R15");
        if (!chosen) return;
        const params = new URLSearchParams({ v: chosen.updatedAt });
        setPicture({ src: `/api/rendering/media/${chosen.id}?${params.toString()}`, label: chosen.title });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (!picture) return null;
  return <Still src={picture.src} label={picture.label} cover />;
}

/** The Show 3D Zoning rise, repeated, with the lab chrome left outside the slot. */
function ZoningVolumeFilm() {
  return (
    <div className={styles.film} aria-label="3D zoning">
      <SiteWorkspace sheet="zoning" fit="site" zoningPace={1.35} presentZoningVolume />
    </div>
  );
}

/** The overview film for one chapter. Later chapters stay empty. */
export function OverviewFilm({ id }: { id: string }) {
  if (id === "research") return <Still src="/assets/skill0/physarum-growth.gif" label="Physarum expanding" />;
  if (id === "generative") return <Still src="/assets/skill0/void-growth-2.gif" label="Vertical Void generation" />;
  if (id === "vertical") return <DevelopFilm />;
  if (id === "context") return <WindRosesFilm />;
  if (id === "strategy") return <ZoningVolumeFilm />;
  if (id === "connection") return <CompatibilityFilm />;
  if (id === "interpretation") return <InterpretationSelectionFilm />;
  if (id === "product") return <InteriorRenderFilm />;
  return null;
}
