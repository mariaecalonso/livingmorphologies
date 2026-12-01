"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrangementPreview } from "@/components/interpretation/interpretation-arrangement-preview";
import { InterpretationReading } from "@/components/interpretation/interpretation-reading";
import { InterpretationView, type Orbit, type ViewPart } from "@/components/interpretation/interpretation-view";
import styles from "./interpretation-workspace-preview.module.css";

type Mode = "explore" | "refine" | "evaluate";

type Study = {
  clusterId: string;
  regionId: string;
  area: number;
  slopeDeg: number;
  z: number;
  chordFeet: number;
  depthFeet: number;
  radiusFeet: number;
  outsideFeet: number;
  sourceVolume: number;
  derivedVolume: number;
  removed: number;
  genus: number;
  components: number;
  limitations: string[];
  sourcePositions: string;
  sourceIndices: string;
  markIndices: string;
  derivedPositions: string;
  derivedIndices: string;
};

function decode(value: string, Type: Float32ArrayConstructor): Float32Array;
function decode(value: string, Type: Uint32ArrayConstructor): Uint32Array;
function decode(value: string, Type: Float32ArrayConstructor | Uint32ArrayConstructor) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Type(bytes.buffer);
}

export function InterpretationTab() {
  const [view, setView] = useState<"arrangements" | "crown" | "reading">("arrangements");
  if (view === "reading") {
    return (
      <div className={styles.readingWrap}>
        <InterpretationReading />
        <button className={styles.restore} type="button" onClick={() => setView("arrangements")}>Workspace preview</button>
      </div>
    );
  }
  if (view === "crown") return <WorkspacePreview onRestore={() => setView("reading")} onArrangements={() => setView("arrangements")} />;
  return <ArrangementPreview onRestore={() => setView("reading")} onCrown={() => setView("crown")} />;
}

