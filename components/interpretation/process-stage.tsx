"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AtlasViewport, classifyMorphologyRoles, type AtlasSolid, type AtlasZone, type InheritedInput } from "@/components/interpretation/atlas-viewport";
import { ProcessLive, ProcessStill } from "@/components/interpretation/process-canvas";
import { unpackMesh, type DrawLine, type DrawPart, type MeshData } from "@/components/interpretation/process-draw";
import { poseFinishedMesh } from "@/lib/skill5/placed-cluster";
import { fetchOccupancyMesh } from "@/components/site/occupancy-solids";
import { bindPresentationInterval } from "@/components/demo-workflow/explain-clock";
import styles from "./process-stage.module.css";

const CHUNK = ["occ-z15--1", "occ-z15--1h", "occ-z15--3", "occ-z15--5"] as const;

const INPUTS: { id: InheritedInput; title: string }[] = [
  { id: "morphology", title: "Placed Morphology" },
  { id: "void", title: "Habitable Void" },
  { id: "zoning", title: "Program & Zoning" },
  { id: "enclosure", title: "Enclosure Reference" },
];

const LEGEND = [
  { label: "Walls", color: "#f3f0e8" },
  { label: "Supports", color: "#49d7de" },
  { label: "Overheads", color: "#7eb8c4" },
  { label: "Openings", color: "#c77e5f" },
  { label: "Pockets", color: "transparent" },
  { label: "Boundaries", color: "#f4f1ea" },
] as const;

const OPERATIONS = [
  {
    id: "reform",
    code: "4.1",
    title: "Morphological Reformation",
    copy: "The inherited solids become a more continuous body and meet the ground.",
    cue: "DEVELOP · refined copies",
  },
  {
    id: "envelope",
    code: "4.2",
    title: "Envelope Attachment",
    copy: "Selected surfaces reach toward the inherited enclosure.",
    cue: "EXTEND · shoulder shell",
  },
  {
    id: "interior",
    code: "4.3",
    title: "Interior Development",
    copy: "Interior surfaces are refined so rooms read as rooms.",
    cue: "DEVELOP · base and overhead",
  },
  {
    id: "connect",
    code: "4.4",
    title: "Connections & Flares",
    copy: "Neighboring parts join through organic connections.",
    cue: "CONNECT + EXTEND · connection draft",
  },
  {
    id: "circulate",
    code: "4.5",
    title: "Circulation Carving",
    copy: "Circulation is cut from the mass as openings and passages.",
    cue: "CARVE · circulation and entrance",
  },
  {
    id: "bounds",
    code: "4.6",
    title: "Spatial Boundaries",
    copy: "Transparent boundaries remain an intention. Glazing is not completed.",
    cue: "GLAZE · shell and zoning rings",
  },
] as const;

const CLAY = "#e7e2d8";
const TEAL = "#7eb8c4";
const COPPER = "#c77e5f";

type AtlasPayload = {
  error?: string;
  zones?: AtlasZone[];
  openSkyZoneIds?: string[];
  occupancy?: AtlasSolid[];
  rooms?: { roomId?: string; name?: string; access?: string; potential?: string }[];
};

type PartFile = { id?: string; positions?: string; indices?: string };

function decodeReference(buffer: ArrayBuffer): MeshData {
  const view = new DataView(buffer);
  const vertices = view.getUint32(0, true);
  const indexCount = view.getUint32(4, true);
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  positions.set(new Float32Array(buffer, 8, vertices * 3));
  indices.set(new Uint32Array(buffer, 8 + vertices * 12, indexCount));
  return { positions, indices };
}

function partOf(body: PartFile | null | undefined): MeshData | null {
  if (!body?.positions || !body.indices) return null;
  return unpackMesh(body.positions, body.indices);
}

function clay(id: string, mesh: MeshData, slot?: DrawPart["slot"], opacity = 1, color = CLAY): DrawPart {
  return { id, positions: mesh.positions, indices: mesh.indices, color, opacity, slot };
}

function roleParts(id: string, mesh: MeshData): DrawPart[] {
  const roles = classifyMorphologyRoles(mesh.positions, mesh.indices);
  const buckets = new Map<number, number[]>();
  for (let face = 0; face < roles.length; face += 1) {
    const list = buckets.get(roles[face]) ?? [];
    list.push(mesh.indices[face * 3], mesh.indices[face * 3 + 1], mesh.indices[face * 3 + 2]);
    buckets.set(roles[face], list);
  }
  const color: Record<number, string> = {
    0: "#cfcabe",
    1: "#49d7de",
    2: "#49d7de",
    3: "#f3f0e8",
    4: "#7eb8c4",
    5: "#f4f1ea",
    6: "#7eb8c4",
  };
  return [...buckets.entries()].map(([role, indices]) => ({
    id: `${id}:role:${role}`,
    positions: mesh.positions,
    indices: Uint32Array.from(indices),
    color: color[role] ?? CLAY,
    opacity: role === 0 ? 0.55 : 1,
  }));
}

