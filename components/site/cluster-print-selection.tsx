"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { MeshPreview } from "@/components/hybrid/mesh-preview";
import type { IsoMesh } from "@/lib/scan/isomesh";

type Mix = { workspace: number; lobby: number; gathering: number };

type RankedCluster = {
  id: string;
  tileCount: number;
  intent: string;
  names: string[];
  mix: Mix;
  count: number;
  source: "a07" | "catalogue";
};

type Category = {
  id: string;
  mark: string;
  ranked: RankedCluster[];
  recommended: string[];
};

type CatalogResponse = {
  assemblyId: string | null;
  categories: Category[];
  saved: { categories: Record<string, string[]>; updatedAt: string } | null;
  error?: string;
};

const meshCache = new Map<string, IsoMesh>();

function unpack(value: string, width: number) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return width === 4 ? new Float32Array(bytes.buffer) : new Uint32Array(bytes.buffer);
}

function spanOf(mesh: IsoMesh) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const positions = mesh.positions;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  return [maxX - minX, maxY - minY, maxZ - minZ];
}

function mixLabel(mix: Mix) {
  return `W${mix.workspace} L${mix.lobby} G${mix.gathering}`;
}

async function loadFilm(programId: string, clusterId: string) {
  const key = `${programId}:${clusterId}`;
  const cached = meshCache.get(key);
  if (cached) return cached;
  const response = await fetch(`/api/skill4/finished-mesh?program=${encodeURIComponent(programId)}&id=${encodeURIComponent(clusterId)}&view=film`);
  if (!response.ok) throw new Error("unread");
  const body = await response.json() as { mesh?: { triangles: number; positions: string; normals: string; indices: string } };
  if (!body.mesh?.positions || !body.mesh.indices) throw new Error("empty");
  const mesh: IsoMesh = {
    triangles: body.mesh.triangles,
    positions: unpack(body.mesh.positions, 4) as Float32Array,
    normals: unpack(body.mesh.normals, 4) as Float32Array,
    indices: unpack(body.mesh.indices, 2) as Uint32Array,
  };
  meshCache.set(key, mesh);
  return mesh;
}

function FilmOrbit({ programId, clusterId }: { programId: string; clusterId: string }) {
  const [mesh, setMesh] = useState<IsoMesh | null>(() => meshCache.get(`${programId}:${clusterId}`) ?? null);
  const [failed, setFailed] = useState(false);
  const [yaw, setYaw] = useState(0.75);
  const [pitch, setPitch] = useState(0.42);
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);

  useEffect(() => {
    const cached = meshCache.get(`${programId}:${clusterId}`);
    if (cached) {
      setMesh(cached);
      setFailed(false);
      return;
    }
    let cancel = false;
    setMesh(null);
    setFailed(false);
    void loadFilm(programId, clusterId).then((next) => {
      if (!cancel) setMesh(next);
    }).catch(() => {
      if (!cancel) setFailed(true);
    });
    return () => { cancel = true; };
  }, [clusterId, programId]);

  const span = mesh ? spanOf(mesh) : null;

  return (
    <div
      className="print-orbit"
      onPointerDown={(event) => {
        event.stopPropagation();
        drag.current = { x: event.clientX, y: event.clientY, yaw, pitch };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const origin = drag.current;
        if (!origin) return;
        setYaw(origin.yaw + (event.clientX - origin.x) * 0.008);
        setPitch(Math.max(-1.2, Math.min(1.2, origin.pitch + (event.clientY - origin.y) * 0.006)));
      }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
    >
      {mesh ? <MeshPreview mesh={mesh} yaw={yaw} pitch={pitch} canvasZoom steer /> : null}
      <p className="print-orbit-note">{failed ? "Mesh unavailable" : mesh ? "Drag to orbit · scroll to zoom" : "Reading saved mesh"}</p>
      {span ? <p className="print-orbit-span">{span.map((value) => value.toFixed(1)).join(" × ")} units</p> : null}
    </div>
  );
}

