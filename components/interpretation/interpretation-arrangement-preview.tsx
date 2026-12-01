"use client";

import { useEffect, useMemo, useState } from "react";
import { InterpretationView, type Orbit, type ViewPart } from "@/components/interpretation/interpretation-view";
import styles from "./interpretation-workspace-preview.module.css";

type ArrangementId = "compact" | "spatial" | "terraced";

type Pose = { x: number; y: number; z: number; rotationY: number };

type Pair = {
  roles: [string, string];
  gapFeet: number;
  groundDeltaFeet: number;
  separatedOn: string[];
};

type Arrangement = {
  id: ArrangementId;
  label: string;
  intent: string;
  poses: Record<string, Pose>;
  pairs: Pair[];
};

type Cluster = {
  role: string;
  clusterId: string;
  span: [number, number, number];
  indices: string;
  positions: Record<ArrangementId, string>;
};

type Payload = {
  production: "no-source" | "selected";
  assemblyId?: string;
  clusters: Cluster[];
  arrangements: Arrangement[];
};

function decode(value: string, Type: Float32ArrayConstructor): Float32Array;
function decode(value: string, Type: Uint32ArrayConstructor): Uint32Array;
function decode(value: string, Type: Float32ArrayConstructor | Uint32ArrayConstructor) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Type(bytes.buffer);
}

export function ArrangementPreview({ onRestore, onCrown }: { onRestore: () => void; onCrown: () => void }) {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [arrangementId, setArrangementId] = useState<ArrangementId>("compact");
  const [open, setOpen] = useState(true);
  const [orbit, setOrbit] = useState<Orbit | null>(null);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("arrangement");
    if (requested === "compact" || requested === "spatial" || requested === "terraced") setArrangementId(requested);
    let live = true;
    void fetch("/api/interpretation/study-arrangements")
      .then(async (response) => {
        const body = await response.json() as Payload & { error?: string };
        if (!response.ok) throw new Error(body.error ?? "The arrangements did not load.");
        if (live) setPayload(body);
      })
      .catch((reason: unknown) => {
        if (live) setError(reason instanceof Error ? reason.message : "The arrangements did not load.");
      });
    return () => { live = false; };
  }, []);

  const arrangement = payload?.arrangements.find((item) => item.id === arrangementId) ?? payload?.arrangements[0];
  const parts = useMemo<ViewPart[]>(() => {
    if (!payload || payload.production !== "no-source" || !arrangement) return [];
    return payload.clusters.map((cluster) => ({
      id: cluster.role,
      positions: decode(cluster.positions[arrangement.id], Float32Array),
      indices: decode(cluster.indices, Uint32Array),
      color: "#d5d5d2",
      opacity: 1,
      selectable: true,
    }));
  }, [arrangement, payload]);

  if (payload?.production === "selected") {
    return (
      <div className={styles.root}>
        <p className={styles.wait}>Selected Assembly {payload.assemblyId} is the production source. This study is not shown.</p>
      </div>
    );
  }

  return (
    <div className={styles.root} data-workspace-preview="arrangements" data-arrangement={arrangementId}>
      <div className={styles.toolbar}>
        <button type="button" data-on={open} onClick={() => setOpen((value) => !value)}>Clusters</button>
        <div className={styles.modes}>
          {(["compact", "spatial", "terraced"] as const).map((id) => (
            <button key={id} type="button" data-on={arrangementId === id} onClick={() => { setArrangementId(id); setOrbit(null); }}>
              {id}
            </button>
          ))}
        </div>
        <span className={styles.study}>Temporary study · production no-source</span>
        <button type="button" onClick={onCrown}>Crown study</button>
        <button type="button" onClick={onRestore}>Current reading</button>
      </div>
      <div className={styles.work}>
        <aside className={styles.sidebar} data-open={open}>
          <h2><i>01</i>Meshes</h2>
          {payload?.clusters.map((cluster) => (
            <p className={styles.note} key={cluster.clusterId}>
              {cluster.role} · {cluster.span.map((value) => value.toFixed(1)).join(" × ")} ft
            </p>
          ))}
          <h2><i>02</i>{arrangement?.label ?? "Arrangement"}</h2>
          <p className={styles.note}>{arrangement?.intent}</p>
          {arrangement?.pairs.map((item) => (
            <p className={styles.measure} key={item.roles.join()}>
              {item.roles.join(" – ")} · {item.gapFeet.toFixed(1)} ft · ground Δ {item.groundDeltaFeet.toFixed(0)}
            </p>
          ))}
          <p className={styles.note}>Original meshes. Bounds are apart. No connection is generated.</p>
        </aside>
        <div className={styles.viewport}>
          {error ? <p className={styles.wait}>{error}</p> : null}
          {!error && !payload ? <p className={styles.wait}>Loading the three clusters</p> : null}
          {parts.length > 0 ? (
            <InterpretationView
              key={arrangementId}
              parts={parts}
              selectedId={null}
              tool="orbit"
              orbit={orbit}
              interactive
              floorPlane={0}
              revision={0}
              initialPitch={0.28}
              pitchMin={-0.45}
              pitchMax={1.2}
              onOrbit={setOrbit}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
