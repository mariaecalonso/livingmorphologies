"use client";

import { useEffect, useMemo, useState } from "react";
import "@/app/lab/site/site-interface.css";
import context from "@/data/skill5/herald-site.json";
import { loadSelectedClusterAssembly } from "@/components/site/cluster-assembly-catalog";
import { fetchOccupancyMesh, occupancyMeshKey, occupancyModel } from "@/components/site/occupancy-solids";
import { SiteViewport, type SiteViewMode } from "@/components/site/site-viewport";
import type { CompositionBrief } from "@/lib/interpretation/composition-source";
import { floorSolid, type FloorCell } from "@/lib/interpretation/spaces-floor";
import { poseFinishedMesh, type PlacedCluster } from "@/lib/skill5/placed-cluster";
import type { SiteContext } from "@/lib/skill5/site-model";
import styles from "./composition-stage.module.css";

const site = context as SiteContext;

const STAGES = ["Composition", "Spaces", "Circulation", "Architecture", "Refine", "Review"] as const;
type StageName = (typeof STAGES)[number];
const MAX_CORNERS = 16;

type SpacesProposal = {
  id: string;
  name: string;
  note: string;
  status: "preview" | "accepted" | "rejected";
  offsetFt: number;
  areaSf: number;
  clearanceFt: number | null;
  cells: FloorCell[];
};
type SpacesDraft = {
  roomId: string;
  zoneIds: string[];
  approvedArea: { min: number; max: number };
  cellFt: number;
  selectedId: string;
  proposals: SpacesProposal[];
  message: string;
  plate?: { positions: string; indices: string } | null;
  error?: string;
};

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Point = { x: number; z: number };
type Boundary = { points: Point[] } | null;
type Tool = "region" | "occupancy" | "boundary";
type SavedRoom = {
  roomId: string;
  zoneIds: string[];
  occupancyIds: string[];
  boundary: Boundary;
  status: "confirmed";
};
type ExteriorPlace = {
  placeId: string;
  name: string;
  zoneIds: string[];
  status: "confirmed";
};
type LocationView = {
  rooms?: SavedRoom[];
  exterior?: ExteriorPlace[];
  message?: string | null;
  error?: string;
};
type ConnectionDraft = {
  status: "provisional" | "rejected" | "absent";
  approved?: false;
  occupancyIds?: string[];
  positions?: string;
  indices?: string;
  bounds?: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
  message?: string | null;
  error?: string;
};
type ChunkPreview = {
  status: "provisional" | "rejected" | "absent";
  approved?: false;
  parts?: { id: string; positions: string; indices: string }[];
  message?: string | null;
  error?: string;
};
type ChunkDecisions = {
  status: "provisional" | "rejected" | "absent";
  approved?: false;
  operations?: { id: string; kind: string; name: string; note?: string; evidence?: string; justification?: string; assumption?: string }[];
  parts?: { id: string; positions?: string; indices?: string; color?: string }[];
  finding?: string;
  message?: string | null;
  error?: string;
};

type WorkingScope = {
  chunk: {
    name: string;
    startingRoomId: string;
    roomRefs: string[];
    zoneIds: string[];
    occupancyIds: string[];
  };
  rooms: { id: string; name: string; role: string; approvedArea: { min: number; max: number } | null }[];
  groundFloor: { areaSf: number; zoneIds: string[]; clearanceFt: number | null; elementKind: string } | null;
  error?: string;
};

function unpackBuffer(value: string, width: 4 | 2) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return width === 4 ? new Float32Array(bytes.buffer) : new Uint32Array(bytes.buffer);
}

function round(value: number) {
  return Math.round(value * 10) / 10;
}

function inside(points: readonly Point[], x: number, z: number) {
  let hit = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
    const yCurrent = points[index].z;
    const yPrevious = points[previous].z;
    const xCurrent = points[index].x;
    const xPrevious = points[previous].x;
    if ((yCurrent > z) !== (yPrevious > z) && x < ((xPrevious - xCurrent) * (z - yCurrent)) / (yPrevious - yCurrent) + xCurrent) hit = !hit;
  }
  return hit;
}

function signature(zoneIds: readonly string[], occupancyIds: readonly string[], boundary: Boundary) {
  const points = boundary?.points.map((point) => `${round(point.x)},${round(point.z)}`).join(";") ?? "";
  return `${[...zoneIds].sort().join("|")}#${[...occupancyIds].sort().join("|")}#${points}`;
}

function savedSignature(room: SavedRoom | undefined) {
  if (!room) return signature([], [], null);
  return signature(room.zoneIds, room.occupancyIds, room.boundary);
}

