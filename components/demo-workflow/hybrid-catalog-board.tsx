"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { HybridState, useHybrid } from "@/components/hybrid/hybrid-state";
import selection from "@/data/skill5/cluster-print-selection.json";
import { drawPlacedMeshes, type PlacedMesh } from "@/lib/skill4/draw-placed";
import {
  FINAL_CLUSTER_PAIRS,
  type FinalClusterPairId,
  type FinalClusterSummary,
  type FinalClusterTilePose,
  type FinalClustersCatalogDocument,
} from "@/lib/skill4/final-cluster-pairs";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { tileBasis } from "@/lib/skill4/tile-basis";
import { resolveTileModule, tileStep, type TileInstance } from "@/lib/skill4/tiles";
import styles from "@/components/demo-workflow/hybrid-catalog-board.module.css";

const CATALOG_HREF = "/api/skill4/final-clusters";
const ORBIT_YAW = 0.85;
const ORBIT_PITCH = -0.95;

const PRINT_IDS = selection.categories as Record<string, readonly string[]>;

type PackedMesh = { triangles: number; positions: string; normals: string; indices: string };

function unpackMesh(packed: PackedMesh | null | undefined): IsoMesh | null {
  if (!packed || packed.triangles < 1) return null;
  const view = (value: string) => {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes.buffer;
  };
  return {
    triangles: packed.triangles,
    positions: new Float32Array(view(packed.positions)),
    normals: new Float32Array(view(packed.normals)),
    indices: new Uint32Array(view(packed.indices)),
  };
}

function asTileInstances(tiles: readonly FinalClusterTilePose[]): TileInstance[] {
  return tiles.map((tile) => ({
    instanceId: tile.instanceId,
    archetypeId: tile.archetypeId,
    moduleId: "",
    transform: { ...tile.transform },
    rotationQuarter: tile.rotationQuarter as TileInstance["rotationQuarter"],
    mirror: tile.mirror,
    rotation: tile.rotation ? (tile.rotation as TileInstance["rotation"]) : undefined,
  }));
}