export function ClusterPrintSelection() {
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [categoryId, setCategoryId] = useState("workspace-workspace");
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [notice, setNotice] = useState("Reading the saved print shortlist.");

  useEffect(() => {
    let cancel = false;
    void fetch("/api/site/cluster-print-selection", { cache: "no-store" })
      .then(async (response) => response.json() as Promise<CatalogResponse>)
      .then((body) => {
        if (cancel) return;
        if (body.error || !body.categories) {
          setNotice(body.error ?? "The catalogue could not be read.");
          return;
        }
        const initial: Record<string, string[]> = {};
        for (const category of body.categories) {
          initial[category.id] = body.saved?.categories?.[category.id] ?? category.recommended;
        }
        setCatalog(body);
        setChosen(initial);
        setNotice(body.saved
          ? `Informational shortlist, saved ${new Date(body.saved.updatedAt).toLocaleString()}. It is not a lab stage.`
          : "No saved shortlist.");
      })
      .catch(() => { if (!cancel) setNotice("The catalogue could not be read."); });
    return () => { cancel = true; };
  }, []);

  const category = catalog?.categories.find((item) => item.id === categoryId) ?? null;
  const selectedIds = chosen[categoryId] ?? [];
  const byId = useMemo(() => new Map(category?.ranked.map((record) => [record.id, record]) ?? []), [category]);

  const summary = useMemo(() => {
    if (!catalog) return [];
    return catalog.categories.flatMap((item) => (chosen[item.id] ?? []).map((id) => {
      const record = item.ranked.find((entry) => entry.id === id);
      return { mark: item.mark, id, count: record?.count ?? 0, source: record?.source ?? "catalogue" };
    }));
  }, [catalog, chosen]);

  return (
    <section className="print-experiment">
      <header className="print-title">
        <h1>Cluster Print Selection</h1>
        <p className="print-note">{notice}</p>
      </header>
      <nav className="print-categories" aria-label="Cluster categories">
        {(catalog?.categories ?? []).map((item) => (
          <button key={item.id} type="button" className={item.id === categoryId ? "is-on" : ""} onClick={() => setCategoryId(item.id)}>
            {item.mark}
          </button>
        ))}
      </nav>
      <div className="print-stage">
        <div className="print-cards">
          {selectedIds.map((id, index) => {
            const record = byId.get(id);
            const recommended = category?.recommended.includes(id) ?? false;
            return (
              <article key={`${categoryId}-${index}`}>
                <header>
                  <span data-source={record?.source ?? "catalogue"}>{record?.source === "a07" ? "Used in A07" : "Catalogue Alternative"}</span>
                </header>
                {category ? <FilmOrbit programId={category.id} clusterId={id} /> : null}
                <footer className="print-facts">
                  <strong>{id}</strong>
                  <span>{record ? `${record.count}× in A07` : "—"} · {record?.tileCount ?? "—"} modules · {record?.intent || "—"} · {record ? mixLabel(record.mix) : "—"}</span>
                  <span>{record?.names.join(" · ") || "—"}</span>
                  <span>{recommended ? "Frequency recommendation" : "Manual choice"}</span>
                </footer>
              </article>
            );
          })}
        </div>
      </div>
      <aside className="print-rail">
        <div className="print-rank">
          <header>
            <strong>{category?.mark} catalogue</strong>
          </header>
          <ol>
            {(category?.ranked ?? []).map((record) => {
              const active = selectedIds.includes(record.id);
              return (
                <li key={record.id}>
                  <button type="button" disabled data-selected={active ? "true" : "false"}>
                    <b>{record.id}</b>
                    <span>{record.count > 0 ? `${record.count} in A07` : "Not in A07"}</span>
                    <span>{record.tileCount} modules · {record.intent}</span>
                    <em data-source={record.source}>{record.source === "a07" ? "Used in A07" : "Catalogue Alternative"}</em>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
        <div className="print-summary">
          <strong>Selection {summary.length}/21</strong>
          <ul>
            {summary.map((item) => (
              <li key={item.id} data-source={item.source}>{item.mark} · {item.id} · {item.count > 0 ? `${item.count}×` : "catalogue"}</li>
            ))}
          </ul>
        </div>
      </aside>
    </section>
  );
}