export function CompositionStage() {
  const [occupancy, setOccupancy] = useState<PlacedCluster[]>([]);
  const [zones, setZones] = useState<{ id: string; kind: "lobby" | "workspace" | "gathering"; name: string; points: Point[]; baseFt: number; heightFt: number }[]>([]);
  const [assemblyId, setAssemblyId] = useState<string | null>(null);
  const [meshes, setMeshes] = useState<Record<string, Mesh | null>>({});
  const [brief, setBrief] = useState<CompositionBrief | null>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<SiteViewMode>("perspective");
  const [frameToken, setFrameToken] = useState(1);
  const [showClusters, setShowClusters] = useState(true);
  const [showZoning, setShowZoning] = useState(true);
  const [showProgram, setShowProgram] = useState(false);
  const [roomId, setRoomId] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [locations, setLocations] = useState<SavedRoom[]>([]);
  const [exteriorPlaces, setExteriorPlaces] = useState<ExteriorPlace[]>([]);
  const [locationNote, setLocationNote] = useState("");
  const [mapping, setMapping] = useState(false);
  const [stage, setStage] = useState<StageName>("Composition");
  const [spaces, setSpaces] = useState<SpacesDraft | null>(null);
  const [scopePlate, setScopePlate] = useState<{ key: string; plate: { positions: string; indices: string } | null } | null>(null);
  const [spacesNote, setSpacesNote] = useState("");
  const [mapRoomId, setMapRoomId] = useState("");
  const [draftZones, setDraftZones] = useState<string[]>([]);
  const [draftOccupancy, setDraftOccupancy] = useState<string[]>([]);
  const [draftBoundary, setDraftBoundary] = useState<Boundary>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [clearArmed, setClearArmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [scope, setScope] = useState<WorkingScope | null>(null);
  const [scopeNote, setScopeNote] = useState("");
  const [isolated, setIsolated] = useState(false);
  const [geometryView, setGeometryView] = useState<"original" | "combined" | "proposed">("original");
  const [showFloor, setShowFloor] = useState(true);
  const [connection, setConnection] = useState<ConnectionDraft | null>(null);
  const [chunk, setChunk] = useState<ChunkPreview | null>(null);
  const [decisions, setDecisions] = useState<ChunkDecisions | null>(null);
  const [shell, setShell] = useState<ChunkDecisions | null>(null);
  const [smoothed, setSmoothed] = useState<ChunkDecisions | null>(null);
  const [refined, setRefined] = useState<Record<string, Mesh | null>>({});
  const [staff, setStaff] = useState<ChunkDecisions | null>(null);
  const [roofBusy, setRoofBusy] = useState(false);

  useEffect(() => {
    let cancel = false;
    void loadSelectedClusterAssembly().then((body) => {
      if (cancel) return;
      const assembly = body.assembly;
      setAssemblyId(body.selectedAssemblyId);
      setOccupancy(assembly?.occupancy ?? []);
      setZones((assembly?.zones ?? []).map((zone) => ({
        id: zone.id,
        kind: zone.kind,
        name: zone.name,
        points: zone.points.map((point) => ({ x: point.x, z: point.z })),
        baseFt: zone.baseFt,
        heightFt: zone.heightFt,
      })));
      if (!assembly) setError("No selected assembly is saved.");
    }).catch(() => {
      if (!cancel) setError("The selected assembly could not be read.");
    });
    void fetch("/api/interpretation/composition", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as CompositionBrief & { error?: string };
        if (!response.ok) throw new Error(body.error || "The composition inputs could not be read.");
        if (!cancel) setBrief(body);
      })
      .catch((caught: unknown) => {
        if (!cancel) setError(caught instanceof Error ? caught.message : "The composition inputs could not be read.");
      });
    void fetch("/api/interpretation/connection", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as ConnectionDraft;
        if (!response.ok) throw new Error(body.error || "The connection draft could not be read.");
        if (!cancel) setConnection(body);
      })
      .catch(() => {
        if (!cancel) setConnection({ status: "absent", message: "The connection draft could not be read." });
      });
    void fetch("/api/interpretation/staff-decisions", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as ChunkDecisions;
        if (!response.ok) throw new Error(body.error || "The staff decisions could not be read.");
        if (!cancel) setStaff(body);
      })
      .catch(() => {
        if (!cancel) setStaff({ status: "absent", parts: [], operations: [], message: "The staff decisions could not be read." });
      });
    void fetch("/api/interpretation/smoothed-morphology", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as ChunkDecisions;
        if (!response.ok) throw new Error(body.error || "The smoothed morphology could not be read.");
        if (!cancel) setSmoothed(body);
      })
      .catch(() => {
        if (!cancel) setSmoothed({ status: "absent", parts: [], operations: [], message: "The smoothed morphology could not be read." });
      });
    void fetch("/api/interpretation/sdf-shell", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as ChunkDecisions;
        if (!response.ok) throw new Error(body.error || "The shell could not be read.");
        if (!cancel) setShell(body);
      })
      .catch(() => {
        if (!cancel) setShell({ status: "absent", parts: [], operations: [], message: "The shell could not be read." });
      });
    void fetch("/api/interpretation/chunk-decisions", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as ChunkDecisions;
        if (!response.ok) throw new Error(body.error || "The chunk decisions could not be read.");
        if (!cancel) setDecisions(body);
      })
      .catch(() => {
        if (!cancel) setDecisions({ status: "absent", parts: [], operations: [], message: "The chunk decisions could not be read." });
      });
    void fetch("/api/interpretation/chunk", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as ChunkPreview;
        if (!response.ok) throw new Error(body.error || "The architectural chunk preview could not be read.");
        if (!cancel) setChunk(body);
      })
      .catch(() => {
        if (!cancel) setChunk({ status: "absent", parts: [], message: "The architectural chunk preview could not be read." });
      });
    void fetch("/api/interpretation/working-chunk", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as WorkingScope;
        if (!response.ok) throw new Error(body.error || "The working scope could not be read.");
        if (!cancel) setScope(body);
      })
      .catch((caught: unknown) => {
        if (!cancel) setScopeNote(caught instanceof Error ? caught.message : "The working scope could not be read.");
      });
    void fetch("/api/interpretation/room-locations", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as LocationView;
        if (!response.ok) throw new Error(body.error || "Room locations could not be read.");
        if (cancel) return;
        setLocations(body.rooms ?? []);
        setExteriorPlaces(body.exterior ?? []);
        setLocationNote(body.message ?? "");
      })
      .catch((caught: unknown) => {
        if (!cancel) setLocationNote(caught instanceof Error ? caught.message : "Room locations could not be read.");
      });
    return () => {
      cancel = true;
    };
  }, []);

  useEffect(() => {
    if (geometryView === "original" || smoothed?.status !== "provisional") return;
    const pending = (smoothed.parts ?? []).filter((part) => !part.positions && refined[part.id] === undefined);
    if (pending.length === 0) return;
    let cancel = false;
    void (async () => {
      const slice = pending.slice(0, 3);
      const entries = await Promise.all(slice.map(async (part) => {
        try {
          const response = await fetch(`/api/interpretation/smoothed-morphology?part=${encodeURIComponent(part.id)}`, { cache: "no-store" });
          const body = await response.json() as { positions?: string; indices?: string };
          if (!response.ok || !body.positions || !body.indices) throw new Error("missing");
          return [part.id, { positions: unpackBuffer(body.positions, 4) as Float32Array, indices: unpackBuffer(body.indices, 2) as Uint32Array }] as const;
        } catch {
          return [part.id, null] as const;
        }
      }));
      if (cancel) return;
      setRefined((current) => {
        const next = { ...current };
        for (const [id, mesh] of entries) if (next[id] === undefined) next[id] = mesh;
        return next;
      });
    })();
    return () => {
      cancel = true;
    };
  }, [geometryView, refined, smoothed]);

  useEffect(() => {
    const missing = occupancy.filter((record) => meshes[occupancyMeshKey(record)] === undefined);
    if (missing.length === 0) return;
    let cancel = false;
    void Promise.all(missing.map(async (record) => {
      try {
        return [occupancyMeshKey(record), await fetchOccupancyMesh(record.programId, record.finishedClusterId)] as const;
      } catch {
        return [occupancyMeshKey(record), null] as const;
      }
    })).then((entries) => {
      if (cancel) return;
      setMeshes((current) => {
        const next = { ...current };
        for (const [key, mesh] of entries) if (next[key] === undefined) next[key] = mesh;
        return next;
      });
    });
    return () => {
      cancel = true;
    };
  }, [meshes, occupancy]);

  const loadedMeshes = occupancy.filter((record) => meshes[occupancyMeshKey(record)]).length;
  const missingMeshes = occupancy.filter((record) => meshes[occupancyMeshKey(record)] === null).length;
  const meshesPending = occupancy.some((record) => meshes[occupancyMeshKey(record)] === undefined);
  const spacesRoom = stage === "Spaces";
  const scopeKey = isolated ? [...(scope?.chunk.zoneIds ?? [])].sort().join(",") : "";

  useEffect(() => {
    if (!scopeKey) return;
    let cancel = false;
    void fetch(`/api/interpretation/spaces?crop=${encodeURIComponent(scopeKey)}`, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as { plate?: { positions: string; indices: string } | null; error?: string };
        if (!response.ok) throw new Error(body.error || "The shared slab could not be cropped.");
        if (!cancel) setScopePlate({ key: scopeKey, plate: body.plate ?? null });
      })
      .catch(() => {
        if (!cancel) setScopePlate({ key: scopeKey, plate: null });
      });
    return () => {
      cancel = true;
    };
  }, [scopeKey]);

  useEffect(() => {
    let cancel = false;
    void fetch("/api/interpretation/spaces", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as SpacesDraft;
        if (!response.ok) throw new Error(body.error || "The spaces draft could not be read.");
        if (!cancel) {
          setSpaces(body);
          setSpacesNote("");
        }
      })
      .catch((caught: unknown) => {
        if (!cancel) setSpacesNote(caught instanceof Error ? caught.message : "The spaces draft could not be read.");
      });
    return () => {
      cancel = true;
    };
  }, []);

  const focusBounds = useMemo(() => {
    const shellReady = shell?.status === "provisional" && (shell.parts?.length ?? 0) > 0;
    const staffReady = staff?.status === "provisional" && (staff.parts?.length ?? 0) > 0;
    const grownParts = shellReady ? (shell?.parts ?? []) : [];
    const chunkReady = staffReady || grownParts.length > 0 || (chunk?.status === "provisional" && (chunk.parts?.length ?? 0) > 0);
    const focusParts = staffReady ? (staff?.parts ?? []) : grownParts.length > 0 ? grownParts : (chunk?.parts ?? []);
    if (isolated && chunkReady && focusParts.length > 0) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const part of focusParts) {
        if (!part.positions) continue;
        const positions = unpackBuffer(part.positions, 4) as Float32Array;
        for (let index = 0; index < positions.length; index += 3) {
          minX = Math.min(minX, positions[index]);
          maxX = Math.max(maxX, positions[index]);
          minZ = Math.min(minZ, positions[index + 2]);
          maxZ = Math.max(maxZ, positions[index + 2]);
        }
      }
      if (Number.isFinite(minX)) {
        if (staffReady || grownParts.length > 0) {
          const margin = staffReady ? 18 : 12;
          const width = Math.max(28, maxX - minX + margin * 2);
          const depth = Math.max(28, maxZ - minZ + margin * 2);
          return {
            cx: (minX + maxX) / 2,
            cz: (minZ + maxZ) / 2,
            width,
            depth,
            span: Math.max(width, depth),
          };
        }
        const span = 140;
        return {
          cx: (minX + maxX) / 2,
          cz: (minZ + maxZ) / 2,
          width: span,
          depth: span * 0.62,
          span,
        };
      }
    }
    const link = connection?.status === "provisional" ? connection.bounds : null;
    if (isolated && geometryView === "proposed" && link && !chunkReady) {
      // The shared camera looks toward 36 ft up. A tiny frame aims above the joint.
      const span = 200;
      return {
        cx: (link.minX + link.maxX) / 2,
        cz: (link.minZ + link.maxZ) / 2,
        width: span,
        depth: span * 0.62,
        span,
      };
    }
    const scopeZones = scope?.chunk.zoneIds.length ? scope.chunk.zoneIds : ["z15", "z13"];
    const scopeIds = new Set(scope?.chunk.occupancyIds ?? []);
    const records = isolated
      ? occupancy.filter((record) => scopeIds.has(record.occupancyId))
      : spacesRoom
        ? occupancy.filter((record) => scopeZones.includes(record.zoneId))
        : occupancy;
    if (records.length === 0 && !spacesRoom && !isolated) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const include = (x: number, z: number) => {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    };
    if (isolated) {
      for (const zone of zones) {
        if (scopeZones.includes(zone.id)) zone.points.forEach((point) => include(point.x, point.z));
      }
    } else {
      for (const zone of zones) zone.points.forEach((point) => include(point.x, point.z));
    }
    if (isolated && spaces) {
      const cellFt = spaces.cellFt;
      for (const item of spaces.proposals) {
        if (item.status === "rejected") continue;
        for (const cell of item.cells) {
          include(cell.ix * cellFt, cell.iz * cellFt);
          include((cell.ix + 1) * cellFt, (cell.iz + 1) * cellFt);
        }
      }
    }
    if (meshesPending) {
      for (const record of records) include(record.transform.x, record.transform.z);
    } else {
      for (const record of records) {
        const mesh = meshes[occupancyMeshKey(record)];
        if (!mesh) {
          include(record.transform.x, record.transform.z);
          continue;
        }
        const placed = poseFinishedMesh(mesh.positions, record.transform);
        for (let index = 0; index < placed.length; index += 3) include(placed[index], placed[index + 2]);
      }
    }
    if (!Number.isFinite(minX)) return null;
    const footprint = Math.max(40, maxX - minX, maxZ - minZ);
    const pad = meshesPending ? 48 : Math.max(18, footprint * 0.04);
    const width = Math.max(40, maxX - minX + pad * 2);
    const depth = Math.max(40, maxZ - minZ + pad * 2);
    // The shared camera treats the footprint as square. This viewer is very wide, so a slightly tighter frame lets A07 fill it.
    const pull = 0.64;
    return {
      cx: (minX + maxX) / 2,
      cz: (minZ + maxZ) / 2,
      width: width * pull,
      depth: depth * pull,
      span: Math.max(width, depth) * pull,
    };
  }, [chunk, connection, decisions, geometryView, isolated, meshes, meshesPending, occupancy, scope, shell, spaces, spacesRoom, staff, zones]);

  const savedFor = (id: string) => locations.find((room) => room.roomId === id);
  const openSaved = savedFor(mapRoomId);
  const dirty = mapping && signature(draftZones, draftOccupancy, draftBoundary) !== savedSignature(openSaved);
  const boundaryCount = draftBoundary?.points.length ?? 0;
  const boundaryIncomplete = boundaryCount > 0 && boundaryCount < 3;
  const hasRecord = draftZones.length > 0 || draftOccupancy.length > 0 || boundaryCount >= 3;
  const canConfirm = dirty && hasRecord && !boundaryIncomplete && !saving;

  const applySaved = (id: string, rooms: SavedRoom[]) => {
    const saved = rooms.find((room) => room.roomId === id);
    setMapRoomId(id);
    setDraftZones(saved ? [...saved.zoneIds] : []);
    setDraftOccupancy(saved ? [...saved.occupancyIds] : []);
    setDraftBoundary(saved?.boundary ? { points: saved.boundary.points.map((point) => ({ ...point })) } : null);
    setClearArmed(false);
    setNotice("");
  };

  const toggleId = (id: string, kind: "region" | "occupancy") => {
    const update = (current: string[]) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    if (kind === "region") setDraftZones(update);
    else setDraftOccupancy(update);
    setClearArmed(false);
    setNotice("");
  };

  const model = useMemo(() => {
    const scopeIds = new Set(scope?.chunk.occupancyIds ?? []);
    const scopeZoneIds = scope?.chunk.zoneIds ?? [];
    const refinedReady = smoothed?.status === "provisional" && (smoothed.parts?.length ?? 0) > 0;
    const showRefined = refinedReady && geometryView !== "original";
    const proposalVisible = isolated && geometryView !== "original";
    const shownOccupancy = showRefined
      ? []
      : isolated
        ? occupancy.filter((record) => scopeIds.has(record.occupancyId))
        : occupancy;
    const shownZones = isolated ? zones.filter((zone) => scopeZoneIds.includes(zone.id)) : zones;
    const base = occupancyModel(showClusters ? shownOccupancy : [], meshes);
    if (showClusters && showRefined) {
      for (const part of smoothed.parts ?? []) {
        if (isolated && !scopeIds.has(part.id)) continue;
        const mesh = part.positions && part.indices
          ? { positions: unpackBuffer(part.positions, 4) as Float32Array, indices: unpackBuffer(part.indices, 2) as Uint32Array }
          : refined[part.id];
        if (!mesh) continue;
        base.solids.push({
          id: `smooth-${part.id}`,
          positions: mesh.positions,
          indices: mesh.indices,
          color: "#f5f5f2",
          opacity: 1,
        });
      }
    }
    const savedRoom = locations.find((room) => room.roomId === mapRoomId);
    const otherRooms = mapping ? locations.filter((room) => room.roomId !== mapRoomId) : [];
    const kept = (ids: string[], savedIds: string[] | undefined) => ids.filter((id) => savedIds?.includes(id));
    const added = (ids: string[], savedIds: string[] | undefined) => ids.filter((id) => !savedIds?.includes(id));
    const boundaryIsSaved = Boolean(savedRoom?.boundary)
      && signature([], [], draftBoundary) === signature([], [], savedRoom?.boundary ?? null);
    const overlays = mapping
      ? [
        ...otherRooms.flatMap((room) => room.boundary ? [{ id: `${room.roomId}-boundary`, points: room.boundary.points, color: "#49d7de" }] : []),
        ...(draftBoundary && draftBoundary.points.length > 0
          ? [{ id: "draft-boundary", points: draftBoundary.points, color: boundaryIsSaved ? "#49d7de" : "#c77e5f", vertices: !boundaryIsSaved }]
          : []),
      ]
      : [];
    const cellFt = spaces?.cellFt ?? 2;
    const floors = [
        ...(showFloor ? (spaces?.proposals ?? [])
          .filter((item) => item.status !== "rejected")
          .map((item) => {
            const color = item.id === "ground" ? "#d5d1c8" : item.id === "low-contact" ? "#c77e5f" : item.id === "far-reach" ? "#e4d2a0" : "#49d7de";
            const opacity = item.id === "ground" ? 1 : item.id === spaces?.selectedId ? 0.72 : 0.34;
            const plateFor = item.id === "ground"
              ? (isolated ? (scopePlate?.key === scopeKey ? scopePlate.plate : null) : spaces?.plate)
              : null;
            if (item.id === "ground" && isolated && !plateFor) return null;
            if (item.id === "ground" && plateFor) {
              const positions = (unpackBuffer(plateFor.positions, 4) as Float32Array).slice();
              if (item.offsetFt !== 0) {
                for (let index = 1; index < positions.length; index += 3) positions[index] += item.offsetFt;
              }
              return {
                id: item.id,
                positions,
                indices: unpackBuffer(plateFor.indices, 2) as Uint32Array,
                color,
                opacity,
              };
            }
            const shown = isolated
              ? item.cells.filter((cell) => shownZones.some((zone) => inside(zone.points, cell.ix * cellFt + cellFt / 2, cell.iz * cellFt + cellFt / 2)))
              : item.cells;
            return floorSolid(item.id, shown, cellFt, item.offsetFt, color, opacity);
          }).filter((item): item is NonNullable<typeof item> => item !== null) : []),
        ...((spacesRoom || isolated) && proposalVisible && smoothed?.status !== "provisional"
          ? (shell?.status === "provisional"
            ? (shell.parts ?? [])
            : chunk?.status === "provisional"
              ? (chunk.parts ?? [])
              : []
          ).filter((part) => part.positions && part.indices).map((part) => ({
            id: part.id,
            positions: unpackBuffer(part.positions, 4) as Float32Array,
            indices: unpackBuffer(part.indices, 2) as Uint32Array,
            color: "#c77e5f",
            opacity: 1,
          }))
          : []),
        ...(isolated && staff?.status === "provisional"
          ? (staff.parts ?? []).filter((part) => part.positions && part.indices).map((part) => ({
            id: `decision-${part.id}`,
            positions: unpackBuffer(part.positions, 4) as Float32Array,
            indices: unpackBuffer(part.indices, 2) as Uint32Array,
            color: part.color ?? "#49d7de",
            opacity: 1,
          }))
          : []),
        ...(proposalVisible && chunk?.status !== "provisional" && connection?.status === "provisional" && connection.positions && connection.indices
          ? [{
            id: "approach-b-link",
            positions: unpackBuffer(connection.positions, 4) as Float32Array,
            indices: unpackBuffer(connection.indices, 2) as Uint32Array,
            color: "#c77e5f",
            opacity: 1,
          }]
          : []),
    ];
    return {
      ...base,
      clusters: showClusters,
      zoning: showZoning,
      zoneFills: showZoning,
      zoneCaptions: false,
      zones: showZoning ? shownZones : [],
      overlays,
      floors,
      interaction: {
        selectedId: mapping ? null : selectedId,
        onSelect: (id: string | null) => {
          if (mapping) {
            if (id && tool !== "boundary") toggleId(id, "occupancy");
            return;
          }
          setSelectedId(id);
          setSelectedZoneId(null);
        },
        snap: false,
        view: mode,
        onGumball: () => {},
        onZone: (zoneId: string) => {
          if (mapping) {
            if (tool !== "boundary") toggleId(zoneId, "region");
            return;
          }
          setSelectedZoneId(zoneId);
          setSelectedId(null);
        },
        selectedZoneId: mapping ? null : selectedZoneId,
        draftIds: mapping ? added(draftOccupancy, savedRoom?.occupancyIds) : [],
        draftZoneIds: mapping ? added(draftZones, savedRoom?.zoneIds) : [],
        savedIds: mapping ? [...otherRooms.flatMap((room) => room.occupancyIds), ...kept(draftOccupancy, savedRoom?.occupancyIds)] : [],
        savedZoneIds: mapping ? [...otherRooms.flatMap((room) => room.zoneIds), ...kept(draftZones, savedRoom?.zoneIds)] : [],
        planCapture: mapping && tool === "boundary",
        onPlanPoint: (point: Point) => {
          if (boundaryCount >= MAX_CORNERS) {
            setNotice("A boundary stops at 16 corners.");
            return;
          }
          setDraftBoundary((current) => ({ points: [...(current?.points ?? []), { x: round(point.x), z: round(point.z) }] }));
          setClearArmed(false);
          setNotice("");
        },
      },
    };
  }, [boundaryCount, chunk, connection, decisions, draftBoundary, draftOccupancy, draftZones, geometryView, isolated, locations, mapRoomId, mapping, meshes, mode, occupancy, refined, scope, scopeKey, scopePlate, selectedId, selectedZoneId, shell, showClusters, showFloor, showZoning, smoothed, spaces, spacesRoom, staff, tool, zones]);

  const saveSpaces = async (action: string, id: string, offsetFt?: number) => {
    setSpacesNote("");
    const response = await fetch("/api/interpretation/spaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, id, offsetFt }),
    });
    const body = await response.json() as SpacesDraft;
    if (!response.ok) {
      setSpacesNote(body.error || "The spaces draft could not be saved.");
      return;
    }
    setSpaces(body);
  };

  const saveScope = async (action: string, body: { roomId?: string; zoneId?: string; occupancyId?: string }) => {
    setScopeNote("");
    setSaving(true);
    try {
      const response = await fetch("/api/interpretation/working-chunk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...body }),
      });
      const payload = await response.json() as WorkingScope;
      if (!response.ok) throw new Error(payload.error || "The working scope could not be saved.");
      setScope(payload);
    } catch (caught: unknown) {
      setScopeNote(caught instanceof Error ? caught.message : "The working scope could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const openStage = (next: StageName) => {
    if (next === stage) return;
    setMapping(false);
    setStage(next);
    setFrameToken((value) => value + 1);
  };
  const selected = occupancy.find((record) => record.occupancyId === selectedId) ?? null;
  const selectedZone = zones.find((zone) => zone.id === selectedZoneId) ?? null;
  const room = brief?.rooms.find((item) => item.id === roomId) ?? null;
  const programRoom = room ?? brief?.rooms.find((item) => item.id === scope?.chunk.startingRoomId) ?? null;
  const mapRoom = brief?.rooms.find((item) => item.id === mapRoomId) ?? null;
  const setView = (next: SiteViewMode) => {
    setMode(next);
    setFrameToken((value) => value + 1);
  };
  const setIsolation = (next: boolean) => {
    setIsolated(next);
    setFrameToken((value) => value + 1);
  };
  const showGeometry = (next: "original" | "combined" | "proposed") => {
    setGeometryView(next);
    setFrameToken((value) => value + 1);
  };
  const editRoof = async (action: "raise" | "lower" | "reject" | "restore") => {
    setRoofBusy(true);
    setError("");
    try {
      const response = await fetch("/api/interpretation/sdf-shell", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = await response.json() as ChunkDecisions;
      if (!response.ok) throw new Error(body.error || "The roof could not be updated.");
      setShell(body);
      if (action === "raise" || action === "lower") setGeometryView("combined");
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "The roof could not be updated.");
    } finally {
      setRoofBusy(false);
    }
  };
  const chunkReady = chunk?.status === "provisional" && (chunk.parts?.length ?? 0) > 0;
  const proposedSolid = chunkReady || (connection?.status === "provisional" && Boolean(connection.positions));
  const openMapping = () => {
    const id = roomId || brief?.rooms[0]?.id || "";
    if (!id) return;
    applySaved(id, locations);
    setTool(null);
    setMapping(true);
  };
  const closeMapping = () => {
    if (dirty) {
      setNotice("Confirm or cancel this room before closing.");
      return;
    }
    setMapping(false);
    setTool(null);
    setClearArmed(false);
    setNotice("");
  };
  const chooseRoom = (id: string) => {
    if (dirty) {
      setNotice("Confirm or cancel this room before opening another.");
      return;
    }
    applySaved(id, locations);
    setTool(null);
  };
  const cancelEdits = () => {
    applySaved(mapRoomId, locations);
    setTool(null);
  };
  const confirmRoom = async () => {
    if (!canConfirm || !mapRoomId) return;
    setSaving(true);
    setNotice("");
    try {
      const response = await fetch("/api/interpretation/room-locations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "confirm",
          roomId: mapRoomId,
          zoneIds: draftZones,
          occupancyIds: draftOccupancy,
          boundary: boundaryCount >= 3 ? draftBoundary : null,
        }),
      });
      const body = await response.json() as LocationView;
      if (!response.ok) throw new Error(body.error || "This room was not saved.");
      const rooms = body.rooms ?? [];
      setLocations(rooms);
      applySaved(mapRoomId, rooms);
      setNotice("Confirmed. A07, zoning, and the program file were not changed.");
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : "This room was not saved.");
    } finally {
      setSaving(false);
    }
  };
  const clearRoom = async () => {
    if (!mapRoomId) return;
    setSaving(true);
    setNotice("");
    try {
      if (openSaved) {
        const response = await fetch("/api/interpretation/room-locations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "clear", roomId: mapRoomId }),
        });
        const body = await response.json() as LocationView;
        if (!response.ok) throw new Error(body.error || "This room was not cleared.");
        const rooms = body.rooms ?? [];
        setLocations(rooms);
        applySaved(mapRoomId, rooms);
      } else {
        applySaved(mapRoomId, locations);
      }
      setNotice("This room is not recorded. Other rooms were left as they were.");
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : "This room was not cleared.");
    } finally {
      setSaving(false);
    }
  };
  const arm = (next: Tool) => {
    setClearArmed(false);
    setTool((current) => current === next ? null : next);
    if (next === "boundary" && mode !== "plan") setView("plan");
  };
  const sharedZoneNames = draftZones.flatMap((id) => locations
    .filter((room) => room.roomId !== mapRoomId && room.zoneIds.includes(id))
    .map((room) => brief?.rooms.find((item) => item.id === room.roomId)?.name ?? room.roomId));
  const sharedOccupancyNames = draftOccupancy.flatMap((id) => locations
    .filter((room) => room.roomId !== mapRoomId && room.occupancyIds.includes(id))
    .map((room) => brief?.rooms.find((item) => item.id === room.roomId)?.name ?? room.roomId));
  const caption = tool === "boundary"
    ? "Click plan corners. Nothing moves."
    : "Click a zone or a cluster. Nothing moves.";
  const locationLine = (id: string) => {
    const saved = savedFor(id);
    if (!saved) return "Not recorded";
    const parts = [
      saved.zoneIds.length ? `${saved.zoneIds.length} zones` : "",
      saved.occupancyIds.length ? `${saved.occupancyIds.length} occupancies` : "",
      saved.boundary ? "boundary" : "",
    ].filter(Boolean);
    return parts.join(" · ") || "Recorded";
  };

  return (
    <main className={styles.root} data-sheet="composition" data-selected-assembly={assemblyId ?? ""} data-mapping={mapping ? "open" : "closed"} data-dirty={dirty ? "yes" : "no"}>
      <aside className={styles.rail}>
        {mapping ? (
          <>
            <h2 className={styles.label}>This room</h2>
            {brief?.rooms.map((item) => {
              const recorded = Boolean(savedFor(item.id));
              const open = item.id === mapRoomId;
              return (
                <button key={item.id} className={styles.room} type="button" data-on={open || undefined} disabled={dirty && !open} onClick={() => chooseRoom(item.id)}>
                  <span>{item.name}</span>
                  <span>{open ? "Open" : recorded ? "Recorded" : ""}</span>
                </button>
              );
            })}
            <p className={styles.note}>Temporary. Room mapping is not a workflow stage. Unrecorded rooms can stay unrecorded.</p>
          </>
        ) : (
          <>
            <h2 className={styles.label}>Workflow</h2>
            {STAGES.map((item, index) => (
              <button key={item} className={styles.step} type="button" data-on={stage === item || undefined} disabled={item !== "Composition" && item !== "Spaces"} onClick={() => openStage(item)}>
                {item}
                <span>{String(index + 1).padStart(2, "0")}</span>
              </button>
            ))}
            <p className={styles.note}>{spacesRoom ? "Spaces uses the active scope. Circulation, Architecture, and Refine stay inactive and keep that scope." : "Circulation, Architecture, Refine, and Review are inactive. The active scope is shared with Spaces."}</p>
          </>
        )}
      </aside>
      <section className={styles.viewer} data-isolation={isolated ? "chunk" : "building"} data-geometry={geometryView} data-floor={showFloor ? 1 : 0} data-proposed={proposedSolid ? 1 : 0}>
        <div className={styles.bar}>
          <div className={styles.group}>
            <button className={styles.tool} type="button" data-on={mode === "plan" || undefined} onClick={() => setView("plan")}>Plan</button>
            <button className={styles.tool} type="button" data-on={mode === "section" || undefined} onClick={() => setView("section")}>Section</button>
            <button className={styles.tool} type="button" data-on={mode === "perspective" || undefined} onClick={() => setView("perspective")}>Perspective</button>
            <button className={styles.tool} type="button" onClick={() => setFrameToken((value) => value + 1)}>Fit</button>
            <button className={styles.tool} type="button" data-on={isolated || undefined} disabled={!scope} onClick={() => setIsolation(true)}>Isolate</button>
            <button className={styles.tool} type="button" data-on={!isolated || undefined} onClick={() => setIsolation(false)}>Full Building</button>
            <button className={styles.tool} type="button" data-on={geometryView === "proposed" || undefined} onClick={() => showGeometry("proposed")}>Proposed Only</button>
            <button className={styles.tool} type="button" data-on={geometryView === "original" || undefined} onClick={() => showGeometry("original")}>Original Only</button>
            <button className={styles.tool} type="button" data-on={geometryView === "combined" || undefined} onClick={() => showGeometry("combined")}>Combined</button>
            {isolated ? <button className={styles.tool} type="button" disabled={roofBusy} onClick={() => void editRoof("raise")}>{roofBusy ? "Rebuilding" : "Raise crown"}</button> : null}
            {isolated ? <button className={styles.tool} type="button" disabled={roofBusy} onClick={() => void editRoof("lower")}>Lower crown</button> : null}
            {isolated && shell?.status === "provisional" ? <button className={styles.tool} type="button" disabled={roofBusy} onClick={() => void editRoof("reject")}>Hide roof</button> : null}
            {isolated && shell?.status === "rejected" ? <button className={styles.tool} type="button" disabled={roofBusy} onClick={() => void editRoof("restore")}>Restore roof</button> : null}
            {mapping ? (
              <>
                <button className={`${styles.tool} ${styles.quiet}`} type="button" data-on={tool === "boundary" || undefined} onClick={() => arm("boundary")}>Boundary</button>
                {boundaryCount > 0 ? <button className={styles.tool} type="button" onClick={() => setDraftBoundary((current) => current && current.points.length > 1 ? { points: current.points.slice(0, -1) } : null)}>Undo point</button> : null}
              </>
            ) : null}
          </div>
          <div className={styles.group}>
            <button className={styles.tool} type="button" data-on={showClusters || undefined} onClick={() => setShowClusters((value) => !value)}>Clusters</button>
            <button className={styles.tool} type="button" data-on={showFloor || undefined} onClick={() => setShowFloor((value) => !value)}>Floor</button>
            <button className={styles.tool} type="button" data-on={showZoning || undefined} onClick={() => setShowZoning((value) => !value)}>Zoning</button>
            <button className={styles.tool} type="button" disabled>Void</button>
            <button className={styles.tool} type="button" data-on={showProgram || undefined} onClick={() => setShowProgram((value) => !value)}>Program</button>
          </div>
        </div>
        <div className={styles.stage}>
          <SiteViewport
            context={site}
            mode={mode}
            fit="site"
            frameToken={frameToken}
            showGrid={false}
            showAerial={false}
            parcelOnly
            clusterNavigation
            focusBounds={focusBounds}
            lookHeight={isolated ? 9 : undefined}
            onReadout={() => {}}
            clusterAssembly={model}
          />
          {mapping ? <p className={styles.caption}>{caption}</p> : null}
          {!mapping && smoothed?.status === "provisional" ? <p className={styles.caption}>{geometryView === "original" ? "Original only. Raw A07. The refined copy is hidden." : geometryView === "combined" ? "Combined. Refined copy with the floor and the rest of this view. Not approved." : "Proposed only. Refined copy of every placed A07 cluster. Not approved."}{(geometryView !== "original" && (smoothed.parts ?? []).some((part) => !part.positions && !refined[part.id])) ? " The copies are still loading." : ""}</p> : !mapping && isolated ? <p className={styles.caption}>{staff?.status === "provisional" ? (geometryView === "original" ? "Provisional decisions. Not approved. The directed roof is hidden in this view." : "Provisional decisions. Not approved. Orange is the directed roof on occ-z15--3 / occ-z15--5.") : shell?.status === "provisional" && geometryView !== "original" ? "Provisional directed roof. Not approved." : geometryView === "original" ? "Original only. The roof is hidden." : "Proposed only. Orange is the saved chunk. Not approved."}</p> : null}
        </div>
      </section>
      <aside className={styles.context}>
        {mapping ? (
          <>
            <h2 className={styles.label}>{mapRoom?.name ?? "Room"} · {openSaved && !dirty ? "Confirmed" : dirty ? "Editing" : "Not recorded"}</h2>
            <p className={styles.meta}>Orange is this edit. Cyan is a saved location on another room.</p>
            <h2 className={styles.label}>Zones</h2>
            {draftZones.length === 0 ? <p className={styles.meta}>None</p> : draftZones.map((id) => (
              <div className={styles.row} key={id}><span>{zones.find((zone) => zone.id === id)?.name ?? id}</span><span>{id}</span></div>
            ))}
            <h2 className={styles.label}>Occupancies</h2>
            {draftOccupancy.length === 0 ? <p className={styles.meta}>None</p> : draftOccupancy.map((id) => (
              <div className={styles.row} key={id}><span>{id}</span></div>
            ))}
            <div className={styles.row}><span>Boundary</span><span>{boundaryCount === 0 ? "Optional" : boundaryIncomplete ? `${boundaryCount} corners` : `${boundaryCount} corners`}</span></div>
            {boundaryIncomplete ? <p className={styles.meta}>Three corners close a boundary. Undo point removes the last one.</p> : null}
            {sharedZoneNames.length > 0 ? <p className={styles.meta}>A selected zone is also recorded on {Array.from(new Set(sharedZoneNames)).join(", ")}.</p> : null}
            {sharedOccupancyNames.length > 0 ? <p className={styles.meta}>A selected occupancy is also recorded on {Array.from(new Set(sharedOccupancyNames)).join(", ")}.</p> : null}
            {dirty && !hasRecord ? <p className={styles.meta}>Clear room removes a saved location. Confirm needs a zone, an occupancy, or a closed boundary.</p> : null}
            {notice ? <p className={styles.warn}>{notice}</p> : null}
            {dirty ? <p className={styles.meta}>Confirm or cancel this room before closing or opening another.</p> : null}
            <div className={styles.actions}>
              {clearArmed ? (
                <>
                  <button className={styles.tool} type="button" data-on disabled={saving} onClick={() => void clearRoom()}>Clear this room</button>
                  <button className={styles.tool} type="button" disabled={saving} onClick={() => setClearArmed(false)}>Back</button>
                </>
              ) : (
                <>
                  <button className={styles.tool} type="button" data-on={canConfirm || undefined} disabled={!canConfirm} onClick={() => void confirmRoom()}>{saving ? "Saving" : "Confirm"}</button>
                  <button className={styles.tool} type="button" disabled={!dirty || saving} onClick={cancelEdits}>Cancel</button>
                  <button className={styles.tool} type="button" disabled={saving || (!dirty && !openSaved)} onClick={() => { setNotice(""); setClearArmed(true); }}>Clear room</button>
                  <button className={`${styles.tool} ${styles.quiet}`} type="button" disabled={dirty || saving} onClick={closeMapping}>Close</button>
                </>
              )}
            </div>
            {clearArmed ? <p className={styles.warn}>Clear only {mapRoom?.name ?? "this room"}. Clusters, zones, and the other rooms stay as they are.</p> : null}
          </>
        ) : spacesRoom ? (
          <>
            <h2 className={styles.label}>Spaces · {scope?.chunk.name ?? "Working scope"}</h2>
            <ScopeReadout scope={scope} roomName={room?.name ?? ""} />
            {staff?.operations?.length ? <DecisionList decisions={staff} endpoint="/api/interpretation/staff-decisions" onUpdate={setStaff} /> : <DecisionList decisions={shell?.operations?.length ? shell : decisions} endpoint={shell?.operations?.length ? "/api/interpretation/sdf-shell" : "/api/interpretation/chunk-decisions"} onUpdate={shell?.operations?.length ? setShell : setDecisions} />}
            {smoothed?.status === "provisional" ? <p className={styles.meta}>Original Only keeps raw A07. Proposed Only is the refined copy of every placed cluster. Combined keeps that copy with the floor and the other live layers. The roof stays hidden.</p> : staff?.status === "provisional" && shell?.status === "provisional" ? <p className={styles.meta}>Proposed and Combined show the directed roof. Original Only hides it. The cover score does not remove it.</p> : null}
            {scopeNote ? <p className={styles.warn}>{scopeNote}</p> : null}
            <p className={styles.meta}>{spaces?.message ?? "Reading the posed clusters."}</p>
            <p className={styles.meta}>Room benchmark {spaces ? `${spaces.approvedArea.min}–${spaces.approvedArea.max}` : "400–800"} sf. It does not size the floor.</p>
            {showProgram ? <ProgramReference room={programRoom} /> : null}
            {spacesNote ? <p className={styles.warn}>{spacesNote}</p> : null}
            {(spaces?.proposals ?? []).map((item) => {
              const active = item.id === spaces?.selectedId;
              return (
                <div key={item.id}>
                  <button className={styles.room} type="button" data-on={active || undefined} onClick={() => void saveSpaces("preview", item.id)}>
                    <span>{item.name}</span>
                    <span>{item.status}</span>
                  </button>
                  {active ? (
                    <>
                      <p className={styles.meta}>{item.note}</p>
                      <p className={styles.meta}>{item.areaSf.toLocaleString("en-US")} sf floor · y = {(item.offsetFt >= 0 ? "+" : "") + item.offsetFt.toFixed(1)} ft · {item.clearanceFt === null ? "open above 8 ft" : `${Math.round((item.clearanceFt - item.offsetFt) * 10) / 10} ft clearance`}</p>
                      <div className={styles.actions}>
                        <button className={styles.tool} type="button" onClick={() => void saveSpaces("adjust", item.id, Math.round((item.offsetFt - 0.5) * 10) / 10)}>Lower</button>
                        <button className={styles.tool} type="button" onClick={() => void saveSpaces("adjust", item.id, Math.round((item.offsetFt + 0.5) * 10) / 10)}>Raise</button>
                        <button className={styles.tool} type="button" data-on={item.status === "accepted" || undefined} onClick={() => void saveSpaces("accept", item.id)}>Accept</button>
                        <button className={styles.tool} type="button" onClick={() => void saveSpaces("reject", item.id)}>Reject</button>
                        <button className={styles.tool} type="button" onClick={() => void saveSpaces("restore", item.id)}>Restore</button>
                      </div>
                    </>
                  ) : null}
                </div>
              );
            })}
          </>
        ) : (
          <>
            <h2 className={styles.label}>Composition</h2>
            {staff?.operations?.length ? <DecisionList decisions={staff} endpoint="/api/interpretation/staff-decisions" onUpdate={setStaff} /> : <DecisionList decisions={shell?.operations?.length ? shell : decisions} endpoint={shell?.operations?.length ? "/api/interpretation/sdf-shell" : "/api/interpretation/chunk-decisions"} onUpdate={shell?.operations?.length ? setShell : setDecisions} />}
            {smoothed?.status === "provisional" ? <p className={styles.meta}>Original Only keeps raw A07. Proposed Only is the refined copy of every placed cluster. Combined keeps that copy with the floor and the other live layers. The roof stays hidden.</p> : staff?.status === "provisional" && shell?.status === "provisional" ? <p className={styles.meta}>Proposed and Combined show the directed roof. Original Only hides it. The cover score does not remove it.</p> : null}
            {error ? <p className={styles.note}>{error}</p> : null}
            <ScopeReadout scope={scope} roomName={room?.name ?? ""} />
            {scopeNote ? <p className={styles.warn}>{scopeNote}</p> : null}
            <p className={styles.meta}>{assemblyId ?? "No assembly"} · {occupancy.length} occupancies · {loadedMeshes} meshes{missingMeshes > 0 ? ` · ${missingMeshes} missing` : ""}</p>
            <p className={styles.meta}>{zones.length} zoning regions. The recorded height is not the building height.</p>
            <p className={styles.meta}>{brief?.voidEvidence.message ?? "Void evidence is still being read."}</p>
            <h2 className={styles.label}>Room locations</h2>
            <p className={styles.meta}>{locations.length === 0 ? "No room locations are confirmed." : `${locations.length} interior rooms confirmed. Unrecorded rooms stay unrecorded.`}</p>
            {exteriorPlaces.map((place) => (
              <p className={styles.meta} key={place.placeId}>{place.name} is exterior, outside the twelve rooms. Zones {place.zoneIds.join(", ")}.</p>
            ))}
            {brief?.retired.map((room) => (
              <p className={styles.meta} key={room.id}>{room.name} is removed from the active program.</p>
            ))}
            {locationNote ? <p className={styles.meta}>{locationNote}</p> : null}
            {brief?.rooms.map((item) => (
              <div key={item.id}>
                <button className={styles.room} type="button" data-on={roomId === item.id || undefined} onClick={() => setRoomId((current) => current === item.id ? "" : item.id)}>
                  <span>{item.name}</span>
                  <span>{locationLine(item.id)}</span>
                </button>
                {roomId === item.id ? (
                  <>
                    <RoomReading roomId={item.id} saved={savedFor(item.id)} />
                    <div className={styles.actions}>
                      <button className={styles.tool} type="button" data-on={scope?.chunk.startingRoomId === item.id || undefined} disabled={saving || !(savedFor(item.id)?.zoneIds.length)} onClick={() => void saveScope("start", { roomId: item.id })}>Use as scope</button>
                      {scope && item.id !== scope.chunk.startingRoomId ? (
                        <button className={styles.tool} type="button" data-on={scope.chunk.roomRefs.includes(item.id) || undefined} disabled={saving || !(savedFor(item.id)?.zoneIds.length)} onClick={() => void saveScope("include-room", { roomId: item.id })}>Add to scope</button>
                      ) : null}
                    </div>
                    <p className={styles.meta}>Use as scope takes this room’s confirmed zones and clusters. The ground floor draft stays.</p>
                  </>
                ) : null}
              </div>
            ))}
            <button className={`${styles.tool} ${styles.configure}`} type="button" disabled={!brief} onClick={openMapping}>Configure room locations</button>
            {selected ? (
              <>
                <h2 className={styles.label}>Occupancy</h2>
                <p className={styles.meta}>{selected.occupancyId}</p>
                <p className={styles.meta}>{selected.programId} · {selected.finishedClusterId}</p>
                <p className={styles.meta}>Zone {selected.zoneId} · {selected.transform.x.toFixed(1)}, {selected.transform.y.toFixed(1)}, {selected.transform.z.toFixed(1)} ft · yaw {selected.transform.rotationY}°</p>
                <p className={styles.meta}>{selected.source.modules.map((module) => module.archetypeId).join(", ") || "No module identities"}</p>
                <div className={styles.actions}>
                  <button className={styles.tool} type="button" data-on={scope?.chunk.occupancyIds.includes(selected.occupancyId) || undefined} disabled={saving || !scope} onClick={() => void saveScope(scope?.chunk.occupancyIds.includes(selected.occupancyId) ? "omit-occupancy" : "include-occupancy", { occupancyId: selected.occupancyId })}>{scope?.chunk.occupancyIds.includes(selected.occupancyId) ? "Remove cluster" : "Add cluster"}</button>
                </div>
              </>
            ) : null}
            {selectedZone ? (
              <>
                <h2 className={styles.label}>Zoning region</h2>
                <p className={styles.meta}>{selectedZone.name} · {selectedZone.id} · {selectedZone.kind}</p>
                <p className={styles.meta}>Base {selectedZone.baseFt} ft · height {selectedZone.heightFt} ft · {selectedZone.points.length} plan points</p>
                <div className={styles.actions}>
                  <button className={styles.tool} type="button" data-on={scope?.chunk.zoneIds.includes(selectedZone.id) || undefined} disabled={saving || !scope} onClick={() => void saveScope(scope?.chunk.zoneIds.includes(selectedZone.id) ? "omit-zone" : "include-zone", { zoneId: selectedZone.id })}>{scope?.chunk.zoneIds.includes(selectedZone.id) ? "Remove zone" : "Add zone"}</button>
                </div>
              </>
            ) : null}
            {showProgram ? <ProgramReference room={programRoom} /> : null}
          </>
        )}
      </aside>
    </main>
  );
}

