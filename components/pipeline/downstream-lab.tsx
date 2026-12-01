"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import "@/app/lab/site/site-interface.css";
import "@/app/lab/site/enclosure-workbench.css";
import { EnclosureView } from "@/components/enclosure/enclosure-view";
import { EnclosureExploded } from "@/components/enclosure/enclosure-exploded";
import { EnclosureAnalysis } from "@/components/enclosure/enclosure-analysis";
import { warmEnclosurePayloads } from "@/components/enclosure/warm-payloads";
import { DEFAULT_ENCLOSURE_LAYERS, type EnclosureLayerState } from "@/components/enclosure/enclosure-layers";
import type { ResolvedPipeline } from "@/lib/skill5/downstream-pipeline";
import { LabContractPanel } from "./lab-contract-panel";
import { loadPipeline, statusLabel, subscribePipeline } from "./pipeline-client";

type Stage = "enclosure" | "slicing" | "drawing" | "rendering";

function Row({ label, value }: { label: string; value: string }) {
  return (
    <p className="site-stat">
      <span>{label}</span>
      <strong>{value || "—"}</strong>
    </p>
  );
}

type CatalogueBody = {
  slices?: { sliceId: string; name: string; type: string; status: string; showContext: boolean; view?: { label?: string; keepNormalSide?: boolean } }[];
  drawings?: { drawingId: string; sourceSliceId: string; revision: number; status: string }[];
  production?: string;
};

function liveStatusFor(stage: Stage, pipeline: ResolvedPipeline | null) {
  if (!pipeline) return "No source";
  if (stage === "enclosure") {
    if (!pipeline.enclosure.validInput) return "No valid Current Integrated Architectural Model";
    return statusLabel(pipeline.enclosure.status);
  }
  if (stage === "slicing") return statusLabel(pipeline.finalEnclosedModel.status);
  if (stage === "drawing") return statusLabel(pipeline.finalEnclosedModel.status);
  return statusLabel(pipeline.rendering.status);
}

