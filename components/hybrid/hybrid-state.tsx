"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { CatalogEntry } from "@/lib/skill4/catalog";
import { connectionsFromCatalog, tilesFromCatalog } from "@/lib/skill4/catalog";
import { catalogServerSnapshot, readCatalog, subscribeCatalog } from "@/lib/skill4/catalog-store";
import type { FaceId, Skill4ModuleRecord } from "@/lib/skill4/contract";
import {
  adjacencyMarker,
  assignGeneratedHybridField,
  connectionBlocked,
  connectionInputSignature,
  reconcileConnections,
  syncConnectionInputs,
  type TileConnection,
} from "@/lib/skill4/connections";
import { generateCandidateField } from "@/lib/skill4/candidate-field";
import { layoutTiles, type AssemblyArrangement, type AssemblyCount, type MirrorAxis } from "@/lib/skill4/assembly-layout";
import { hybridFaceTargets } from "@/lib/skill4/hybrid-attachment";
import { loadSkill4Handoff } from "@/lib/skill4/handoff-client";
import { HYBRID_GAP, loadModuleMap, resolveTileModule, tileStep, type TileInstance } from "@/lib/skill4/tiles";
import { liftConnectedToGround, meshAttachment, orientTiles, placedBoundsMinY } from "@/lib/skill4/tile-orientation";
import { loadSyntheticTestRecords, SKILL4_SYNTHETIC_KEY } from "@/lib/skill4/synthetic-modules";
import type { ModuleHandoff } from "@/lib/skill4/adapt";
import type { IsoMesh } from "@/lib/scan/isomesh";
import { HYBRID_GENERATOR_SETTINGS } from "@/lib/skill4/hybrid-generator";
import { revealHybridField } from "@/lib/skill4/generated-hybrid-field";
import type { CompatibleFacePair } from "@/lib/skill4/face-pair";

type HybridStateValue = {
  loaded: ReadonlyMap<string, ModuleHandoff>;
  skillModules: ReadonlyMap<string, ModuleHandoff>;
  tiles: TileInstance[];
  connections: TileConnection[];
  selectedId: string;
  selectedConnectionId: string | null;
  canvasSelection: string | null;
  setSelectedId: (id: string) => void;
  setCanvasSelection: (id: string | null) => void;
  selectConnection: (id: string) => void;
  chooseArchetype: (instanceId: string, archetypeId: string) => void;
  chooseFace: (connectionId: string, side: "faceA" | "faceB", face: FaceId) => void;
  /** Ranked Skill 6 face pairs for each connection, highest contact area first. */
  facePairs: Readonly<Record<string, readonly CompatibleFacePair[]>>;
  generateInputs: (connectionId: string) => string | null;
  generateHybridFieldForConnection: (connectionId: string, replay?: boolean) => string | null;
  focusConnection: (id: string) => void;
  count: AssemblyCount;
  arrangement: AssemblyArrangement;
  setLayout: (count: AssemblyCount, arrangement: AssemblyArrangement) => void;
  rotateSelected: () => void;
  mirrorSelected: (axis: MirrorAxis) => void;
  translateSelected: (x: number, z: number) => void;
  selectMock: (connectionId: string, mockId: string) => void;
  /** Transient network preview. Null means draw the stored final mesh. */
  growth: { connectionId: string; candidateId: string; mesh: IsoMesh; opacity: number } | null;
  /** Selected hybrid's section stack while that hybrid is being revealed. */
  sectionPlay: { connectionId: string; candidateId: string; rings: { x: number; y: number; z: number }[][]; shown: number } | null;
  restoreAssembly: (entry: CatalogEntry) => void;
  catalogNotice: string | null;
  syntheticMode: boolean;
  syntheticPending: boolean;
  syntheticError: string | null;
  toggleSyntheticTest: () => void;
  ensureArchetypes: (ids: readonly string[]) => void;
  cluster: boolean;
  loadCluster: (tiles: TileInstance[], connections: TileConnection[]) => void;
};