function DecisionList({ decisions, endpoint, onUpdate }: { decisions: ChunkDecisions | null; endpoint: string; onUpdate: (next: ChunkDecisions) => void }) {
  if (!decisions || decisions.status === "absent" || !decisions.operations?.length) return null;
  const update = (action: "reject" | "restore") => {
    void fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    }).then(async (response) => {
      const body = await response.json() as ChunkDecisions;
      if (response.ok) onUpdate(body);
    }).catch(() => undefined);
  };
  return (
    <>
      <h2 className={styles.label}>Decisions</h2>
      {decisions.operations.map((item) => (
        <div key={item.id}>
          <div className={styles.row}><span>{item.name}</span><span>{item.kind}</span></div>
          {item.evidence ? <p className={styles.meta}>{item.evidence}</p> : null}
          {item.justification ? <p className={styles.meta}>{item.justification}</p> : null}
          {item.assumption ? <p className={styles.meta}>{item.assumption}</p> : null}
          {item.note ? <p className={styles.meta}>{item.note}</p> : null}
        </div>
      ))}
      {decisions.finding ? <p className={styles.meta}>{decisions.finding}</p> : null}
      <div className={styles.actions}>
        {decisions.status === "rejected"
          ? <button className={styles.tool} type="button" onClick={() => update("restore")}>{decisions.operations.some((item) => item.evidence) ? "Restore decisions" : "Restore growth"}</button>
          : <button className={styles.tool} type="button" onClick={() => update("reject")}>{decisions.operations.some((item) => item.evidence) ? "Reject decisions" : "Reject growth"}</button>}
      </div>
    </>
  );
}