/** Same orbit as the catalog detail. Drag turns it. The wheel zooms. */
function ClusterOrbit({ instances, meshKey }: { instances: readonly PlacedMesh[]; meshKey: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number; button: number; shift: boolean } | null>(null);
  const fitCache = useRef<{ width: number; height: number; signature: string; fit: number; center: { x: number; y: number; z: number } } | null>(null);
  const [turn, setTurn] = useState({ yaw: ORBIT_YAW, pitch: ORBIT_PITCH, zoom: 1, panX: 0, panY: 0, panZ: 0 });
  const turnRef = useRef(turn);
  turnRef.current = turn;
  const reach = instances.reduce(
    (max, item) => Math.max(max, Math.abs(item.translate.x), Math.abs(item.translate.y), Math.abs(item.translate.z)),
    0,
  );
  const span = Math.max(reach * 2.4, tileStep() * 1.8, 8);
  const paint = useMemo(() => {
    return () => {
      const canvas = canvasRef.current;
      const parent = canvas?.parentElement;
      if (!canvas || !parent || instances.length === 0) return;
      const { yaw, pitch, zoom, panX, panY, panZ } = turnRef.current;
      const width = parent.clientWidth;
      const height = parent.clientHeight;
      if (width < 8 || height < 8) return;
      const signature = `${span}:${meshKey}`;
      const cached = fitCache.current;
      if (cached && cached.width === width && cached.height === height && cached.signature === signature) {
        const look = { x: cached.center.x + panX, y: cached.center.y + panY, z: cached.center.z + panZ };
        drawPlacedMeshes(canvas, instances, yaw, pitch, span, false, 4.2, false, 0.82, look, false, false, cached.fit * zoom, 1, 1600, [0, 0, 0, 1], "hybrid");
        return;
      }
      const frame = drawPlacedMeshes(canvas, instances, yaw, pitch, span, false, 4.2, false, 0.82, undefined, true, true, undefined, 1, 1600, [0, 0, 0, 1], "hybrid");
      if (frame) fitCache.current = { width, height, signature, fit: frame.fit, center: frame.center };
    };
  }, [instances, meshKey, span]);

  useEffect(() => {
    paint();
    const parent = canvasRef.current?.parentElement;
    if (!parent) return;
    let frameId = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(paint);
    });
    observer.observe(parent);
    return () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
    };
  }, [paint]);

  useEffect(() => {
    paint();
  }, [paint, turn]);

  return (
    <div
      className={styles.orbit}
      onWheel={(event) => {
        event.preventDefault();
        const next = Math.min(2.4, Math.max(0.45, turn.zoom * Math.exp(-event.deltaY * 0.0011)));
        setTurn({ ...turn, zoom: next });
      }}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        dragRef.current = { x: event.clientX, y: event.clientY, yaw: turn.yaw, pitch: turn.pitch, button: event.button, shift: event.shiftKey };
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Drag still receives move events without capture.
        }
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        const pan = drag.shift || drag.button === 1 || drag.button === 2;
        if (pan) {
          const scale = span * 0.0022 / turn.zoom;
          setTurn({
            ...turn,
            panX: turn.panX - dx * scale,
            panY: turn.panY + dy * scale * 0.35,
            panZ: turn.panZ - dy * scale,
          });
          dragRef.current = { ...drag, x: event.clientX, y: event.clientY };
          return;
        }
        setTurn({
          ...turn,
          yaw: drag.yaw - dx * 0.008,
          pitch: Math.min(1.2, Math.max(-1.2, drag.pitch - dy * 0.008)),
        });
      }}
      onPointerUp={() => {
        dragRef.current = null;
      }}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
    >
      <canvas ref={canvasRef} aria-label="Cluster" />
    </div>
  );
}