function freshBoard() {
  const tiles = layoutTiles(2, "grid").map((tile) => ({
    ...tile,
    archetypeId: "",
    moduleId: "",
  }));
  return {
    tiles,
    connections: [] as TileConnection[],
    count: 2 as AssemblyCount,
    arrangement: "grid" as AssemblyArrangement,
  };
}

/** New connections stay unselected. Restored and user-chosen hybrids keep their id. */
function openConnections(
  previous: readonly TileConnection[],
  tiles: readonly TileInstance[],
  loaded: ReadonlyMap<string, ModuleHandoff>,
  count: AssemblyCount,
  arrangement: AssemblyArrangement,
  adjacencySource: readonly TileInstance[] = tiles,
) {
  const adjacency = layoutAdjacency(count, arrangement, adjacencySource).filter((tile) => tile.archetypeId);
  return reconcileConnections(previous, tiles, loaded, adjacency).map((connection) => {
    const prior = previous.find((item) => item.id === connection.id);
    if (prior?.selectedMockId) return connection;
    return { ...connection, selectedMockId: "" };
  });
}

/** Layout neighbors, before face orientation moves the registration boxes. */
function layoutAdjacency(count: AssemblyCount, arrangement: AssemblyArrangement, tiles: readonly TileInstance[]) {
  return layoutTiles(count, arrangement, tiles).map((tile) => ({
    ...tile,
    rotationQuarter: 0 as const,
    mirror: null,
    rotation: undefined,
  }));
}

function settle(
  tiles: TileInstance[],
  connections: TileConnection[],
  count: AssemblyCount,
  arrangement: AssemblyArrangement,
  loaded: ReadonlyMap<string, ModuleHandoff>,
  focusConnectionId?: string,
  preserveSlots = false,
) {
  const source = preserveSlots ? tiles : layoutTiles(count, arrangement, tiles);
  const slots = source.map((tile) => {
    const prior = tiles.find((item) => item.instanceId === tile.instanceId);
    return {
      ...tile,
      moduleId: prior?.moduleId || tile.moduleId,
      manualQuarter: prior?.manualQuarter ?? 0,
      manualMirror: prior?.manualMirror ?? null,
    };
  });
  if (preserveSlots) {
    const lifted = liftConnectedToGround(slots, connections, (tile) => {
      const handoff = resolveTileModule(tile.archetypeId, loaded);
      const positions = handoff.status === "ready" ? handoff.geometry?.positions : undefined;
      return placedBoundsMinY({ ...tile, moduleId: tile.moduleId || handoff.moduleId }, positions);
    }).map((tile) => ({
      ...tile,
      moduleId: tile.moduleId || resolveTileModule(tile.archetypeId, loaded).moduleId,
    }));
    return {
      tiles: lifted,
      connections: connections.map((connection) => ({
        ...syncConnectionInputs(connection, connectionInputSignature(connection, lifted, loaded)),
        orientation: "ready" as const,
      })),
    };
  }
  const oriented = orientTiles(slots, connections, focusConnectionId, (tileId, face) => {
    const tile = slots.find((item) => item.instanceId === tileId);
    if (!tile) return null;
    const handoff = resolveTileModule(tile.archetypeId, loaded);
    if (handoff.status !== "ready" || !handoff.geometry) return null;
    return meshAttachment(handoff.geometry.positions, handoff.faces[face]);
  }, (connection) => connectionSpan(connection, slots, loaded));
  const nextTiles = liftConnectedToGround(oriented.tiles, connections, (tile) => {
    const handoff = resolveTileModule(tile.archetypeId, loaded);
    const positions = handoff.status === "ready" ? handoff.geometry?.positions : undefined;
    return placedBoundsMinY({ ...tile, moduleId: tile.moduleId || handoff.moduleId }, positions);
  }).map((tile) => ({
    ...tile,
    moduleId: tile.moduleId || resolveTileModule(tile.archetypeId, loaded).moduleId,
  }));
  const nextConnections = openConnections(connections, nextTiles, loaded, count, arrangement, slots);
  return {
    tiles: nextTiles,
    connections: nextConnections.map((connection) => ({
      ...connection,
      orientation: oriented.unresolved.has(connection.id) ? "unresolved" as const : "ready" as const,
    })),
  };
}

