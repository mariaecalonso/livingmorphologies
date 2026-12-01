"use client";

import { useEffect, useState } from "react";
import context from "@/data/skill5/herald-site.json";
import { CompatibilityFilm } from "@/components/hybrid/final-cluster-method";
import { ProcessGeneration } from "@/components/process-generation-view";
import { SiteViewport } from "@/components/site/site-viewport";
import { ProcessMorphology, type SampleFrame } from "@/components/vertical-process-stage";
import type { DevelopPlate } from "@/components/process-develop-view";
import { decodeSolidifiedMesh, type EncodedSolidifiedMesh } from "@/lib/skill3/solidified-mesh";
import type { IsoMesh } from "@/lib/scan/isomesh";
import type { SiteContext } from "@/lib/skill5/site-model";
import styles from "@/components/demo-workflow/process-overview.module.css";

const site = context as SiteContext;

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function Still({ src, label }: { src: string; label: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img className={styles.film} src={src} alt="" draggable={false} aria-label={label} />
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

function SiteFilm() {
  return (
    <SiteViewport
      context={site}
      mode="perspective"
      fit="site"
      showGrid={false}
      showAerial={false}
      frameToken={0}
      appearance="model"
      framing="model"
      showSunPath={false}
      showShadows={false}
      glide={!reducedMotion()}
      onReadout={() => undefined}
    />
  );
}

/** The overview film for one chapter. Later chapters stay empty. */
export function OverviewFilm({ id }: { id: string }) {
  if (id === "research") return <Still src="/assets/skill0/physarum-growth.gif" label="Physarum expanding" />;
  if (id === "generative") return <Still src="/assets/skill0/void-growth-2.gif" label="Vertical Void generation" />;
  if (id === "vertical") return <DevelopFilm />;
  if (id === "context") return <SiteFilm />;
  if (id === "strategy") return <CompatibilityFilm />;
  return null;
}