function ClusterStage({
  cluster,
  missingId,
  shrinkWrap,
}: {
  cluster: FinalClusterSummary | null;
  missingId?: string;
  shrinkWrap: boolean;
}) {
  const { loaded, ensureArchetypes } = useHybrid();
  const [film, setFilm] = useState<IsoMesh | null>(null);
  const [hybrids, setHybrids] = useState<PlacedMesh[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "missing">("loading");

  useEffect(() => {
    if (!cluster) return;
    ensureArchetypes(cluster.tiles.map((tile) => tile.archetypeId));
  }, [cluster, ensureArchetypes]);

  useEffect(() => {
    if (!cluster) return;
    let alive = true;
    setFilm(null);
    setHybrids([]);
    setStatus("loading");
    void fetch(`${CATALOG_HREF}?pair=${encodeURIComponent(cluster.pairId)}&id=${encodeURIComponent(cluster.id)}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("missing");
        return response.json() as Promise<{ mesh?: PackedMesh | null; connections?: { id: string; validatedHybrid: PackedMesh | null }[] }>;
      })
      .then((body) => {
        if (!alive) return;
        setFilm(unpackMesh(body.mesh));
        setHybrids((body.connections ?? []).flatMap((connection) => {
          const mesh = unpackMesh(connection.validatedHybrid);
          if (!mesh || mesh.triangles < 1) return [];
          return [{
            id: connection.id,
            mesh,
            translate: { x: 0, y: 0, z: 0 },
            selected: false,
            color: [0.78, 0.49, 0.37] as [number, number, number],
            volume: true,
            opacity: 0.78,
          }];
        }));
        setStatus("ready");
      })
      .catch(() => {
        if (!alive) return;
        setFilm(null);
        setHybrids([]);
        setStatus("missing");
      });
    return () => {
      alive = false;
    };
  }, [cluster]);

  const tiles = useMemo(() => {
    if (!cluster) return [];
    return asTileInstances(cluster.tiles).flatMap((tile) => {
      const handoff = resolveTileModule(tile.archetypeId, loaded);
      if (handoff.status !== "ready" || !handoff.geometry) return [];
      return [{
        id: tile.instanceId,
        mesh: handoff.geometry,
        translate: tile.transform,
        selected: false,
        basis: tileBasis(tile),
        kind: 0 as const,
        plain: true,
        color: [1, 1, 1] as [number, number, number],
      }];
    });
  }, [cluster, loaded]);

  const shown = shrinkWrap
    ? (film
      ? [{
        id: "film-wrap",
        mesh: film,
        translate: { x: 0, y: 0, z: 0 },
        selected: false,
        plain: true,
        color: [0.78, 0.8, 0.82] as [number, number, number],
      }]
      : [])
    : [...tiles, ...hybrids];

  const note = !cluster
    ? "Not in the catalog"
    : shrinkWrap && !film
      ? (status === "missing" ? "Shrink wrap is not stored" : "Reading the shrink wrap")
      : shown.length === 0
        ? (status === "missing" ? "Mesh unavailable" : "Reading the catalog")
        : "";

  return (
    <article className={styles.card}>
      <div className={styles.view}>
        {shown.length > 0 ? (
          <ClusterOrbit instances={shown} meshKey={`${cluster?.id ?? missingId}:${shrinkWrap ? "wrap" : "open"}`} />
        ) : (
          <p className={styles.waiting}>{note}</p>
        )}
      </div>
      <p className={styles.caption}>
        <span>{cluster?.label ?? missingId}</span>
        {cluster ? <span>{cluster.tileCount} tiles</span> : null}
      </p>
    </article>
  );
}

function HybridCatalogStage() {
  const [catalog, setCatalog] = useState<FinalClustersCatalogDocument | null>(null);
  const [failed, setFailed] = useState(false);
  const [pairId, setPairId] = useState<FinalClusterPairId>(FINAL_CLUSTER_PAIRS[0].id);
  const [shrinkWrap, setShrinkWrap] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetch(CATALOG_HREF, { cache: "no-store" })
      .then((response) => response.json() as Promise<FinalClustersCatalogDocument>)
      .then((body) => {
        if (!alive) return;
        setCatalog(body);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const pair = FINAL_CLUSTER_PAIRS.find((item) => item.id === pairId) ?? FINAL_CLUSTER_PAIRS[0];
  const ids = PRINT_IDS[pair.id] ?? [];
  const byId = useMemo(() => {
    const map = new Map<string, FinalClusterSummary>();
    for (const cluster of catalog?.clusters ?? []) {
      if (cluster.pairId === pair.id) map.set(cluster.id, cluster);
    }
    return map;
  }, [catalog, pair.id]);

  return (
    <div className={styles.board}>
      <nav className={styles.rail} aria-label="Pair families">
        <p className={styles.kicker}>Family</p>
        <div className={styles.families}>
          {FINAL_CLUSTER_PAIRS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.id === pair.id}
              onClick={() => setPairId(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </nav>
      <section className={styles.main} aria-label={pair.label}>
        <header className={styles.bar}>
          <h2>{pair.label}</h2>
          <button type="button" className={styles.wrap} aria-pressed={shrinkWrap} onClick={() => setShrinkWrap((value) => !value)}>
            Shrink wrap {shrinkWrap ? "On" : "Off"}
          </button>
        </header>
        {failed ? (
          <p className={styles.waiting}>The catalog could not be read.</p>
        ) : !catalog ? (
          <p className={styles.waiting}>Reading the catalog</p>
        ) : (
          <div className={styles.row}>
            {ids.map((id) => (
              <ClusterStage key={id} cluster={byId.get(id) ?? null} missingId={id} shrinkWrap={shrinkWrap} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** Chapter 06 catalog. The seven catalog families, each with its three print clusters. */
export function HybridCatalogBoard() {
  return (
    <HybridState>
      <HybridCatalogStage />
    </HybridState>
  );
}