type AssemblyBoard = {
  tiles: TileInstance[];
  connections: TileConnection[];
  count: AssemblyCount;
  arrangement: AssemblyArrangement;
  /** A generated cluster keeps its own tiles. The manual grid layout stays untouched. */
  cluster?: boolean;
};

function connectionSpan(connection: TileConnection, slots: readonly TileInstance[], loaded: ReadonlyMap<string, ModuleHandoff>) {
  const selected = connection.generatedHybridField?.candidates.find((item) => item.candidateId === connection.selectedMockId);
  const mesh = selected?.status === "ready" ? selected.geometry : null;
  const tileA = slots.find((tile) => tile.instanceId === connection.tileAId);
  const tileB = slots.find((tile) => tile.instanceId === connection.tileBId);
  if (!mesh || !tileA || !tileB) return HYBRID_GAP;
  const moduleA = resolveTileModule(tileA.archetypeId, loaded);
  const moduleB = resolveTileModule(tileB.archetypeId, loaded);
  if (moduleA.status !== "ready" || moduleB.status !== "ready" || !moduleA.geometry || !moduleB.geometry) return HYBRID_GAP;
  return hybridFaceTargets(mesh, moduleA.geometry, moduleA.faces[connection.faceA], moduleB.geometry, moduleB.faces[connection.faceB]) ?? HYBRID_GAP;
}

const HybridContext = createContext<HybridStateValue | null>(null);