function WorkspacePreview({ onRestore, onArrangements }: { onRestore: () => void; onArrangements: () => void }) {
  const [study, setStudy] = useState<Study | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("explore");
  const [open, setOpen] = useState(true);
  const [selected, setSelected] = useState(false);
  const [orbit, setOrbit] = useState<Orbit | null>(null);
  const [depth, setDepth] = useState("1.00");
  const [radius, setRadius] = useState("2.10");
  const [outside, setOutside] = useState("0.15");
  const [decision, setDecision] = useState<"approved" | "rejected" | null>(null);

  useEffect(() => {
    let live = true;
    void fetch("/api/interpretation/workspace-preview")
      .then(async (response) => {
        const body = await response.json() as Study & { error?: string };
        if (!response.ok) throw new Error(body.error ?? "The study did not load.");
        if (live) {
          setStudy(body);
          setDepth(body.depthFeet.toFixed(2));
          setRadius(body.radiusFeet.toFixed(2));
          setOutside(body.outsideFeet.toFixed(2));
        }
      })
      .catch((reason: unknown) => {
        if (live) setError(reason instanceof Error ? reason.message : "The study did not load.");
      });
    return () => { live = false; };
  }, []);

  const parts = useMemo<ViewPart[]>(() => {
    if (!study) return [];
    const sourcePositions = decode(study.sourcePositions, Float32Array);
    const sourceIndices = decode(study.sourceIndices, Uint32Array);
    const markIndices = decode(study.markIndices, Uint32Array);
    const mark: ViewPart = {
      id: "crown",
      positions: sourcePositions,
      indices: markIndices,
      color: "#49d7de",
      opacity: mode === "evaluate" ? 0.4 : 0.92,
      selectable: true,
      mark: true,
    };
    if (mode === "evaluate") {
      return [
        { id: "original", positions: sourcePositions, indices: sourceIndices, color: "#d5d5d2", opacity: 0.22, selectable: false },
        { id: "derived", positions: decode(study.derivedPositions, Float32Array), indices: decode(study.derivedIndices, Uint32Array), color: "#d8d8d8", opacity: 1, selectable: false },
        mark,
      ];
    }
    return [
      { id: "received", positions: sourcePositions, indices: sourceIndices, color: "#d5d5d2", opacity: 1, selectable: true },
      mark,
    ];
  }, [mode, study]);

  const changed = study != null && (
    depth !== study.depthFeet.toFixed(2) || radius !== study.radiusFeet.toFixed(2) || outside !== study.outsideFeet.toFixed(2)
  );

  return (
    <div className={styles.root} data-workspace-preview="interpretation">
      <div className={styles.toolbar}>
        <button type="button" data-on={open} onClick={() => setOpen((value) => !value)}>Regions</button>
        <div className={styles.modes}>
          {(["explore", "refine", "evaluate"] as const).map((item) => (
            <button key={item} type="button" data-on={mode === item} onClick={() => setMode(item)}>{item}</button>
          ))}
        </div>
        <span className={styles.study}>{study ? `${study.clusterId} · production no-source` : "Study"}</span>
        <button type="button" onClick={onArrangements}>Arrangements</button>
        <button type="button" onClick={onRestore}>Current reading</button>
      </div>
      <div className={styles.work}>
        <aside className={styles.sidebar} data-open={open}>
          <h2><i>01</i>Source</h2>
          <p className={styles.note}>No Selected Assembly for Development. The solid is the in-memory gathering study.</p>
          <h2><i>02</i>Region</h2>
          {study ? (
            <button className={styles.region} type="button" data-on={selected} onClick={() => { setSelected(true); if (mode === "explore") setMode("refine"); }}>
              Crown {study.regionId.split(":").at(-1)} · {study.area.toFixed(1)} sq ft
            </button>
          ) : <p className={styles.note}>Waiting for the mesh.</p>}
        </aside>
        <div className={styles.viewport}>
          {error ? <p className={styles.wait}>{error}</p> : null}
          {!error && !study ? <p className={styles.wait}>Loading the gathering study</p> : null}
          {study ? (
            <InterpretationView
              parts={parts}
              selectedId={selected ? "crown" : null}
              tool="orbit"
              orbit={orbit}
              interactive
              floorPlane={0}
              revision={mode === "evaluate" ? 1 : 0}
              onSelect={() => { setSelected(true); if (mode === "explore") setMode("refine"); }}
              onOrbit={setOrbit}
            />
          ) : null}
          {study && mode === "explore" ? (
            <div className={styles.context}>
              <h2>{selected ? "Measured geometry" : "Received building"}</h2>
              <p>{selected ? `Crown region ${study.regionId.split(":").at(-1)} · ${study.area.toFixed(1)} sq ft · slope ${study.slopeDeg.toFixed(1)}° · chord ${study.chordFeet.toFixed(2)} ft · z ${study.z.toFixed(2)}` : "Orbit the received mesh. Select the crown to refine it."}</p>
            </div>
          ) : null}
          {study && mode === "refine" ? (
            <div className={styles.context}>
              <h2>Proposed transformation</h2>
              <label className={styles.field}><span>Depth</span><input value={depth} onChange={(event) => setDepth(event.target.value)} /></label>
              <label className={styles.field}><span>Radius</span><input value={radius} onChange={(event) => setRadius(event.target.value)} /></label>
              <label className={styles.field}><span>Outside</span><input value={outside} onChange={(event) => setOutside(event.target.value)} /></label>
              <div className={styles.tools}>
                <div className={styles.on}>Crown recess</div>
                <div>Surface adaptation</div>
                <div>Carving</div>
                <div className={styles.held}>Connection · held</div>
              </div>
              {changed ? <p>The solid in Evaluate remains the prepared study at {study.depthFeet.toFixed(2)} / {study.radiusFeet.toFixed(2)} / {study.outsideFeet.toFixed(2)} ft.</p> : null}
            </div>
          ) : null}
          {study && mode === "evaluate" ? (
            <div className={styles.verdict}>
              <p>{study.sourceVolume.toLocaleString()} → {study.derivedVolume.toLocaleString()} ft³<br />Genus {study.genus} → {study.genus} · {study.components} component · {study.removed.toFixed(1)} ft³ removed</p>
              <p className={styles.dim}>{study.limitations.join(" ")} Not the integrated model.{decision === "approved" ? " Approved in this preview. The checkpoint is unchanged." : ""}{decision === "rejected" ? " Rejected in this preview. The checkpoint is unchanged." : ""}</p>
              <div className={styles.decision}>
                <button className={styles.approve} type="button" onClick={() => setDecision("approved")}>Approve</button>
                <button type="button" onClick={() => setMode("refine")}>Adjust</button>
                <button className={styles.reject} type="button" onClick={() => { setDecision("rejected"); setMode("explore"); setSelected(false); }}>Reject</button>
              </div>
            </div>
          ) : null}
          {study && mode !== "evaluate" ? (
            <div className={styles.chips}>
              <span className={`${styles.chip} ${styles.intent}`}>Inherited · candidate cap</span>
              <span className={styles.chip}>Measured</span>
              {mode !== "explore" ? <span className={`${styles.chip} ${styles.proposed}`}>{mode === "evaluate" ? "Derived" : "Proposed"}</span> : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