export function ProcessStage() {
  const engineRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<AtlasViewport | null>(null);
  const diagrams = useRef<Partial<Record<InheritedInput, HTMLCanvasElement | null>>>({});
  const [operation, setOperation] = useState(0);
  const [held, setHeld] = useState(false);
  const [voidNote, setVoidNote] = useState("");
  const [shellNote, setShellNote] = useState("");
  const [ready, setReady] = useState({ solids: false, void: false, shell: false });
  const [zones, setZones] = useState<AtlasZone[]>([]);
  const [roomName, setRoomName] = useState("");
  const [access, setAccess] = useState("");
  const [placed, setPlaced] = useState<MeshData[]>([]);
  const [refined, setRefined] = useState<MeshData[]>([]);
  const [shoulder, setShoulder] = useState<MeshData | null>(null);
  const [connection, setConnection] = useState<MeshData | null>(null);
  const [preview, setPreview] = useState<Record<string, MeshData>>({});
  const [shell, setShell] = useState<MeshData | null>(null);
  const [missing, setMissing] = useState<string[]>([]);

  useEffect(() => {
    const root = document.querySelector("[data-demo-root]");
    if (!root) return;
    const sync = () => setHeld(root.hasAttribute("data-held"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-held"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = engineRef.current;
    if (!canvas) return;
    const viewport = new AtlasViewport(canvas, (count, total) => {
      if (total === 0 || count >= total) setReady((state) => ({ ...state, solids: true }));
    });
    viewport.setDiagramGroup(CHUNK);
    viewRef.current = viewport;
    return () => {
      viewport.dispose();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    let cancel = false;
    void fetch("/api/interpretation/atlas", { cache: "no-store" })
      .then((response) => response.json() as Promise<AtlasPayload>)
      .then(async (body) => {
        if (cancel || body.error) return;
        const records = (body.occupancy ?? []).filter((item) => CHUNK.includes(item.occupancyId as (typeof CHUNK)[number]));
        setZones((body.zones ?? []).filter((zone) => zone.id === "z15" || zone.id === "z13"));
        const room = body.rooms?.find((item) => item.roomId === "private-staff-lobby");
        setRoomName(room?.name || "Private Staff Lobby");
        setAccess(room?.access || "");
        viewRef.current?.setZones(body.zones ?? [], body.openSkyZoneIds ?? []);
        viewRef.current?.setOccupancy(records, "original");
        const meshes = (await Promise.all(records.map(async (record) => {
          const fetched = await fetchOccupancyMesh(record.programId, record.finishedClusterId);
          if (!fetched) return null;
          return { positions: poseFinishedMesh(fetched.positions, record.transform), indices: fetched.indices };
        }))).filter((mesh): mesh is MeshData => mesh !== null);
        if (!cancel) setPlaced(meshes);
      })
      .catch(() => {
        if (!cancel) setMissing((items) => [...items, "Placed morphology"]);
      });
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
        const mesh = decodeReference(buffer);
        viewRef.current?.showVoid(mesh.positions, mesh.indices);
      })
      .catch((caught: unknown) => {
        if (!cancel) setVoidNote(caught instanceof Error ? caught.message : "The stored void is not attached.");
      })
      .finally(() => {
        if (!cancel) setReady((state) => ({ ...state, void: true }));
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
        const mesh = unpackMesh(body.positions, body.indices);
        viewRef.current?.showGhost(mesh.positions, mesh.indices);
      })
      .catch(() => {
        if (!cancel) setShellNote("The enclosure reference could not be read.");
      })
      .finally(() => {
        if (!cancel) setReady((state) => ({ ...state, shell: true }));
      });
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    if (!ready.solids || !ready.void || !ready.shell) return;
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
      if (!painted && tries < 16) frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [ready]);

  useEffect(() => {
    let cancel = false;
    const note = (label: string) => {
      if (!cancel) setMissing((items) => items.includes(label) ? items : [...items, label]);
    };
    void Promise.all(CHUNK.map((id) => fetch(`/api/interpretation/smoothed-morphology?part=${encodeURIComponent(id)}`, { cache: "no-store" })
      .then((response) => response.json() as Promise<PartFile>)
      .then((body) => partOf(body))
      .catch(() => null)))
      .then((meshes) => {
        if (cancel) return;
        const kept = meshes.filter((mesh): mesh is MeshData => mesh !== null);
        setRefined(kept);
        if (kept.length === 0) note("Refined copies");
      });
    void fetch("/api/interpretation/shoulder", { cache: "no-store" })
      .then((response) => response.json() as Promise<PartFile & { error?: string }>)
      .then((body) => {
        if (cancel) return;
        const mesh = partOf(body);
        setShoulder(mesh);
        if (!mesh) note("Shoulder shell");
      })
      .catch(() => note("Shoulder shell"));
    void fetch("/api/interpretation/connection", { cache: "no-store" })
      .then((response) => response.json() as Promise<PartFile>)
      .then((body) => {
        if (!cancel) setConnection(partOf(body));
      })
      .catch(() => note("Connection draft"));
    void fetch("/api/interpretation/chunk", { cache: "no-store" })
      .then((response) => response.json() as Promise<{ parts?: PartFile[] }>)
      .then((body) => {
        if (cancel) return;
        const next: Record<string, MeshData> = {};
        for (const part of body.parts ?? []) {
          if (!part.id) continue;
          const mesh = partOf(part);
          if (mesh) next[part.id] = mesh;
        }
        setPreview(next);
        if (!next.base && !next.overhead) note("Chunk preview");
      })
      .catch(() => note("Chunk preview"));
    void fetch("/api/interpretation/sdf-shell", { cache: "no-store" })
      .then((response) => response.json() as Promise<{ parts?: PartFile[] }>)
      .then((body) => {
        if (cancel) return;
        const part = body.parts?.[0];
        setShell(part ? partOf(part) : null);
      })
      .catch(() => note("SDF shell"));
    return () => {
      cancel = true;
    };
  }, []);

  const rings = useMemo<DrawLine[]>(() => zones.map((zone) => ({
    id: zone.id,
    points: zone.ring,
    y: zone.baseFt ?? 0.2,
    color: "#f4f1ea",
  })), [zones]);

  const refinedParts = useMemo(() => refined.map((mesh, index) => clay(`refined-${index}`, mesh)), [refined]);
  const placedParts = useMemo(() => placed.map((mesh, index) => clay(`placed-${index}`, mesh)), [placed]);

  const reading = useMemo(() => refined.flatMap((mesh, index) => roleParts(`read-${index}`, mesh)), [refined]);
  const opening = preview.entrance ? [clay("opening", preview.entrance, undefined, 1, COPPER)] : [];

  const cumulative = useMemo<DrawPart[]>(() => {
    const parts = [...refinedParts];
    if (connection) parts.push(clay("connection", connection, undefined, 1, COPPER));
    if (shoulder) parts.push(clay("shoulder", shoulder, undefined, 0.42, TEAL));
    if (preview.base) parts.push(clay("base", preview.base, undefined, 1, "#d5d0c6"));
    if (preview.overhead) parts.push(clay("overhead", preview.overhead, undefined, 0.9, TEAL));
    if (preview.circulation) parts.push(clay("circulation", preview.circulation, undefined, 1, COPPER));
    if (preview.entrance) parts.push(clay("entrance", preview.entrance, undefined, 1, COPPER));
    return parts;
  }, [connection, preview, refinedParts, shoulder]);

  const sequence = useMemo(() => {
    const input = (source: DrawPart[]) => source.map((part) => ({ ...part, id: `in-${part.id}`, slot: "input" as const, opacity: 0.9 }));
    const result = (source: DrawPart[]) => source.map((part) => ({ ...part, id: `out-${part.id}`, slot: "result" as const, opacity: 1, color: CLAY }));
    const op = (id: string, mesh: MeshData | null, color: string) => (
      mesh ? [clay(id, mesh, "operation", 0.95, color)] : []
    );
    const current = OPERATIONS[operation].id;
    if (current === "reform") {
      return [...input(placedParts), ...result(refinedParts)];
    }
    if (current === "envelope") {
      return [...input(refinedParts), ...op("shoulder", shoulder, COPPER), ...result(refinedParts), ...op("shoulder-out", shoulder, TEAL).map((part) => ({ ...part, slot: "result" as const }))];
    }
    if (current === "interior") {
      const plates = [preview.base, preview.overhead].filter((mesh): mesh is MeshData => Boolean(mesh));
      return [
        ...input(refinedParts),
        ...plates.map((mesh, index) => clay(`plate-${index}`, mesh, "operation", 1, index === 0 ? "#d5d0c6" : TEAL)),
        ...result(refinedParts),
        ...plates.map((mesh, index) => clay(`plate-out-${index}`, mesh, "result", 1, index === 0 ? "#d5d0c6" : TEAL)),
      ];
    }
    if (current === "connect") {
      return [...input(refinedParts), ...op("joint", connection, COPPER), ...result(refinedParts), ...(connection ? [clay("joint-out", connection, "result", 1, COPPER)] : [])];
    }
    if (current === "circulate") {
      const paths = [preview.circulation, preview.entrance].filter((mesh): mesh is MeshData => Boolean(mesh));
      return [
        ...input(refinedParts),
        ...paths.map((mesh, index) => clay(`path-${index}`, mesh, "operation", 1, COPPER)),
        ...result(refinedParts),
        ...paths.map((mesh, index) => clay(`path-out-${index}`, mesh, "result", 1, COPPER)),
      ];
    }
    return [
      ...input(refinedParts),
      ...op("shell", shell, TEAL),
      ...result(refinedParts),
      ...(shell ? [clay("shell-out", shell, "result", 0.55, TEAL)] : []),
    ];
  }, [connection, operation, placedParts, preview, refinedParts, shell, shoulder]);

  const frameParts = refinedParts.length > 0 ? refinedParts : placedParts;
  const active = OPERATIONS[operation];
  const operationMissing = sequence.every((part) => part.slot !== "operation");

  useEffect(() => bindPresentationInterval(4200, () => {
    setOperation((index) => (index + 1) % OPERATIONS.length);
  }), []);

  const step = (delta: number) => setOperation((index) => (index + delta + OPERATIONS.length) % OPERATIONS.length);

  return (
    <div className={styles.host}>
      <canvas ref={engineRef} aria-hidden="true" style={{ position: "absolute", width: 8, height: 8, opacity: 0, pointerEvents: "none" }} />
      <div className={styles.board}>
        <div className={styles.setup}>
          <section className={styles.step} aria-label="Inherited Inputs">
            <header className={styles.head}>
              <p className={styles.eyebrow}>01</p>
              <h2 className={styles.title}>Inputs</h2>
            </header>
            <p className={styles.sentence}>Four inherited systems stay in place. They are not transformed here.</p>
            <p className={styles.cue}>Staff lobby chunk · A07</p>
            <div className={styles.quad}>
              {INPUTS.map((item) => (
                <div key={item.id} className={styles.tile}>
                  <span>{item.title}</span>
                  <div className={styles.plate}>
                    <canvas ref={(node) => { diagrams.current[item.id] = node; }} />
                    {item.id === "void" && voidNote ? <span className={styles.note}>{voidNote}</span> : null}
                    {item.id === "enclosure" && shellNote ? <span className={styles.note}>{shellNote}</span> : null}
                  </div>
                </div>
              ))}
            </div>
          </section>
          <section className={styles.step} aria-label="Architectural Reading">
            <header className={styles.head}>
              <p className={styles.eyebrow}>02</p>
              <h2 className={styles.title}>Reading</h2>
            </header>
            <p className={styles.sentence}>The morphology is read as walls, supports, overheads, openings, pockets, and boundaries.</p>
            <div className={styles.plate}>
              {reading.length > 0 ? <ProcessStill parts={[...reading, ...opening]} lines={rings} mode="orbit" /> : <p className={styles.missing}>Refined chunk not loaded.</p>}
            </div>
            <ul className={styles.legend}>
              {LEGEND.map((item) => (
                <li key={item.label}>
                  <i className={styles.swatch} style={{ background: item.color }} />
                  {item.label}{item.label === "Pockets" ? " · not stored" : ""}
                  {item.label === "Openings" && !preview.entrance ? " · not stored" : ""}
                </li>
              ))}
            </ul>
          </section>
          <section className={styles.step} aria-label="Decision Atlas">
            <header className={styles.head}>
              <p className={styles.eyebrow}>03</p>
              <h2 className={styles.title}>Atlas</h2>
            </header>
            <p className={styles.sentence}>Intentions, opportunities, and constraints guide the later operations.</p>
            <DecisionDiagram zones={zones} roomName={roomName} access={access} />
          </section>
        </div>

        <section className={styles.step} data-live={!held || undefined} aria-label="Computational architectural development">
          <header className={styles.head}>
            <p className={styles.eyebrow}>04</p>
            <h2 className={styles.title}>Develop</h2>
          </header>
          <p className={styles.sentence}>{active.copy}</p>
          <p className={styles.cue}>{active.cue}</p>
          <div className={styles.viewport}>
            <div className={styles.live}>
              {frameParts.length > 0 ? (
                <ProcessLive parts={sequence} lines={active.id === "bounds" ? rings : []} frameParts={frameParts} mode="sequence" />
              ) : <p className={styles.missing}>Loading the saved chunk.</p>}
            </div>
            <button type="button" className={`${styles.edge} ${styles.edgePrev}`} aria-label="Previous operation" onClick={() => step(-1)}>‹</button>
            <button type="button" className={`${styles.edge} ${styles.edgeNext}`} aria-label="Next operation" onClick={() => step(1)}>›</button>
            <div className={styles.slots}>
              <span>Input</span>
              <i>→</i>
              <span>{operationMissing ? "Not stored" : "Operation"}</span>
              <i>→</i>
              <span>Result</span>
            </div>
          </div>
          <div className={styles.nav}>
            {OPERATIONS.map((item, index) => (
              <button key={item.id} type="button" data-on={index === operation || undefined} aria-label={item.title} aria-pressed={index === operation} onClick={() => setOperation(index)}>
                {item.code}
              </button>
            ))}
          </div>
        </section>

        <div className={styles.down}>
          <section className={styles.step} aria-label="Architectural Review">
            <header className={styles.head}>
              <p className={styles.eyebrow}>05</p>
              <h2 className={styles.title}>Review</h2>
            </header>
            <p className={styles.sentence}>Plan, section, and the chunk together show how the morphology became space.</p>
            {cumulative.length > 0 ? (
              <div className={styles.reviews}>
                <div className={styles.tile}>
                  <span>Plan</span>
                  <div className={styles.plate}><ProcessStill parts={cumulative} lines={rings} mode="plan" /></div>
                </div>
                <div className={styles.tile}>
                  <span>Section</span>
                  <div className={styles.plate}><ProcessStill parts={cumulative} lines={rings} mode="section" /></div>
                </div>
                <div className={styles.tile}>
                  <span>3D</span>
                  <div className={styles.plate}><ProcessStill parts={cumulative} lines={rings} mode="orbit" yaw={0.9} pitch={0.5} /></div>
                </div>
              </div>
            ) : <p className={styles.missing}>Chunk result not loaded.</p>}
          </section>
          <section className={styles.step} aria-label="Cumulative Architectural Model">
            <header className={styles.head}>
              <p className={styles.eyebrow}>06</p>
              <h2 className={styles.title}>Model</h2>
            </header>
            <p className={styles.sentence}>The selected developments stay one architectural body.</p>
            <p className={styles.cue}>Private staff lobby · not the whole building</p>
            <div className={`${styles.plate} ${styles.live}`}>
              {cumulative.length > 0 ? <ProcessLive parts={cumulative} lines={rings} frameParts={cumulative} mode="orbit" /> : <p className={styles.missing}>Chunk result not loaded.</p>}
            </div>
            {missing.length > 0 ? <p className={styles.missing}>{missing.join(" · ")} unavailable</p> : null}
          </section>
        </div>
      </div>
    </div>
  );
}

function DecisionDiagram({
  zones,
  roomName,
  access,
}: {
  zones: AtlasZone[];
  roomName: string;
  access: string;
}) {
  const rings = zones.map((zone) => zone.ring);
  const points = rings.flat();
  if (points.length === 0) {
    return <p className={styles.missing}>Zoning rings for this chunk did not load. Temporary placeholder.</p>;
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const pad = 8;
  const width = Math.max(maxX - minX, 1);
  const height = Math.max(maxZ - minZ, 1);
  const view = `${minX - pad} ${minZ - pad} ${width + pad * 2} ${height + pad * 2}`;
  return (
    <>
      <svg className={styles.diagram} viewBox={view} role="img" aria-label="Decision atlas for the staff chunk">
        {zones.map((zone) => (
          <polygon
            key={zone.id}
            points={zone.ring.map(([x, z]) => `${x},${z}`).join(" ")}
            fill={zone.id === "z15" ? "rgba(73,215,222,0.22)" : "rgba(199,126,95,0.2)"}
            stroke="rgba(244,241,234,0.75)"
            strokeWidth={Math.max(width, height) * 0.006}
          />
        ))}
      </svg>
      <ul className={styles.legend}>
        <li>Program · {roomName || "Private Staff Lobby"}</li>
        <li>Spatial intention · enclosed interior</li>
        <li>Opportunity · {access || "not stored"}</li>
        <li>Constraint · {zones.map((zone) => zone.id).join(" ")} zoning rings</li>
      </ul>
    </>
  );
}
