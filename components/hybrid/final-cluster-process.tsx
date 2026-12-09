"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Panel, PanelHeader } from "@/components/hud";
import type { IsoMesh } from "@/lib/scan/isomesh";
import type { ReadyModule } from "@/lib/skill4/adapt";
import { resolveAssemblyHybrid } from "@/lib/skill4/assembly-hybrid";
import { revealSmooth, validateMeshes } from "@/lib/skill4/assembly-validation";
import { generateCandidateField } from "@/lib/skill4/candidate-field";
import type { TileConnection } from "@/lib/skill4/connections";
import { filmWrapAssembly } from "@/lib/skill4/film-wrap";
import { FINAL_CLUSTER_PAIRS, type FinalClusterPairId } from "@/lib/skill4/final-cluster-pairs";
import {
  GENERATED_HYBRID_FIELD_SETTINGS,
  revealHybridField,
  type GeneratedHybridField,
} from "@/lib/skill4/generated-hybrid-field";
import { HYBRID_GENERATOR_SETTINGS } from "@/lib/skill4/hybrid-generator";
import { TYPOLOGY_COLOR } from "@/lib/skill4/module-mock";
import { envelopeWidth, resolveTileModule, type TileInstance } from "@/lib/skill4/tiles";
import { tileBasis } from "@/lib/skill4/tile-basis";
import { AggregationView } from "./aggregation-view";
import { HybridAssembly } from "./hybrid-assembly";
import { SITE_ARCHETYPES } from "@/lib/skill5/catalog";
import { useHybrid } from "./hybrid-state";
import { MockMatrix } from "./mock-matrix";
import { ProcessRow } from "./process-row";
import { SomCandidateFacts } from "./som-inspect";

const PRODUCTION = ["H08", "H13", "H18"] as const;