function ProgramReference({ room }: { room: CompositionBrief["rooms"][number] | null }) {
  if (!room) return <p className={styles.meta}>The approved program is not loaded.</p>;
  return (
    <>
      <h2 className={styles.label}>Program reference · {room.name}</h2>
      <p className={styles.meta}>{room.access || "Access not approved"} · {room.contexts.join(", ") || "No typology context"}</p>
      <p className={styles.meta}>{room.operations}</p>
      <div className={styles.row}><span>Approved area</span><span>{room.approvedArea ? `${room.approvedArea.min}–${room.approvedArea.max} sf` : "Missing"}</span></div>
      <div className={styles.row}><span>Code area</span><span>{room.codeArea ? `${room.codeArea.min}–${room.codeArea.max} sf` : "Missing"}</span></div>
      <div className={styles.row}><span>Stored area</span><span>{room.storedArea ? `${room.storedArea.min}–${room.storedArea.max} sf` : "Missing"}</span></div>
      <p className={styles.meta}>{room.areasDisagree ? "The two source ranges differ. " : ""}The approved area is a benchmark. It does not size the geometry.</p>
      <p className={styles.meta}>{room.criteria.map((item) => `${item.criterionId} ${item.value}/${item.weight}`).join(" · ") || "No criteria"}</p>
    </>
  );
}