export function DownstreamLab({ stage, children }: { stage: Stage; children?: ReactNode }) {
  const [pipeline, setPipeline] = useState<ResolvedPipeline | null>(null);
  const [catalogue, setCatalogue] = useState<CatalogueBody | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layers, setLayers] = useState<EnclosureLayerState>(DEFAULT_ENCLOSURE_LAYERS);
  const [sideReady, setSideReady] = useState(false);
  const patchLayers = useCallback((next: Partial<EnclosureLayerState>) => {
    setLayers((current) => ({ ...current, ...next }));
  }, []);

  useEffect(() => {
    let live = true;
    const load = () => {
      void loadPipeline().then((body) => {
        if (!live) return;
        setPipeline(body);
        setError(null);
      }).catch((reason: unknown) => {
        if (live) setError(reason instanceof Error ? reason.message : "The pipeline could not be read.");
      });
    };
    load();
    if (stage === "enclosure") warmEnclosurePayloads();
    if (stage === "drawing") {
      void fetch("/api/documentation/catalogue", { cache: "no-store" }).then(async (response) => {
        if (!live) return;
        if (response.ok) setCatalogue(await response.json() as CatalogueBody);
      }).catch(() => undefined);
    }
    return subscribePipeline(load);
  }, [stage]);

  useEffect(() => {
    if (stage !== "enclosure") return undefined;
    setSideReady(false);
    /** Brief delay so the main viewport claims the first paint. */
    const timer = window.setTimeout(() => setSideReady(true), 1800);
    return () => window.clearTimeout(timer);
  }, [stage]);

  const enclosure = pipeline?.enclosure;
  const model = pipeline?.finalEnclosedModel;
  const site = pipeline?.siteContext;
  const liveStatus = liveStatusFor(stage, pipeline);
  const outputFulfilled = stage === "enclosure"
    ? Boolean(model?.geometryRef) && enclosure?.status === "current-source"
    : false;

  if (stage === "enclosure") {
    const phase = layers.showSecondary
      ? "subdivision"
      : layers.showDegree
        ? "coverage"
        : layers.showZoning
          ? "zoning"
          : "organism";
    return (
      <main
        className="site-view"
        data-panels="model"
        data-sheet="enclosure"
        data-pipeline-stage="enclosure"
        data-pipeline-status={enclosure?.status}
        data-enclosure-layout="workbench"
        data-enclosure-phase={phase}
      >
        <section className="site-stage" aria-label="enclosure" data-enclosure-split="true">
          <div className="site-enclosure-workbench">
            <header className="site-enclosure-masthead">
              <h1 className="site-enclosure-title">Enclosure <span>///</span></h1>
              <nav className="site-enclosure-progress" aria-label="Enclosure progression">
                <span data-active={phase === "organism" || undefined} data-done={phase !== "organism" || undefined}>Organism</span>
                <i aria-hidden="true" />
                <span data-active={phase === "zoning" || undefined} data-done={phase === "coverage" || phase === "subdivision" || undefined}>Zoning</span>
                <i aria-hidden="true" />
                <span data-active={phase === "coverage" || undefined} data-done={phase === "subdivision" || undefined}>Coverage</span>
                <i aria-hidden="true" />
                <span data-active={phase === "subdivision" || undefined}>Subdivision</span>
              </nav>
            </header>
            <div className="site-enclosure-split">
              <div className="site-enclosure-gen">
                <EnclosureView layers={layers} onLayersChange={patchLayers} />
              </div>
              <div className="site-enclosure-explode">
                {sideReady ? <EnclosureExploded /> : <p className="site-note">Exploded axon…</p>}
              </div>
              {sideReady ? <EnclosureAnalysis /> : (
                <aside className="site-enclosure-analysis" aria-label="Enclosure analysis">
                  <p className="site-note">Analysis…</p>
                </aside>
              )}
            </div>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="site-view" data-panels="model" data-sheet={stage} data-pipeline-stage={stage} data-pipeline-status={stage === "slicing" ? model?.status : stage === "drawing" ? model?.status : pipeline?.rendering.status}>
      <aside className="site-panel site-panel-library" aria-label={stage}>
        <section className="site-block">
          <h2 className="site-subtitle">{stage === "slicing" ? "Slicing" : stage === "drawing" ? "Drawing" : "Rendering"}</h2>
          <LabContractPanel labId={stage} liveStatus={liveStatus} outputFulfilled={outputFulfilled} />
          {error ? <p className="site-note">{error}</p> : null}
        </section>
        <section className="site-block site-specs" aria-label="Live source">
          <h2 className="site-subtitle">Live source</h2>
          {stage === "slicing" ? (
            <>
              <Row label="Final Enclosed Model" value={model?.modelRevisionId ?? ""} />
              <Row label="Model geometry" value={model?.geometryRef ?? "null"} />
              <Row label="Model status" value={statusLabel(model?.status ?? "no-source")} />
              <Row label="Lineage rows" value={String(pipeline?.slicing.slices.length ?? 0)} />
            </>
          ) : null}
          {stage === "drawing" ? (
            <>
              <Row label="Final Enclosed Model" value={model?.modelRevisionId ?? ""} />
              <Row label="Site context" value={site?.path ?? ""} />
              <Row label="Site revision" value={site?.revision ?? ""} />
              <Row label="Evaluated slices" value={String(catalogue?.slices?.length ?? 0)} />
              <Row label="Drawing records" value={String(catalogue?.drawings?.length ?? 0)} />
              <Row label="Production" value={catalogue?.production === "blocked" ? "Blocked" : ""} />
            </>
          ) : null}
          {stage === "rendering" ? (
            <>
              <Row label="Final Enclosed Model" value={pipeline?.rendering.sourceFinalModelRevisionId ?? ""} />
              <Row label="Status" value={statusLabel(pipeline?.rendering.status ?? "no-source")} />
              <Row label="Site context" value={site?.path ?? ""} />
              <Row label="Site revision" value={site?.revision ?? ""} />
            </>
          ) : null}
        </section>
        {stage === "slicing" ? (
          <section className="site-block">
            <h2 className="site-subtitle">Slices</h2>
            {pipeline?.slicing.slices.length ? pipeline.slicing.slices.map((slice) => (
              <p key={slice.sliceId} className="site-note" data-slice-id={slice.sliceId} data-slice-status={slice.status}>
                {slice.sliceId} · {slice.name} · {slice.type} · {statusLabel(slice.status)} · lineage row, not a cut
              </p>
            )) : <p className="site-note">No lineage rows. Cut geometry is the evaluated-slice catalogue.</p>}
          </section>
        ) : null}
        {stage === "drawing" ? (
          <section className="site-block">
            <h2 className="site-subtitle">Evaluated slices</h2>
            {catalogue?.slices?.length ? catalogue.slices.map((slice) => (
              <p key={slice.sliceId} className="site-note" data-slice-id={slice.sliceId} data-slice-status={slice.status}>
                {slice.sliceId} · {slice.name} · {slice.type} · {statusLabel(slice.status)}
                {slice.view?.label ? ` · ${slice.view.label}` : ""}
                {slice.showContext ? "" : " · context hidden"}
              </p>
            )) : <p className="site-note">No evaluated slices are stored.</p>}
            <h2 className="site-subtitle">Drawing records</h2>
            {catalogue?.drawings?.length ? catalogue.drawings.map((drawing) => (
              <p key={drawing.drawingId} className="site-note" data-drawing-id={drawing.drawingId} data-drawing-revision={drawing.revision} data-source-slice={drawing.sourceSliceId} data-drawing-status={drawing.status}>
                {drawing.drawingId} r{drawing.revision} · slice {drawing.sourceSliceId} · {statusLabel(drawing.status)}
              </p>
            )) : <p className="site-note">A drawing record is written when a slice is opened. It cites the evaluated slice and does not store a second cut.</p>}
          </section>
        ) : null}
      </aside>
      <section className="site-stage" aria-label={stage}>
        <div className="site-frame">
          <header className="site-frame-bar">
            <div className="site-frame-name">
              <h2 className="site-subtitle">{stage === "slicing" ? "Slicing" : stage === "drawing" ? "Drawing" : "Rendering"}</h2>
              <p className="site-note">{children ? "Preview sample" : "Methodology not implemented. The contract above is the input and output authority."}</p>
            </div>
          </header>
          {children ? <div className="site-viewport">{children}</div> : null}
        </div>
      </section>
    </main>
  );
}
