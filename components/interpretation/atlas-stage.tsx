"use client";

import { useEffect, useRef, useState } from "react";
import { AtlasViewport, type AtlasSolid, type AtlasZone, type InheritedInput } from "@/components/interpretation/atlas-viewport";
import styles from "./atlas-stage.module.css";

/** Working chunk for the private staff lobby. All four diagrams share this group. */
const DIAGRAM_CLUSTERS = ["occ-z15--1", "occ-z15--1h", "occ-z15--3", "occ-z15--5"] as const;

const INPUTS: { id: InheritedInput; title: string }[] = [
  { id: "morphology", title: "Placed Morphology" },
  { id: "void", title: "Habitable Void" },
  { id: "zoning", title: "Program & Zoning" },
  { id: "enclosure", title: "Enclosure Reference" },
];

type AtlasPayload = {
  error?: string;
  zones?: AtlasZone[];
  openSkyZoneIds?: string[];
  occupancy?: AtlasSolid[];
};

function unpackMesh(value: string, bytes: 2 | 4 = 4) {
  const binary = atob(value);
  const raw = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) raw[index] = binary.charCodeAt(index);
  return bytes === 4 ? new Float32Array(raw.buffer) : new Uint32Array(raw.buffer);
}

function decodeReferenceBin(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const vertices = view.getUint32(0, true);
  const indexCount = view.getUint32(4, true);
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  positions.set(new Float32Array(buffer, 8, vertices * 3));
  indices.set(new Uint32Array(buffer, 8 + vertices * 12, indexCount));
  return { positions, indices };
}

export function AtlasStage() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<AtlasViewport | null>(null);
  const diagrams = useRef<Partial<Record<InheritedInput, HTMLCanvasElement | null>>>({});
  const [input, setInput] = useState<InheritedInput>("morphology");
  const inputRef = useRef(input);
  inputRef.current = input;
  const [solidsReady, setSolidsReady] = useState(false);
  const [voidReady, setVoidReady] = useState(false);
  const [shellReady, setShellReady] = useState(false);
  const [voidNote, setVoidNote] = useState("");
  const [shellNote, setShellNote] = useState("");

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const viewport = new AtlasViewport(canvas, (count, total) => {
      if (total === 0 || count >= total) setSolidsReady(true);
    });
    viewport.setDiagramGroup(DIAGRAM_CLUSTERS);
    viewRef.current = viewport;
    return () => {
      viewport.dispose();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const viewport = viewRef.current;
    if (!viewport) return;
    viewport.setInherited(input);
  }, [input]);

  useEffect(() => {
    let cancel = false;
    void fetch("/api/interpretation/atlas", { cache: "no-store" })
      .then((response) => response.json() as Promise<AtlasPayload>)
      .then((body) => {
        if (cancel || body.error) return;
        const viewport = viewRef.current;
        if (!viewport) return;
        viewport.setZones(body.zones ?? [], body.openSkyZoneIds ?? []);
        viewport.setOccupancy(body.occupancy ?? [], "original");
        viewport.setInherited(inputRef.current);
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    let cancel = false;
    void fetch("/api/interpretation/atlas?reference=void", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) {
          const body = await response.json().catch(() => ({})) as { error?: string };
          throw new Error(body.error || "The stored void is not attached.");
        }
        return response.arrayBuffer();
      })
      .then((buffer) => {
        if (cancel) return;
        const mesh = decodeReferenceBin(buffer);
        viewRef.current?.showVoid(mesh.positions, mesh.indices);
      })
      .catch((caught: unknown) => {
        if (!cancel) setVoidNote(caught instanceof Error ? caught.message : "The stored void is not attached.");
      })
      .finally(() => {
        if (!cancel) setVoidReady(true);
      });
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    let cancel = false;
    void fetch("/api/interpretation/atlas?reference=exterior", { cache: "no-store" })
      .then((response) => response.json() as Promise<{ positions?: string; indices?: string; error?: string }>)
      .then((body) => {
        if (cancel) return;
        if (!body.positions || !body.indices) {
          setShellNote(body.error || "The enclosure reference could not be read.");
          return;
        }
        viewRef.current?.showGhost(unpackMesh(body.positions) as Float32Array, unpackMesh(body.indices, 2) as Uint32Array);
      })
      .catch(() => {
        if (!cancel) setShellNote("The enclosure reference could not be read.");
      })
      .finally(() => {
        if (!cancel) setShellReady(true);
      });
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    if (!solidsReady || !voidReady || !shellReady) return;
    let frame = 0;
    let tries = 0;
    const paint = () => {
      tries += 1;
      const viewport = viewRef.current;
      const morphology = diagrams.current.morphology;
      const voidCanvas = diagrams.current.void;
      const zoning = diagrams.current.zoning;
      const enclosure = diagrams.current.enclosure;
      if (!viewport || !morphology || !voidCanvas || !zoning || !enclosure) return;
      const painted = viewport.renderInheritedPlans({ morphology, void: voidCanvas, zoning, enclosure });
      if (!painted && tries < 12) frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [shellReady, solidsReady, voidReady]);

  return (
    <div className={styles.host}>
      <div className={styles.frame}>
        <aside className={styles.panel}>
          <div className={styles.head}>
            <button type="button" className={styles.arrow} disabled aria-label="Previous stage">←</button>
            <p className={styles.stage}>
              <span className={styles.index}>01</span>
              Inherited Inputs
            </p>
            <button type="button" className={styles.arrow} disabled aria-label="Next stage">→</button>
          </div>
          <div className={styles.cards}>
            {INPUTS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={styles.card}
                data-on={input === item.id}
                aria-pressed={input === item.id}
                onClick={() => setInput(item.id)}
              >
                <span className={styles.title}>{item.title}</span>
                <span className={styles.diagram}>
                  <canvas ref={(node) => { diagrams.current[item.id] = node; }} />
                  {item.id === "void" && voidNote ? <span className={styles.note}>{voidNote}</span> : null}
                  {item.id === "enclosure" && shellNote ? <span className={styles.note}>{shellNote}</span> : null}
                </span>
              </button>
            ))}
          </div>
          <a className={styles.presentation} href="/lab/archived?sheet=interpretation&view=consolidation">Presentation</a>
        </aside>
        <div className={styles.view}>
          <canvas ref={canvasRef} />
        </div>
      </div>
    </div>
  );
}