function ScopeReadout({ scope, roomName }: { scope: WorkingScope | null; roomName: string }) {
  if (!scope) return <p className={styles.meta}>Reading the working scope.</p>;
  const start = scope.rooms.find((item) => item.id === scope.chunk.startingRoomId);
  const others = scope.rooms.filter((item) => item.id !== scope.chunk.startingRoomId);
  const floor = scope.groundFloor;
  return (
    <>
      <p className={styles.meta}>Scope {scope.chunk.name}. Started from {start?.name ?? scope.chunk.startingRoomId}. Zones {scope.chunk.zoneIds.join(", ")}. {scope.chunk.occupancyIds.length} clusters.</p>
      <p className={styles.meta}>{roomName ? `Selected room ${roomName}. The scope is not that room.` : "No program room is selected. The scope is not a room."}</p>
      {others.length > 0 ? <p className={styles.meta}>Also {others.map((item) => item.name).join(", ")}.</p> : null}
      <p className={styles.meta}>{floor ? `${floor.areaSf.toLocaleString("en-US")} sf shared ground floor across the zoning footprint. This scope references that slab.` : "The ground floor draft stays a building element."} Room areas stay benchmarks.</p>
    </>
  );
}

function RoomReading({ roomId, saved }: { roomId: string; saved: SavedRoom | undefined }) {
  if (!saved) return <p className={styles.meta}>Intended location: not recorded.</p>;
  return (
    <>
      <p className={styles.meta}>Intended location for {roomId}, read only.</p>
      <p className={styles.meta}>Zones {saved.zoneIds.join(", ") || "none"}</p>
      <p className={styles.meta}>Occupancies {saved.occupancyIds.join(", ") || "none"}</p>
      <p className={styles.meta}>{saved.boundary ? `Boundary ${saved.boundary.points.length} corners` : "No boundary"}</p>
    </>
  );
}