export function HybridState({ children, syntheticStorage = true }: { children: ReactNode; syntheticStorage?: boolean }) {
  const [records, setRecords] = useState<Skill4ModuleRecord[]>([]);
  const requested = useRef(new Set<string>());
  const provisional = useMemo(() => loadModuleMap(records), [records]);
  const [synthetic, setSynthetic] = useState<ReadonlyMap<string, ModuleHandoff> | null>(null);
  const [syntheticMode, setSyntheticMode] = useState(false);
  const [syntheticPending, setSyntheticPending] = useState(false);
  const [syntheticError, setSyntheticError] = useState<string | null>(null);
  const loaded = syntheticMode && synthetic ? synthetic : provisional;
  const [board, setBoard] = useState<AssemblyBoard>(() => freshBoard());
  useEffect(() => {
    if (!syntheticStorage || window.localStorage.getItem(SKILL4_SYNTHETIC_KEY) !== "1") return;
    let cancel = false;
    setSyntheticPending(true);
    void loadSyntheticTestRecords().then((next) => {
      if (cancel) return;
      const map = loadModuleMap(next);
      setSynthetic(map);
      setSyntheticMode(true);
      setBoard(freshBoard());
      setSyntheticPending(false);
    }).catch(() => {
      if (cancel) return;
      setSyntheticError("Synthetic test modules could not be built.");
      setSyntheticPending(false);
    });
    return () => {
      cancel = true;
    };
  }, [syntheticStorage]);
  const catalogEntries = useSyncExternalStore(subscribeCatalog, readCatalog, catalogServerSnapshot);
  const queuedRecords = useRef<Skill4ModuleRecord[]>([]);
  const flushRecords = useRef(0);
  useEffect(() => () => window.clearTimeout(flushRecords.current), []);
  const ensureArchetypes = useCallback((ids: readonly string[]) => {
    for (const archetypeId of ids) {
      if (!archetypeId || requested.current.has(archetypeId)) continue;
      requested.current.add(archetypeId);
      void loadSkill4Handoff(archetypeId)
        .then((record) => {
          if (!record?.geometry || record.archetypeId !== archetypeId) {
            requested.current.delete(archetypeId);
            return;
          }
          queuedRecords.current.push(record);
          window.clearTimeout(flushRecords.current);
          flushRecords.current = window.setTimeout(() => {
            const incoming = queuedRecords.current;
            queuedRecords.current = [];
            setRecords((current) => {
              const next = [...current];
              for (const item of incoming) {
                if (!next.some((existing) => existing.archetypeId === item.archetypeId)) next.push(item);
              }
              return next.length === current.length ? current : next;
            });
          }, 40);
        })
        .catch(() => {
          requested.current.delete(archetypeId);
        });
    }
  }, []);
  const archetypeKey = [...new Set([
    ...board.tiles.map((tile) => tile.archetypeId),
    ...catalogEntries.flatMap((entry) => entry.tiles.map((tile) => tile.archetypeId)),
  ])].filter(Boolean).sort().join("|");
  useEffect(() => {
    ensureArchetypes(archetypeKey.split("|").filter(Boolean));
  }, [archetypeKey, ensureArchetypes]);
  useEffect(() => {
    if (syntheticMode) return;
    setBoard((current) => {
      let changed = false;
      const tiles = current.tiles.map((tile) => {
        const handoff = provisional.get(tile.archetypeId);
        if (!handoff?.geometry || tile.moduleId === handoff.moduleId) return tile;
        changed = true;
        return { ...tile, moduleId: handoff.moduleId };
      });
      if (!changed) return current;
      if (current.cluster) {
        const connections = current.connections.map((connection) => syncConnectionInputs(connection, connectionInputSignature(connection, tiles, provisional)));
        return { ...current, tiles, connections };
      }
      return { ...current, tiles, connections: openConnections(current.connections, tiles, provisional, current.count, current.arrangement) };
    });
  }, [provisional, syntheticMode]);

  const [selectedId, setSelectedId] = useState("A");
  const [canvasSelection, setCanvasSelection] = useState<string | null>(null);
  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);
  const [facePairs, setFacePairs] = useState<Record<string, CompatibleFacePair[]>>({});
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const boardRef = useRef(board);
  boardRef.current = board;
  const [growth, setGrowth] = useState<HybridStateValue["growth"]>(null);
  const [sectionPlay, setSectionPlay] = useState<HybridStateValue["sectionPlay"]>(null);
  const playback = useRef(0);
  const generationTokens = useRef(new Map<string, number>());

  const chooseArchetype = (instanceId: string, archetypeId: string) => {
    const handoff = resolveTileModule(archetypeId, loaded);
    setBoard((current) => {
      const tiles = current.tiles.map((tile) =>
        tile.instanceId === instanceId ? { ...tile, archetypeId, moduleId: handoff.moduleId } : tile,
      );
      const opened = openConnections(current.connections, tiles, loaded, current.count, current.arrangement);
      const connections = opened.map((connection) => (
        connection.tileAId === instanceId || connection.tileBId === instanceId
          ? { ...connection, faceSelection: "suggested" as const }
          : connection
      ));
      return { ...current, tiles, connections };
    });
    setSelectedId(instanceId);
  };

  const facePairKey = board.connections.map((connection) => {
    const tileA = board.tiles.find((tile) => tile.instanceId === connection.tileAId);
    const tileB = board.tiles.find((tile) => tile.instanceId === connection.tileBId);
    return `${connection.id}:${tileA?.archetypeId ?? ""}:${tileB?.archetypeId ?? ""}`;
  }).join("|");
  useEffect(() => {
    const currentBoard = boardRef.current;
    const requests = currentBoard.connections.flatMap((connection) => {
      const tileA = currentBoard.tiles.find((tile) => tile.instanceId === connection.tileAId);
      const tileB = currentBoard.tiles.find((tile) => tile.instanceId === connection.tileBId);
      if (!tileA?.archetypeId || !tileB?.archetypeId) return [];
      return [{ id: connection.id, a: tileA.archetypeId, b: tileB.archetypeId }];
    });
    if (requests.length === 0) {
      setFacePairs({});
      return;
    }
    let cancel = false;
    void Promise.all(requests.map(async (request) => {
      const response = await fetch(`/api/skill4/face-pair?a=${encodeURIComponent(request.a)}&b=${encodeURIComponent(request.b)}`);
      if (!response.ok) return { ...request, pairs: [] as CompatibleFacePair[] };
      const body = await response.json() as { pairs?: CompatibleFacePair[] };
      return { ...request, pairs: body.pairs ?? [] };
    })).then((results) => {
      if (cancel) return;
      setFacePairs(Object.fromEntries(results.map((item) => [item.id, item.pairs])));
      setBoard((current) => {
        let changed = false;
        const connections = current.connections.map((connection) => {
          const found = results.find((item) => item.id === connection.id);
          const best = found?.pairs[0];
          if (!found || !best || connection.faceSelection === "user") return connection;
          const tileA = current.tiles.find((tile) => tile.instanceId === connection.tileAId);
          const tileB = current.tiles.find((tile) => tile.instanceId === connection.tileBId);
          if (!tileA || !tileB || tileA.archetypeId !== found.a || tileB.archetypeId !== found.b) return connection;
          if (connection.faceA === best.faceA && connection.faceB === best.faceB) return connection;
          changed = true;
          return { ...connection, faceA: best.faceA, faceB: best.faceB };
        });
        if (!changed) return current;
        return { ...current, ...settle(current.tiles, connections, current.count, current.arrangement, loadedRef.current, undefined, current.cluster) };
      });
    }).catch(() => {
      if (!cancel) setFacePairs({});
    });
    return () => {
      cancel = true;
    };
  }, [facePairKey]);

  const chooseFace = (connectionId: string, side: "faceA" | "faceB", face: FaceId) => {
    setSelectedConnectionId(connectionId);
    setBoard((current) => {
      const connections = current.connections.map((connection) => (
        connection.id === connectionId ? { ...connection, [side]: face, faceSelection: "user" as const } : connection
      ));
      return { ...current, ...settle(current.tiles, connections, current.count, current.arrangement, loaded, connectionId, current.cluster) };
    });
  };

  const generateInputs = (connectionId: string) => {
    const connection = board.connections.find((item) => item.id === connectionId);
    if (!connection) return "The connection is no longer adjacent.";
    const tileA = board.tiles.find((tile) => tile.instanceId === connection.tileAId);
    const tileB = board.tiles.find((tile) => tile.instanceId === connection.tileBId);
    if (!tileA || !tileB) return "The connection tiles are missing.";
    const result = generateCandidateField({
      signature: connection.signature,
      faceA: connection.faceA,
      faceB: connection.faceB,
      moduleA: resolveTileModule(tileA.archetypeId, loaded),
      moduleB: resolveTileModule(tileB.archetypeId, loaded),
    });
    if (!result.ok) return result.reason;
    setBoard((current) => ({
      ...current,
      connections: current.connections.map((item) =>
        item.id === connectionId ? { ...item, candidateField: result.field, inputsChanged: false } : item,
      ),
    }));
    return null;
  };

  const playGrowth = (connectionId: string, candidateId: string, frames: IsoMesh[], hold: number) => {
    const token = playback.current + 1;
    playback.current = token;
    if (frames.length === 0) {
      setGrowth(null);
      return;
    }
    let index = 0;
    const step = () => {
      if (playback.current !== token) return;
      if (index >= frames.length) {
        setGrowth(null);
        return;
      }
      setGrowth({
        connectionId,
        candidateId,
        mesh: frames[index],
        opacity: 0.38 + (index / frames.length) * 0.5,
      });
      index += 1;
      window.setTimeout(step, hold);
    };
    step();
  };

  const generateHybridFieldForConnection = (connectionId: string, replay = false) => {
    const found = board.connections.find((item) => item.id === connectionId);
    if (!found) return "The connection is no longer adjacent.";
    let connection = found;
    if (!connection.candidateField || connection.candidateField.signature !== connection.signature) {
      const tileA = board.tiles.find((tile) => tile.instanceId === connection.tileAId);
      const tileB = board.tiles.find((tile) => tile.instanceId === connection.tileBId);
      if (!tileA || !tileB) return "The connection tiles are missing.";
      const inputs = generateCandidateField({
        signature: connection.signature,
        faceA: connection.faceA,
        faceB: connection.faceB,
        moduleA: resolveTileModule(tileA.archetypeId, loaded),
        moduleB: resolveTileModule(tileB.archetypeId, loaded),
      });
      if (!inputs.ok) return inputs.reason;
      connection = { ...connection, candidateField: inputs.field, inputsChanged: false };
    }
    const expected = connection.candidateField?.candidates.length ?? 0;
    const finished = connection.generatedHybridField?.connectionSignature === connection.signature
      && connection.generatedHybridField.candidates.length >= expected
      && expected > 0
      ? connection.generatedHybridField
      : null;
    if (finished && !replay) {
      const seated = assignGeneratedHybridField(connection, finished);
      const chosen = seated.generatedHybridField?.candidates.find((item) => item.candidateId === seated.selectedMockId);
      if (chosen?.growth?.length) playGrowth(connectionId, chosen.candidateId, chosen.growth, 280);
      setBoard((current) => {
        const connections = current.connections.map((item) => (
          item.id === connectionId ? assignGeneratedHybridField(item, finished) : item
        ));
        return { ...current, ...settle(current.tiles, connections, current.count, current.arrangement, loaded, connectionId, current.cluster) };
      });
      return null;
    }
    const tileA = board.tiles.find((tile) => tile.instanceId === connection.tileAId);
    const tileB = board.tiles.find((tile) => tile.instanceId === connection.tileBId);
    if (!tileA || !tileB || !connection.candidateField) return "The connection tiles are missing.";
    const moduleA = resolveTileModule(tileA.archetypeId, loaded);
    const moduleB = resolveTileModule(tileB.archetypeId, loaded);
    if (moduleA.status !== "ready" || moduleB.status !== "ready") return "Geometry is unavailable for this connection.";
    const token = (generationTokens.current.get(connectionId) ?? 0) + 1;
    generationTokens.current.set(connectionId, token);
    const live = () => generationTokens.current.get(connectionId) === token;
    const watchId = connection.selectedMockId || "H13";
    setSectionPlay(null);
    setBoard((current) => ({
      ...current,
      connections: current.connections.map((item) => (
        item.id === connectionId ? {
          ...item,
          candidateField: connection.candidateField,
          inputsChanged: false,
          generatedHybridField: null,
          generationStatus: "generating" as const,
        } : item
      )),
    }));
    void revealHybridField({
      moduleA,
      moduleB,
      faceA: connection.faceA,
      faceB: connection.faceB,
      candidateField: connection.candidateField,
      settings: HYBRID_GENERATOR_SETTINGS,
    }, async (field) => {
      if (!live()) return;
      const expected = connection.candidateField?.candidates.length ?? field.candidates.length;
      setBoard((current) => {
        let seat = false;
        const connections = current.connections.map((item) => {
          if (item.id !== connectionId) return item;
          const withInputs = connection.candidateField ? { ...item, candidateField: connection.candidateField, inputsChanged: false } : item;
          const assigned = assignGeneratedHybridField(withInputs, field);
          const publishing = field.candidates.length < expected;
          const next = publishing ? { ...assigned, generationStatus: "generating" as const } : assigned;
          const chosen = next.generatedHybridField?.candidates.find((candidate) => candidate.candidateId === next.selectedMockId);
          const previous = item.generatedHybridField?.candidates.find((candidate) => candidate.candidateId === item.selectedMockId);
          if (!publishing && chosen?.status === "ready" && chosen.geometry && (next.selectedMockId !== item.selectedMockId || chosen.geometry !== previous?.geometry)) {
            seat = true;
          }
          return next;
        });
        if (!seat) return { ...current, connections };
        return { ...current, ...settle(current.tiles, connections, current.count, current.arrangement, loaded, connectionId, current.cluster) };
      });
    }, () => !live(), async (candidateId, rings, shown) => {
      if (!live()) return;
      setSectionPlay({ connectionId, candidateId, rings, shown });
    }, watchId).then(() => {
      if (!live()) return;
      setSectionPlay(null);
      setGrowth((current) => (current?.connectionId === connectionId ? null : current));
    });
    return "Sensing";
  };

  const setLayout = (count: AssemblyCount, arrangement: AssemblyArrangement) => {
    setBoard((current) => {
      const prior = new Set(current.tiles.map((tile) => tile.instanceId));
      const tiles = layoutTiles(count, arrangement, current.tiles).map((tile) => {
        const previous = current.tiles.find((item) => item.instanceId === tile.instanceId);
        if (!prior.has(tile.instanceId)) {
          return { ...tile, archetypeId: "", moduleId: "", manualQuarter: 0 as const, manualMirror: null };
        }
        return {
          ...tile,
          moduleId: tile.moduleId || (tile.archetypeId ? resolveTileModule(tile.archetypeId, loaded).moduleId : ""),
          manualQuarter: previous?.manualQuarter ?? 0,
          manualMirror: previous?.manualMirror ?? null,
        };
      });
      const connections = openConnections(current.connections, tiles, loaded, count, arrangement);
      return { ...settle(tiles, connections, count, arrangement, loaded), count, arrangement };
    });
  };

  const poseTiles = (change: (tile: TileInstance) => TileInstance) => {
    setBoard((current) => {
      const tiles = current.tiles.map((tile) => (tile.instanceId === selectedId ? change(tile) : tile));
      return { ...current, tiles, connections: openConnections(current.connections, tiles, loaded, current.count, current.arrangement) };
    });
  };

  const rotateSelected = () => {
    setBoard((current) => {
      const anchor = [...current.tiles].sort((a, b) => (a.instanceId < b.instanceId ? -1 : 1))[0]?.instanceId;
      const bump = new Set([selectedId]);
      if (anchor && anchor !== selectedId) bump.add(anchor);
      const tiles = current.tiles.map((tile) => {
        if (!bump.has(tile.instanceId)) return tile;
        const manualQuarter = ((tile.manualQuarter ?? 0) + 1) % 4 as 0 | 1 | 2 | 3;
        return { ...tile, manualQuarter };
      });
      return { ...current, ...settle(tiles, current.connections, current.count, current.arrangement, loaded, undefined, current.cluster) };
    });
  };

  const mirrorSelected = (axis: MirrorAxis) => {
    setBoard((current) => {
      const tiles = current.tiles.map((tile) => {
        if (tile.instanceId !== selectedId) return tile;
        const manualMirror = (tile.manualMirror ?? null) === axis ? null : axis;
        return { ...tile, manualMirror };
      });
      return { ...current, ...settle(tiles, current.connections, current.count, current.arrangement, loaded, undefined, current.cluster) };
    });
  };

  const translateSelected = (x: number, z: number) => {
    const step = tileStep();
    poseTiles((tile) => ({ ...tile, transform: { ...tile.transform, x: tile.transform.x + x * step, z: tile.transform.z + z * step } }));
  };

  const selectMock = (connectionId: string, mockId: string) => {
    setSelectedConnectionId(connectionId);
    const found = board.connections.find((item) => item.id === connectionId);
    const candidate = found?.generatedHybridField?.candidates.find((item) => item.candidateId === mockId);
    if (candidate?.growth?.length) playGrowth(connectionId, mockId, candidate.growth, 280);
    else setGrowth(null);
    setBoard((current) => {
      const connections = current.connections.map((connection) =>
        connection.id === connectionId ? { ...connection, selectedMockId: mockId } : connection,
      );
      return { ...current, ...settle(current.tiles, connections, current.count, current.arrangement, loaded, connectionId, current.cluster) };
    });
  };

  const focusConnection = (id: string) => {
    setSelectedConnectionId(id);
  };

  const toggleSyntheticTest = () => {
    if (syntheticPending) return;
    if (syntheticMode) {
      window.localStorage.setItem(SKILL4_SYNTHETIC_KEY, "0");
      setSyntheticMode(false);
      setSyntheticError(null);
      setBoard(freshBoard());
      return;
    }
    setSyntheticPending(true);
    setSyntheticError(null);
    void loadSyntheticTestRecords().then((next) => {
      const map = loadModuleMap(next);
      setSynthetic(map);
      setSyntheticMode(true);
      setBoard(freshBoard());
      window.localStorage.setItem(SKILL4_SYNTHETIC_KEY, "1");
      setSyntheticPending(false);
    }).catch(() => {
      setSyntheticError("Synthetic test modules could not be built.");
      setSyntheticPending(false);
    });
  };

  const loadCluster = (tiles: TileInstance[], connections: TileConnection[]) => {
    ensureArchetypes(tiles.map((tile) => tile.archetypeId));
    setBoard((current) => ({
      ...settle(tiles, connections, current.count, current.arrangement, loaded, undefined, true),
      count: current.count,
      arrangement: current.arrangement,
      cluster: true,
    }));
    setSelectedId(tiles[0]?.instanceId ?? "A");
    setCanvasSelection(tiles[0]?.instanceId ?? null);
    setSelectedConnectionId(connections[0]?.id ?? null);
    setCatalogNotice(null);
  };

  const restoreAssembly = (entry: CatalogEntry) => {
    const tiles = tilesFromCatalog(entry);
    const connections = connectionsFromCatalog(entry, tiles, loaded);
    setBoard({
      tiles,
      connections,
      count: entry.count,
      arrangement: entry.arrangement,
    });
    setSelectedId(tiles[0]?.instanceId ?? "A");
    setSelectedConnectionId(connections[0]?.id ?? null);
    setCatalogNotice(connections.some((connection) => connection.catalogHybrid === "missing") ? "SAVED_HYBRID_MISSING" : null);
  };

  return (
    <HybridContext.Provider
      value={{
        loaded,
        skillModules: provisional,
        tiles: board.tiles,
        connections: board.connections,
        selectedId,
        selectedConnectionId,
        canvasSelection,
        setSelectedId,
        setCanvasSelection,
        selectConnection: setSelectedConnectionId,
        chooseArchetype,
        chooseFace,
        facePairs,
        generateInputs,
        generateHybridFieldForConnection,
        focusConnection,
        count: board.count,
        arrangement: board.arrangement,
        setLayout,
        rotateSelected,
        mirrorSelected,
        translateSelected,
        selectMock,
        growth,
        sectionPlay,
        restoreAssembly,
        catalogNotice,
        syntheticMode,
        syntheticPending,
        syntheticError,
        toggleSyntheticTest,
        ensureArchetypes,
        cluster: board.cluster === true,
        loadCluster,
      }}
    >
      {children}
    </HybridContext.Provider>
  );
}

export function useHybrid() {
  const value = useContext(HybridContext);
  if (!value) throw new Error("Hybrid views must render inside HybridState");
  return value;
}

/** Overview films reuse a hybrid drawing outside the lab provider. */
export function useHybridOptional() {
  return useContext(HybridContext);
}

export function useConnectionMarker(connection: TileConnection | undefined) {
  const { tiles } = useHybrid();
  if (!connection) return null;
  return adjacencyMarker(tiles, connection);
}

export function useConnectionBlocked(connection: TileConnection) {
  const { tiles, loaded } = useHybrid();
  return connectionBlocked(connection, tiles, loaded);
}