function FieldMenu<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const current = options.find((item) => item.value === value)?.label ?? String(value);
  return (
    <div className={`hybrid-generation-field${label === "Size" ? " hybrid-generation-size" : ""}`} ref={root}>
      <span>{label}</span>
      <button
        type="button"
        className="hybrid-generation-menu"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((shown) => !shown)}
      >
        {current}
      </button>
      {open ? (
        <ul className="hybrid-generation-options" role="listbox" aria-label={label}>
          {options.map((item) => (
            <li key={String(item.value)}>
              <button
                type="button"
                role="option"
                aria-selected={item.value === value}
                onClick={() => {
                  onChange(item.value);
                  setOpen(false);
                }}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type PackedMesh = { triangles: number; positions: string; normals: string; indices: string };

type PackedField = Omit<GeneratedHybridField, "candidates"> & {
  candidates: Array<Omit<GeneratedHybridField["candidates"][number], "geometry"> & { geometry: PackedMesh | null }>;
};

type ExperimentEdge = {
  id: string;
  tileAId: string;
  tileBId: string;
  faceA: TileConnection["faceA"];
  faceB: TileConnection["faceB"];
  separation: number | null;
  signature: string;
  selectedMockId: string | null;
  connectorSealed: boolean;
  triangles: number;
  validatedHybrid: PackedMesh | null;
  field: PackedField | null;
  parentSections: { a: { label: string }[]; b: { label: string }[] } | null;
};

type Experiment = {
  ok: boolean;
  seed: number;
  character: string;
  intent?: string;
  names: string[];
  structure: string;
  root?: { name: string; archetypeId: string; quarterTurn: number };
  tiles: TileInstance[];
  realized: { primary: string; secondary: string[] };
  edges: ExperimentEdge[];
  assembly: { adopted: boolean; triangles: number; film: PackedMesh | null };
  elapsedMs: number;
  reason?: string;
  catalogWritten?: boolean;
};

const PRESENTATION_GROW = { pairId: "lobby-gathering" as const, size: 3, attempt: 0 };
let presentationExperiment: Experiment | null = null;
let presentationJob: Promise<Experiment | null> | null = null;

/** Grow the chapter 06 simulation tree while the earlier chapters are playing. */
export function warmProcessExperiment() {
  if (presentationExperiment) return Promise.resolve(presentationExperiment);
  if (!presentationJob) {
    presentationJob = fetch("/api/skill4/process-experiment", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...PRESENTATION_GROW, connect: false }),
    })
      .then((response) => response.json() as Promise<Experiment>)
      .then((body) => {
        presentationExperiment = body;
        return body;
      })
      .catch(() => {
        presentationJob = null;
        return null;
      });
  }
  return presentationJob;
}

export function FinalClusterProcess({ revealBudgetMs = 30000 }: { revealBudgetMs?: number } = {}) {
  const { loaded, ensureArchetypes } = useHybrid();
  const [research, setResearch] = useState(false);
  const [pairId, setPairId] = useState<FinalClusterPairId>("workspace-workspace");
  const [size, setSize] = useState(4);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState("");
  const [experiment, setExperiment] = useState<Experiment | null>(null);
  const [edgeId, setEdgeId] = useState("");
  const [cellId, setCellId] = useState("");
  const [showFilm, setShowFilm] = useState(false);
  const [liveField, setLiveField] = useState<GeneratedHybridField | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  /** Sealed catalog meshes kept as IsoMesh so Aggregation never depends on pack/unpack for display. */
  const [edgeSeals, setEdgeSeals] = useState<Record<string, IsoMesh>>({});
  const fieldToken = useRef(0);
  const liveFieldRef = useRef<GeneratedHybridField | null>(null);
  liveFieldRef.current = liveField;
  const pair = FINAL_CLUSTER_PAIRS.find((item) => item.id === pairId) ?? FINAL_CLUSTER_PAIRS[0];

  useEffect(() => {
    ensureArchetypes(SITE_ARCHETYPES.map((item) => item.archetypeId));
  }, [ensureArchetypes]);

  useEffect(() => {
    if (!experiment?.tiles) return;
    ensureArchetypes(experiment.tiles.map((tile) => tile.archetypeId));
  }, [ensureArchetypes, experiment]);

  useEffect(() => {
    fieldToken.current += 1;
    setLiveField(null);
    setPreviewId(null);
  }, [edgeId]);

  const edge = experiment?.edges?.find((item) => item.id === edgeId) ?? experiment?.edges?.[0] ?? null;
  const inspectedId = cellId || edge?.selectedMockId || "";

  const applyExperiment = (body: Experiment) => {
    setExperiment(body);
    setEdgeId(body.edges?.[0]?.id ?? "");
    setCellId(body.edges?.[0]?.selectedMockId ?? "");
  };

  const run = () => {
    fieldToken.current += 1;
    setLiveField(null);
    setPreviewId(null);
    setShowFilm(false);
    const prepared = pairId === PRESENTATION_GROW.pairId && size === PRESENTATION_GROW.size && attempt === PRESENTATION_GROW.attempt;
    if (prepared && presentationExperiment) {
      applyExperiment(presentationExperiment);
      setBusy("");
      return;
    }
    setBusy("Growing the tree");
    const request = prepared
      ? warmProcessExperiment()
      : fetch("/api/skill4/process-experiment", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pairId, size, attempt, connect: false }),
    }).then((response) => response.json() as Promise<Experiment>);
    void request
      .then((body) => {
        if (body) applyExperiment(body);
      })
      .catch(() => setExperiment(null))
      .finally(() => setBusy(""));
  };

  const runLiveField = () => {
    if (!experiment?.ok || !edge) return;
    const tileA = experiment.tiles.find((tile) => tile.instanceId === edge.tileAId);
    const tileB = experiment.tiles.find((tile) => tile.instanceId === edge.tileBId);
    if (!tileA || !tileB) {
      setBusy("The connection tiles are missing.");
      return;
    }
    const moduleA = resolveTileModule(tileA.archetypeId, loaded);
    const moduleB = resolveTileModule(tileB.archetypeId, loaded);
    if (moduleA.status !== "ready" || moduleB.status !== "ready") {
      setBusy("Geometry is unavailable for this connection.");
      return;
    }
    const inputs = generateCandidateField({
      signature: edge.signature,
      faceA: edge.faceA,
      faceB: edge.faceB,
      moduleA,
      moduleB,
    });
    if (!inputs.ok) {
      setBusy(inputs.reason);
      return;
    }
    const token = fieldToken.current + 1;
    fieldToken.current = token;
    const edgeSnap = {
      id: edge.id,
      tileAId: edge.tileAId,
      tileBId: edge.tileBId,
      faceA: edge.faceA,
      faceB: edge.faceB,
      signature: edge.signature,
      separation: edge.separation,
    };
    const tilesSnap = experiment.tiles;
    setLiveField({
      version: GENERATED_HYBRID_FIELD_SETTINGS.version,
      status: "partial",
      connectionSignature: edgeSnap.signature,
      candidates: [],
      readyCount: 0,
      blockedCount: 0,
      emptyCount: 0,
      invalidCount: 0,
    });
    setPreviewId(null);
    setCellId("");
    setBusy("Generating H01 · 0/25");
    // Clear any prior seal so Aggregation follows the live field, as HybridAssembly does.
    setEdgeSeals((current) => {
      if (!(edgeSnap.id in current)) return current;
      const next = { ...current };
      delete next[edgeSnap.id];
      return next;
    });
    setExperiment((body) => {
      if (!body) return body;
      return {
        ...body,
        edges: body.edges.map((item) => (
          item.id !== edgeSnap.id ? item : {
            ...item,
            field: null,
            selectedMockId: null,
            connectorSealed: false,
            triangles: 0,
            validatedHybrid: null,
          }
        )),
      };
    });
    let latestField: GeneratedHybridField | null = null;
    void revealHybridField({
      moduleA: moduleA as ReadyModule,
      moduleB: moduleB as ReadyModule,
      faceA: edgeSnap.faceA,
      faceB: edgeSnap.faceB,
      candidateField: inputs.field,
      settings: HYBRID_GENERATOR_SETTINGS,
    }, async (field) => {
      if (fieldToken.current !== token) return;
      latestField = field;
      setLiveField(field);
      const last = field.candidates[field.candidates.length - 1];
      if (last) {
        // Aggregation seats this id live — same progressive reveal as the archived research canvas.
        setCellId(last.candidateId);
        setPreviewId(last.candidateId);
        setBusy(`Generating ${last.candidateId} · ${field.candidates.length}/25`);
      }
    }, () => fieldToken.current !== token, undefined, "H13", revealBudgetMs).then(() => {
      if (fieldToken.current !== token) return;
      const current = latestField ?? liveFieldRef.current;
      if (!current || current.candidates.length < 1) {
        setBusy("");
        return;
      }
      const preferred = pickProductionConnector(current, edgeSnap.separation ?? 29);
      const catalogMesh = sealCatalogHybrid(edgeSnap, preferred, current, tilesSnap, loaded);
      setCellId(preferred);
      setPreviewId(null);
      if (catalogMesh) {
        setEdgeSeals((seals) => ({ ...seals, [edgeSnap.id]: catalogMesh }));
      }
      setExperiment((body) => {
        if (!body) return body;
        return {
          ...body,
          edges: body.edges.map((item) => (
            item.id !== edgeSnap.id ? item : {
              ...item,
              field: packLiveField(current),
              selectedMockId: preferred,
              connectorSealed: Boolean(catalogMesh && catalogMesh.triangles > 0),
              triangles: catalogMesh?.triangles ?? 0,
              validatedHybrid: packMeshClient(catalogMesh),
            }
          )),
        };
      });
      setBusy("");
    });
  };

  const focusTiles = useMemo(() => {
    const tiles = experiment?.tiles ?? [];
    if (!edge) return tiles;
    const pair = tiles.filter((tile) => tile.instanceId === edge.tileAId || tile.instanceId === edge.tileBId);
    return pair.length >= 2 ? pair : tiles;
  }, [edge, experiment]);

  const span = useMemo(() => {
    const width = envelopeWidth();
    if (focusTiles.length === 0) return width;
    const xs = focusTiles.map((tile) => tile.transform.x);
    const ys = focusTiles.map((tile) => tile.transform.y);
    const zs = focusTiles.map((tile) => tile.transform.z);
    const extent = Math.max(
      Math.max(...xs) - Math.min(...xs),
      Math.max(...ys) - Math.min(...ys),
      Math.max(...zs) - Math.min(...zs),
      width,
    );
    return extent + width;
  }, [focusTiles]);

  const film = experiment?.assembly?.adopted ? unpackMesh(experiment.assembly.film) : null;
  const instances = useMemo(() => {
    if (!experiment?.tiles) return [];
    if (showFilm && film) {
      return [{
        id: "assembly-film",
        mesh: film,
        translate: { x: 0, y: 0, z: 0 },
        selected: false,
        plain: true,
        color: [0.78, 0.8, 0.82] as [number, number, number],
      }];
    }
    const publishing = Boolean(busy.startsWith("Generating H") || busy.includes("/25"));
    // Aggregation frames the active edge pair so the live / sealed hybrid reads at full size.
    const parents = focusTiles.flatMap((tile) => {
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
    const connectors = (experiment.edges ?? []).flatMap((item) => {
      const active = item.id === edge?.id;
      const selected = active
        ? (inspectedId || item.selectedMockId || "")
        : (item.selectedMockId || "");
      if (!selected) return [];
      // Catalog seal wins when this is the production pick — same mesh the catalog stores.
      // Draw with palette (cyan/orange), never plain white — white made the seal invisible.
      const catalogMesh = !publishing
        && item.connectorSealed
        && item.selectedMockId === selected
        ? (edgeSeals[item.id] ?? unpackMesh(item.validatedHybrid))
        : null;
      if (catalogMesh) {
        return [{
          id: item.id,
          mesh: catalogMesh,
          translate: { x: 0, y: 0, z: 0 },
          selected: active,
          kind: 1 as const,
          palette: true,
        }];
      }
      // Live / inspect: seat the chosen SOM candidate into the assembly faces.
      const edgeField = active && liveField && liveField.connectionSignature === item.signature
        ? liveField
        : unpackField(item);
      const seated = edgeField.candidates.length > 0
        ? seatEdgeHybrid(item, selected, edgeField, experiment.tiles, loaded)
        : null;
      if (!seated) return [];
      return [{
        id: item.id,
        mesh: seated,
        translate: { x: 0, y: 0, z: 0 },
        selected: active,
        kind: 1 as const,
        palette: true,
      }];
    });
    return [...parents, ...connectors];
  }, [busy, edge?.id, edgeSeals, experiment, film, focusTiles, inspectedId, liveField, loaded, showFilm]);

  const anchorIds = useMemo(
    () => (showFilm ? undefined : focusTiles.map((tile) => tile.instanceId)),
    [focusTiles, showFilm],
  );

  const field = useMemo(() => {
    if (liveField && edge && liveField.connectionSignature === edge.signature) return liveField;
    return unpackField(edge);
  }, [edge, liveField]);
  const connection = useMemo(() => (
    edge && experiment
      ? toConnection(
        edge,
        field,
        inspectedId,
        Boolean(busy.startsWith("Generating H") || busy.includes("/25")),
        seatEdgeHybrid(edge, inspectedId || edge.selectedMockId || "H13", field, experiment.tiles, loaded),
      )
      : null
  ), [busy, edge, experiment, field, inspectedId, loaded]);
  const nameOf = (id: string) => {
    const index = experiment?.tiles.findIndex((tile) => tile.instanceId === id) ?? -1;
    return index >= 0 ? experiment?.names[index] ?? id : id;
  };
  const tileA = experiment?.tiles.find((tile) => tile.instanceId === edge?.tileAId);
  const tileB = experiment?.tiles.find((tile) => tile.instanceId === edge?.tileBId);
  const colorA = TYPOLOGY_COLOR[resolveTileModule(tileA?.archetypeId ?? "", loaded).identity?.typologyId ?? "lobby"];
  const colorB = TYPOLOGY_COLOR[resolveTileModule(tileB?.archetypeId ?? "", loaded).identity?.typologyId ?? "lobby"];

  if (research) {
    return (
      <div className="hybrid-process-research">
        <button type="button" className="hybrid-generate" onClick={() => setResearch(false)}>Back to production process</button>
        <HybridAssembly view="process" />
      </div>
    );
  }

  return (
    <main className="hybrid-view hybrid-assembly">
      <Panel className="hybrid-canvas major-section-frame hybrid-canvas-with-generation">
        <PanelHeader mark="02" title="Aggregation Canvas" />
        <div className="hybrid-stage">
          <aside
            className="hybrid-generation hybrid-generation-float"
            aria-label="Generation"
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
          >
            <PanelHeader mark="01" title="Generation" />
            <div className="hybrid-generation-row">
              <FieldMenu
                label="Category"
                value={pairId}
                options={FINAL_CLUSTER_PAIRS.map((item) => ({ value: item.id, label: item.label }))}
                onChange={setPairId}
              />
              <FieldMenu
                label="Size"
                value={size}
                options={(pair.id === "mixed" ? [3, 4, 5, 6, 7, 8] : [2, 3, 4, 5, 6, 7, 8]).map((value) => ({ value, label: String(value) }))}
                onChange={setSize}
              />
            </div>
            <div className="hybrid-generation-actions">
              <button
                type="button"
                className="hybrid-generate"
                disabled={Boolean(busy)}
                onClick={() => run()}
              >
                {busy && !busy.startsWith("Generating") ? busy : "Grow tree"}
              </button>
              <button type="button" className="hybrid-generation-next" onClick={() => setAttempt((value) => value + 1)}>Next</button>
            </div>
            <p className="hybrid-generation-status">
              Seed {experiment?.seed ?? "pending"} · Attempt {attempt}
            </p>
            <div className="hybrid-generation-facts">
              <div className="hybrid-generation-fact"><b>Root</b><span>{experiment?.root ? `${experiment.root.name} · ${experiment.root.quarterTurn * 90}°` : "—"}</span></div>
              <div className="hybrid-generation-fact"><b>Bias</b><span>{experiment?.ok ? experiment.character : "—"}</span></div>
              <div className="hybrid-generation-fact"><b>Cluster</b><span>{experiment?.ok ? experiment.names.join(" · ") : (experiment?.reason || "Grow to seat morphologies")}</span></div>
              <div className="hybrid-generation-fact">
                <b>Reading</b>
                <span>
                  {experiment?.ok
                    ? `${experiment.realized.primary}${experiment.realized.secondary.length ? ` · ${experiment.realized.secondary.join(" · ")}` : ""}`
                    : "—"}
                </span>
              </div>
              <div className="hybrid-generation-fact">
                <b>Connectors</b>
                <span data-sealed={experiment?.ok && experiment.edges.some((item) => item.connectorSealed) ? "" : undefined}>
                  {experiment?.ok
                    ? `${experiment.edges.filter((item) => item.connectorSealed).length} / ${experiment.edges.length} sealed`
                    : "—"}
                </span>
              </div>
            </div>
            <button type="button" className="hybrid-generation-research" onClick={() => setResearch(true)}>Research</button>
          </aside>
          <AggregationView
            instances={instances}
            selectedId={edge?.id ?? ""}
            onSelect={() => undefined}
            links={[]}
            onSelectConnection={() => undefined}
            span={span}
            tone="hybrid"
            initialPitch={-1.15}
            anchorIds={anchorIds}
          />
          {film ? (
            <div className="hybrid-layout-controls hybrid-stage-save">
              <button type="button" data-active={showFilm || undefined} onClick={() => setShowFilm((value) => !value)}>{showFilm ? "Seated assembly" : "Assembly film"}</button>
              <p className="hybrid-validate-badge" data-state="clear">FILM ADOPTED</p>
            </div>
          ) : null}
          <div className="hybrid-stage-keys">
            {(experiment?.edges ?? []).map((item, index) => (
              <button key={item.id} type="button" data-active={item.id === edge?.id || undefined} onClick={() => { setEdgeId(item.id); setCellId(item.selectedMockId ?? ""); }}>
                <span>Edge {index + 1}</span>
                <span>{item.faceA}–{item.faceB}</span>
                <span>{item.connectorSealed ? item.selectedMockId : "open"}</span>
              </button>
            ))}
          </div>
        </div>
      </Panel>
      <Panel className="hybrid-som major-section-frame hybrid-production-field">
        <PanelHeader mark="03" title="SOM-inspired parametric connector field" />
        <p className="hybrid-units hybrid-production-field-lead">5 × 5 live field · H01–H25 · not a trained map</p>
        <div className="hybrid-som-board">
          <article className="hybrid-som-mini">
            <div className="hybrid-layout-controls">
              <button
                type="button"
                className="hybrid-generate"
                disabled={Boolean(busy) || !experiment?.ok || !edge}
                onClick={() => runLiveField()}
              >
                {busy.startsWith("Generating H") || busy.includes("/25") ? busy : "Generate H08 · H13 · H18"}
              </button>
            </div>
            {edge && (liveField || edge.field || field.candidates.length > 0 || busy.includes("/25")) ? (
              <MockMatrix
                signature={field.connectionSignature || edge.signature}
                selectedId={inspectedId || "H13"}
                generatedField={field}
                onSelect={(id) => setCellId(id)}
                colorA={colorA}
                colorB={colorB}
                previewId={previewId}
              />
            ) : <p className="hybrid-missing">Grow a tree, then generate H08 · H13 · H18.</p>}
            {edge ? (
              <p className="hybrid-units">
                {field.candidates.length > 0 ? `${field.readyCount}/25 ready` : "No field yet"}
                {edge.connectorSealed ? ` · ${edge.selectedMockId} sealed · ${edge.triangles} tri` : ""}
                {edge.parentSections ? ` · sections ${edge.parentSections.a.length}/${edge.parentSections.b.length}` : ""}
              </p>
            ) : null}
            {edge && field.candidates.length > 0 ? (
              <SomCandidateFacts
                compact
                connection={{
                  id: edge.id,
                  signature: field.connectionSignature,
                  faceA: edge.faceA,
                  faceB: edge.faceB,
                  tileAId: edge.tileAId,
                  tileBId: edge.tileBId,
                  parentAName: nameOf(edge.tileAId),
                  parentBName: nameOf(edge.tileBId),
                  selectedId: inspectedId,
                  generatedField: field,
                }}
              />
            ) : null}
          </article>
        </div>
      </Panel>
      <ProcessRow
        key={edge?.id ?? "none"}
        connection={connection}
        tiles={experiment?.tiles ?? []}
        loaded={loaded}
        syntheticMode={false}
        growth={null}
      />
    </main>
  );
}

/** Live Aggregation seat — same resolveAssemblyHybrid path as HybridAssembly research. */
function seatEdgeHybrid(
  edge: Pick<ExperimentEdge, "id" | "tileAId" | "tileBId" | "faceA" | "faceB" | "signature">,
  selectedMockId: string,
  field: GeneratedHybridField,
  tiles: readonly TileInstance[],
  loaded: Parameters<typeof resolveAssemblyHybrid>[2],
): IsoMesh | null {
  if (!selectedMockId || field.candidates.length === 0) return null;
  const placed = resolveAssemblyHybrid({
    id: edge.id,
    tileAId: edge.tileAId,
    tileBId: edge.tileBId,
    faceA: edge.faceA,
    faceB: edge.faceB,
    signature: field.connectionSignature || edge.signature,
    selectedMockId,
    generatedHybridField: field,
  }, tiles, loaded);
  if (placed.source !== "real" || !placed.geometry || placed.geometry.triangles < 4) return null;
  return placed.geometry;
}

/** Catalog production pick among H08 / H13 / H18 — mirrors connector-select scoring. */
function pickProductionConnector(field: GeneratedHybridField, separation: number) {
  let best = "";
  let score = 0;
  for (const id of PRODUCTION) {
    const candidate = field.candidates.find((item) => item.candidateId === id);
    if (!candidate || candidate.status !== "ready" || !candidate.geometry || candidate.geometry.triangles < 8) continue;
    const index = Math.max(0, Number(id.replace(/\D/g, "")) - 1);
    const row = Math.floor(index / 5);
    const column = index % 5;
    const wantedRow = separation > 34 ? 3 : separation > 28 ? 2 : separation > 22 ? 1 : 0;
    const rowFit = 1 - Math.min(1, Math.abs(row - wantedRow) / 4);
    const balance = 1 - Math.min(1, Math.abs(column - 2) / 2);
    const correspondence = candidate.sectionReport?.correspondence === "YES" ? 0.35 : 0;
    const next = candidate.geometry.triangles / 20000 + rowFit * 0.55 + balance * 0.35 + correspondence;
    if (next > score) {
      score = next;
      best = id;
    }
  }
  return best
    || PRODUCTION.find((id) => field.candidates.some((candidate) => candidate.candidateId === id && candidate.status === "ready" && candidate.geometry))
    || field.candidates.find((candidate) => candidate.status === "ready" && candidate.geometry)?.candidateId
    || "H13";
}

/** Same seal the catalog stores: place → validate → smooth → film wrap. */
function sealCatalogHybrid(
  edge: Pick<ExperimentEdge, "id" | "tileAId" | "tileBId" | "faceA" | "faceB" | "signature">,
  selectedMockId: string,
  field: GeneratedHybridField,
  tiles: readonly TileInstance[],
  loaded: Parameters<typeof resolveAssemblyHybrid>[2],
): IsoMesh | null {
  const raw = seatEdgeHybrid(edge, selectedMockId, field, tiles, loaded);
  if (!raw) return null;
  const validation = validateMeshes([raw]);
  const smoothed = validation ? revealSmooth(validation.meshes[0], 1) : raw;
  try {
    const film = filmWrapAssembly([{ positions: smoothed.positions, indices: smoothed.indices }]);
    if (film?.mesh && film.mesh.triangles > 4) return film.mesh;
  } catch {
    return smoothed;
  }
  return smoothed;
}

function toConnection(
  edge: ExperimentEdge,
  field: GeneratedHybridField,
  inspectedId: string,
  publishing: boolean,
  seated: IsoMesh | null = null,
): TileConnection {
  const chosen = field.candidates.find((candidate) => candidate.candidateId === inspectedId);
  const hasMesh = Boolean(chosen?.geometry && chosen.geometry.triangles > 0);
  return {
    id: edge.id,
    tileAId: edge.tileAId,
    tileBId: edge.tileBId,
    faceA: edge.faceA,
    faceB: edge.faceB,
    origin: "explicit",
    generationStatus: publishing ? "generating" : field.candidates.length >= 25 || edge.field ? "ready" : hasMesh ? "partial" : "not-generated",
    faceSelection: "user",
    inputsChanged: false,
    signature: field.connectionSignature || edge.signature,
    candidateField: null,
    generatedHybridField: field.candidates.length > 0 ? field : null,
    selectedMockId: inspectedId,
    connectionKind: "hybrid",
    separation: edge.separation ?? undefined,
    validatedHybrid: seated ?? unpackMesh(edge.validatedHybrid) ?? null,
  };
}

function packLiveField(field: GeneratedHybridField): PackedField {
  return {
    version: field.version,
    status: field.status,
    connectionSignature: field.connectionSignature,
    readyCount: field.readyCount,
    blockedCount: field.blockedCount,
    emptyCount: field.emptyCount,
    invalidCount: field.invalidCount,
    candidates: field.candidates.map((candidate) => {
      const { growth: _growth, geometry, ...rest } = candidate;
      return { ...rest, geometry: packMeshClient(geometry) };
    }),
  };
}

function packMeshClient(mesh: IsoMesh | null | undefined): PackedMesh | null {
  if (!mesh || mesh.triangles < 1 || !mesh.positions || !mesh.normals || !mesh.indices) return null;
  const bytes = (view: ArrayBufferView) => {
    const slice = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    let binary = "";
    const chunk = 0x2000;
    for (let index = 0; index < slice.length; index += chunk) {
      const part = slice.subarray(index, index + chunk);
      binary += String.fromCharCode.apply(null, Array.from(part));
    }
    return btoa(binary);
  };
  return {
    triangles: mesh.triangles,
    positions: bytes(mesh.positions),
    normals: bytes(mesh.normals),
    indices: bytes(mesh.indices),
  };
}

function unpackField(edge: ExperimentEdge | null): GeneratedHybridField {
  const signature = edge?.field?.connectionSignature || edge?.signature || `pending:${edge?.id ?? "edge"}`;
  if (!edge?.field) {
    return {
      version: GENERATED_HYBRID_FIELD_SETTINGS.version,
      status: "empty",
      connectionSignature: signature,
      candidates: [],
      readyCount: 0,
      blockedCount: 0,
      emptyCount: 25,
      invalidCount: 0,
    };
  }
  return {
    ...edge.field,
    connectionSignature: signature,
    candidates: edge.field.candidates.map((candidate) => ({
      ...candidate,
      geometry: unpackMesh(candidate.geometry),
    })),
  };
}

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
