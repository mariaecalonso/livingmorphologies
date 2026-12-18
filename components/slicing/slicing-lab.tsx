"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { viewCaption, type BuildingView } from "@/lib/presentation/building-orientation";
import { isChunkSlicingSource, resolveSlicingSource, type SlicingSource } from "@/lib/slicing/chunk-model-source";
import { cuttingFrame } from "@/lib/slicing/plane";
import { contoursFromSlice, type EvaluatedSlice, type EvaluatedSliceSummary } from "@/lib/slicing/evaluated-slice";
import type { Contour, SlicePlaneRecord, SliceScope, SliceType, Vec3 } from "@/lib/slicing/types";
import { ChunkPicker, type ChunkHover } from "./chunk-picker";
import { SliceDrawing } from "./slice-drawing";
import styles from "./slicing-lab.module.css";
import { SlicingViewport, type ViewMesh } from "./slicing-viewport";

type Session = {
  sourceKind: "preview";
  sourceRevision: string;
  assemblyId: string;
  units: "foot";
  axes: { x: "east"; y: "up"; z: "north" };
  finalEnclosedModelRevisionId: null;
  notice: string;
  bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
  anchor: Vec3;
  elements: { id: string; zoneId: string; programLabel: string }[];
  rooms: { roomId: string; name: string; zoneIds: string[] }[];
  roomSubjects: Record<string, string[]>;
  catalogue: EvaluatedSliceSummary[];
};

type Evaluation = {
  sourceRevision: string;
  finalEnclosedModelRevisionId: null;
  plane: SlicePlaneRecord;
  counts: {
    closedLoops: number;
    holes: number;
    openChains: number;
    subjectContours: number;
    contextContours: number;
    subjectElements: number;
    contextElements: number;
  };
  membership: { id: string; role: "subject" | "context" }[];
  contours: Contour[];
  requestKey: string;
  scopeKey: string;
};

const MAGIC = 0x534c4d31;

function align(cursor: number) {
  return (cursor + 3) & ~3;
}

function unpackMeshes(buffer: ArrayBuffer): ViewMesh[] {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC) throw new Error("The preview mesh pack is not a slicing mesh.");
  const count = view.getUint32(4, true);
  const bytes = new Uint8Array(buffer);
  const parts: ViewMesh[] = [];
  let cursor = 8;
  for (let index = 0; index < count; index += 1) {
    const idLength = view.getUint16(cursor, true);
    cursor += 2;
    const id = new TextDecoder().decode(bytes.subarray(cursor, cursor + idLength));
    cursor = align(cursor + idLength);
    const vertices = view.getUint32(cursor, true);
    cursor += 4;
    const positions = new Float32Array(buffer, cursor, vertices * 3);
    cursor = align(cursor + vertices * 12);
    const indexCount = view.getUint32(cursor, true);
    cursor += 4;
    const indices = new Uint32Array(buffer, cursor, indexCount);
    cursor += indexCount * 4;
    parts.push({ id, positions, indices });
  }
  return parts;
}

function chunkLabel(program: string, id: string) {
  return `${program.replaceAll("-", " ")} · ${id}`;
}

function keepSliceName(current: string, type: SliceType) {
  if (current !== "Level" && current !== "Section") return current;
  return type === "horizontal" ? "Level" : "Section";
}

function scopeKeyOf(scope: SliceScope, roomId: string, elementIds: string[], chunkCut: boolean) {
  return `${scope}|${roomId}|${[...elementIds].sort().join(",")}|${chunkCut}`;
}

function liveRoles(session: Session, scope: SliceScope, roomId: string, elementIds: string[]) {
  const roles = new Map<string, "subject" | "context">();
  if (scope === "selected-chunks") {
    const chosen = new Set(elementIds);
    for (const element of session.elements) roles.set(element.id, chosen.has(element.id) ? "subject" : "context");
    return roles;
  }
  if (scope === "room-program") {
    const subjects = new Set(session.roomSubjects?.[roomId] ?? []);
    for (const element of session.elements) roles.set(element.id, subjects.has(element.id) ? "subject" : "context");
    return roles;
  }
  for (const element of session.elements) roles.set(element.id, "subject");
  return roles;
}

const previewPacks = new Map<string, Promise<{ session: Session; parts: ViewMesh[] }>>();

function loadSlicingPreview(model: SlicingSource) {
  const cached = previewPacks.get(model);
  if (cached) return cached;
  const query = isChunkSlicingSource(model) ? `?model=${encodeURIComponent(model)}` : "";
  const previewPack = (async () => {
    const [response, meshResponse] = await Promise.all([
      fetch(`/api/slicing/preview${query}`, { cache: "force-cache" }),
      fetch(`/api/slicing/mesh${query}`, { cache: "force-cache" }),
    ]);
    const body = await response.json() as Session & { error?: string };
    if (!response.ok) throw new Error(body.error || "The slicing preview could not be read.");
    if (!meshResponse.ok) {
      const failure = await meshResponse.json() as { error?: string };
      throw new Error(failure.error || "The meshes could not be loaded.");
    }
    return { session: body, parts: unpackMeshes(await meshResponse.arrayBuffer()) };
  })();
  previewPack.catch(() => { previewPacks.delete(model); });
  previewPacks.set(model, previewPack);
  return previewPack;
}

function cutRequest(input: { model: SlicingSource; scope: SliceScope; elementIds: string[]; roomId: string | null; type: SliceType; offsetFt: number; rotationY: number }) {
  const body = {
    scope: input.scope,
    elementIds: input.scope === "selected-chunks" ? input.elementIds : [],
    roomId: input.scope === "room-program" ? input.roomId : null,
    type: input.type,
    offsetFt: input.offsetFt,
    rotationY: input.type === "horizontal" ? 0 : input.rotationY,
  };
  return JSON.stringify(isChunkSlicingSource(input.model) ? { model: input.model, ...body } : body);
}

function SliceOptions({ name, onRename, onDelete }: { name: string; onRename: (name: string) => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(name);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { setDraft(name); }, [name]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  return (
    <div className={styles.menu} ref={root}>
      <button type="button" aria-label={`Options for ${name}`} aria-expanded={open} onClick={() => { setRenaming(false); setOpen((value) => !value); }}>···</button>
      {open ? (
        <div className={styles.menuList} role="menu">
          {renaming ? (
            <form onSubmit={(event) => { event.preventDefault(); onRename(draft); setOpen(false); setRenaming(false); }}>
              <input value={draft} aria-label="Rename slice" onChange={(event) => setDraft(event.target.value)} />
            </form>
          ) : (
            <>
              <button type="button" role="menuitem" onClick={() => setRenaming(true)}>Rename</button>
              <button type="button" role="menuitem" data-danger="true" onClick={() => { setOpen(false); onDelete(); }}>Delete</button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function SlicingLab({ simulation, initialModel }: { simulation?: { elementIds: string[] }; initialModel?: string } = {}) {
  const simulationKey = simulation?.elementIds.join(",") ?? "";
  const openedModel = resolveSlicingSource(initialModel);
  const openedChunk = isChunkSlicingSource(openedModel) ? openedModel : "a07";
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pickerCanvasRef = useRef<HTMLCanvasElement>(null);
  const pickerRef = useRef<ChunkPicker | null>(null);
  const meshRef = useRef<{ parts: ViewMesh[]; bounds: Session["bounds"] } | null>(null);
  const viewRef = useRef<SlicingViewport | null>(null);
  const [meshToken, setMeshToken] = useState(0);
  const [chunkHover, setChunkHover] = useState<ChunkHover>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [catalogue, setCatalogue] = useState<EvaluatedSliceSummary[]>([]);
  const [sourceModel, setSourceModel] = useState<SlicingSource>(openedChunk);
  const [status, setStatus] = useState(openedChunk === "a07" ? "Reading the smooth refined A07 assembly" : "Reading the chunk mesh");
  const [error, setError] = useState<string | null>(null);
  const [cutType, setCutType] = useState<SliceType>("horizontal");
  const [offsetFt, setOffsetFt] = useState(0);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [scope, setScope] = useState<SliceScope>("whole-building");
  const [roomId, setRoomId] = useState("public-lobby");
  const [roomOpen, setRoomOpen] = useState(false);
  const roomMenuRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [chunkCut, setChunkCut] = useState(false);
  const [showSubject, setShowSubject] = useState(true);
  const [showContext, setShowContext] = useState(false);
  const [keepNormalSide, setKeepNormalSide] = useState(false);
  const [solidFill, setSolidFill] = useState(true);
  const [fitToken, setFitToken] = useState(0);
  const [buildingView, setBuildingView] = useState<BuildingView>("perspective");
  const [followCut, setFollowCut] = useState(true);
  const [turn, setTurn] = useState<0 | 90>(0);
  const [name, setName] = useState("");
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [cutting, setCutting] = useState(true);
  const [chunkSpan, setChunkSpan] = useState<{ minY: number; maxY: number; station: number } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const evaluationRef = useRef<Evaluation | null>(null);
  const generationRef = useRef(0);
  const selectedRef = useRef(selected);
  const scopeRef = useRef(scope);
  const showSubjectRef = useRef(showSubject);
  const showContextRef = useRef(showContext);
  const heldKey = useRef<string | null>(null);
  const framedRef = useRef("");
  const scopeKeyRef = useRef("");
  const userCut = useRef(false);
  const [cutNonce, setCutNonce] = useState(0);
  selectedRef.current = selected;
  scopeRef.current = scope;
  showSubjectRef.current = showSubject;
  showContextRef.current = showContext;

  useEffect(() => {
    let live = true;
    void fetch("/api/slicing/evaluated-slices?summary=1", { cache: "force-cache" }).then(async (response) => {
      const body = await response.json() as { catalogue?: EvaluatedSliceSummary[] };
      if (!live || !Array.isArray(body.catalogue)) return;
      setCatalogue(body.catalogue);
    }).catch(() => {});
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const view = new SlicingViewport(canvas, (id) => {
      if (scopeRef.current !== "selected-chunks") setChunkCut(false);
      setScope("selected-chunks");
      setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
    });
    viewRef.current = view;
    return () => {
      view.dispose();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    userCut.current = Boolean(simulationKey);
  }, [sourceModel, simulationKey]);

  useEffect(() => {
    const next = resolveSlicingSource(initialModel);
    if (!isChunkSlicingSource(next)) return;
    setSourceModel(next);
    setStatus("Reading the chunk mesh");
    setError(null);
  }, [initialModel]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (followCut) view.alignToCut();
    else view.setPresentation(buildingView);
  }, [followCut, buildingView, cutType, rotationDeg, keepNormalSide]);

  useEffect(() => {
    if (scope !== "selected-chunks") return;
    const canvas = pickerCanvasRef.current;
    const mesh = meshRef.current;
    if (!canvas || !mesh) return;
    const programs = new Map((session?.elements ?? []).map((element) => [element.id, element.programLabel]));
    const picker = new ChunkPicker(canvas, mesh.parts, mesh.bounds, programs, (id) => {
      if (scopeRef.current !== "selected-chunks") setChunkCut(false);
      setScope("selected-chunks");
      setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
    }, setChunkHover);
    pickerRef.current = picker;
    picker.setSelected(new Set(selectedRef.current));
    return () => {
      picker.dispose();
      pickerRef.current = null;
      setChunkHover(null);
    };
  }, [scope, meshToken, session]);

  useEffect(() => {
    pickerRef.current?.setSelected(new Set(selected));
  }, [selected, scope, meshToken]);

  useEffect(() => {
    if (!roomOpen) return;
    const close = (event: PointerEvent) => {
      if (!roomMenuRef.current?.contains(event.target as Node)) setRoomOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [roomOpen]);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const loaded = await loadSlicingPreview(sourceModel);
        if (!live) return;
        const body = loaded.session;
        const height = body.bounds.maxY - body.bounds.minY;
        setSession(body);
        setCatalogue(body.catalogue);
        const wanted = new Set(simulationKey.split(",").filter(Boolean));
        const matched = wanted.size ? body.elements.filter((element) => wanted.has(element.id)).map((element) => element.id) : [];
        let nextOffset = body.bounds.minY + height * 0.42;
        if (matched.length) {
          let minY = Infinity;
          let maxY = -Infinity;
          let minZ = Infinity;
          let maxZ = -Infinity;
          for (const part of loaded.parts) {
            if (!wanted.has(part.id)) continue;
            for (let index = 1; index < part.positions.length; index += 3) {
              const y = part.positions[index];
              const z = part.positions[index + 1];
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
              if (z < minZ) minZ = z;
              if (z > maxZ) maxZ = z;
            }
          }
          if (Number.isFinite(minY) && Number.isFinite(minZ)) {
            nextOffset = (minY + maxY) / 2;
            setChunkSpan({ minY, maxY, station: (minZ + maxZ) / 2 - body.anchor.z });
            setScope("selected-chunks");
            setSelected(matched);
            setChunkCut(true);
            userCut.current = true;
            setShowContext(false);
            setCutType("horizontal");
            setRotationDeg(0);
            setFollowCut(true);
          }
        }
        setOffsetFt(nextOffset);
        if (body.rooms.some((room) => room.roomId === "public-lobby")) setRoomId("public-lobby");
        else if (body.rooms[0]) setRoomId(body.rooms[0].roomId);
        meshRef.current = { parts: loaded.parts, bounds: body.bounds };
        viewRef.current?.setAssembly(loaded.parts, body.bounds);
        setMeshToken((current) => current + 1);
        setStatus("");
      } catch (caught) {
        if (live) setError(caught instanceof Error ? caught.message : "The slicing preview failed.");
      }
    })();
    return () => {
      live = false;
    };
  }, [simulationKey, sourceModel]);

  const span = session ? Math.max(session.bounds.maxX - session.bounds.minX, session.bounds.maxY - session.bounds.minY, session.bounds.maxZ - session.bounds.minZ, 40) : 40;
  const verticalLimit = session ? Math.hypot(session.bounds.maxX - session.bounds.minX, session.bounds.maxZ - session.bounds.minZ) / 2 : 100;
  const rotationY = (rotationDeg * Math.PI) / 180;

  useLayoutEffect(() => {
    if (!session) return;
    const cut = cuttingFrame({ type: cutType, offsetFt, rotationY }, session.anchor);
    viewRef.current?.setCut({ ...cut.frame, normal: cut.plane.normal }, span, cutType === "vertical" && keepNormalSide);
  }, [session, cutType, offsetFt, rotationY, span, keepNormalSide]);

  const requestKey = useMemo(() => cutRequest({ model: sourceModel, scope, elementIds: selected, roomId, type: cutType, offsetFt, rotationY }), [sourceModel, scope, selected, roomId, cutType, offsetFt, rotationY]);
  const scopeKey = scopeKeyOf(scope, roomId, selected, chunkCut);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !session || meshToken === 0) return;
    if (scope === "selected-chunks" && (!chunkCut || selected.length === 0)) {
      view.setContours([]);
      view.holdCut(true, new Set(selected), showContext);
      return;
    }
    const roles = liveRoles(session, scope, roomId, selected);
    const key = `${scope}|${roomId}|${[...selected].sort().join(",")}`;
    const frame = framedRef.current !== key;
    view.holdCut(false);
    view.setMembership(roles, new Set(selected), scope, showContext, frame, showSubject);
    if (frame) framedRef.current = key;
  }, [session, meshToken, scope, roomId, selected, chunkCut, showContext, showSubject]);

  useLayoutEffect(() => {
    if (!session) return;
    if (heldKey.current === requestKey) {
      scopeKeyRef.current = scopeKey;
      return;
    }
    if (!userCut.current) {
      scopeKeyRef.current = scopeKey;
      setCutting(false);
      setStatus(catalogue.length ? "Open a saved slice, or cut a new preview." : "Cut a new preview when the assembly is ready.");
      return;
    }
    heldKey.current = null;
    const scopeChanged = scopeKeyRef.current !== scopeKey;
    scopeKeyRef.current = scopeKey;
    if (scope === "selected-chunks" && (!chunkCut || selected.length === 0)) {
      setEvaluation(null);
      evaluationRef.current = null;
      framedRef.current = "choosing";
      setCutting(false);
      setStatus(selected.length === 0 ? "Select chunks in the model" : "Cut when the chunks are chosen");
      return;
    }
    if (scopeChanged) {
      setEvaluation(null);
      evaluationRef.current = null;
    }
    const controller = new AbortController();
    const token = generationRef.current + 1;
    generationRef.current = token;
    setCutting(true);
    const timer = window.setTimeout(() => {
      void fetch("/api/slicing/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestKey,
        signal: controller.signal,
      }).then(async (response) => {
        const body = await response.json() as Evaluation & { error?: string };
        if (token !== generationRef.current) return;
        if (!response.ok) throw new Error(body.error || "The cut failed.");
        if (token !== generationRef.current) return;
        const next: Evaluation = { ...body, requestKey, scopeKey };
        evaluationRef.current = next;
        setEvaluation(next);
        setCutting(false);
        setError(null);
        setStatus("");
      }).catch((caught: unknown) => {
        if (token !== generationRef.current || controller.signal.aborted) return;
        setCutting(false);
        setError(caught instanceof Error ? caught.message : "The cut failed.");
      });
    }, scopeChanged ? 0 : 180);
    return () => {
      if (generationRef.current === token) generationRef.current += 1;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [requestKey, session, scope, selected, chunkCut, scopeKey, cutNonce, catalogue.length]);

  async function save() {
    if (simulationKey) return;
    const chunkSave = isChunkSlicingSource(sourceModel);
    const sameCut = activeId !== null && heldKey.current === requestKey;
    setStatus(sameCut ? "Updating the saved slice" : "Saving the preview slice");
    const response = sameCut
      ? await fetch(`/api/slicing/evaluated-slices/${activeId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, showSubject, showContext, keepNormalSide }),
      })
      : await fetch("/api/slicing/definitions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(chunkSave ? {
          name,
          scope,
          elementIds: selected,
          roomId,
          type: cutType,
          offsetFt,
          rotationY,
          showSubject,
          showContext,
          keepNormalSide,
          model: sourceModel,
        } : {
          name,
          scope,
          elementIds: selected,
          roomId,
          type: cutType,
          offsetFt,
          rotationY,
          showSubject,
          showContext,
          keepNormalSide,
          sliceId: activeId,
        }),
      });
    const body = await response.json() as { record?: EvaluatedSliceSummary; error?: string };
    const record = body.record;
    if (!response.ok || !record) {
      setError(body.error || "The slice could not be saved.");
      return;
    }
    heldKey.current = requestKey;
    setCatalogue((current) => [...current.filter((item) => item.sliceId !== record.sliceId), record]);
    setActiveId(record.sliceId);
    setStatus("");
  }

  async function restore(summary: EvaluatedSliceSummary) {
    const response = await fetch(`/api/slicing/evaluated-slices/${summary.sliceId}`);
    const slice = await response.json() as EvaluatedSlice & { error?: string };
    if (!response.ok || !slice.sliceId) {
      setError(slice.error || "The saved slice could not be read.");
      return;
    }
    const type: SliceType = slice.type === "floor-plan" ? "horizontal" : "vertical";
    const chunkModel = isChunkSlicingSource(sourceModel);
    const chunkId = chunkModel ? sourceModel.slice("chunk:".length) : "";
    if (chunkModel && slice.assemblyId !== chunkId) {
      setStatus(slice.assemblyId === "A07" ? "This saved cut is an earlier A07 study." : "This saved cut belongs to another chunk.");
      return;
    }
    if (!chunkModel && slice.assemblyId && slice.assemblyId !== "A07") {
      setStatus("This saved cut belongs to an architectural chunk. Open that chunk model to recall it.");
      return;
    }
    heldKey.current = cutRequest({
      model: chunkModel ? sourceModel : "a07",
      scope: slice.scope,
      elementIds: slice.elementIds,
      roomId: slice.roomId,
      type,
      offsetFt: slice.cutter.offsetFt,
      rotationY: slice.cutter.rotationY,
    });
    setActiveId(slice.sliceId);
    setCutType(type);
    setOffsetFt(slice.cutter.offsetFt);
    setRotationDeg(Math.round((slice.cutter.rotationY * 180) / Math.PI));
    setScope(slice.scope);
    setChunkCut(slice.scope !== "selected-chunks" || slice.elementIds.length > 0);
    setSelected(slice.elementIds);
    viewRef.current?.holdCut(false);
    setShowSubject(slice.showSubject !== false);
    setShowContext(slice.showContext);
    setKeepNormalSide(slice.view?.keepNormalSide === true);
    if (slice.roomId) setRoomId(slice.roomId);
    setName(slice.name);
    const contours = contoursFromSlice(slice);
    const restored: Evaluation = {
      sourceRevision: slice.sourceRevision,
      finalEnclosedModelRevisionId: null,
      plane: { origin: slice.plane.origin, normal: slice.plane.normal, offsetFt: slice.cutter.offsetFt, rotationY: slice.cutter.rotationY },
      counts: {
        subjectElements: 0,
        contextElements: 0,
        closedLoops: contours.filter((contour) => contour.closed && !contour.hole).length,
        holes: contours.filter((contour) => contour.hole).length,
        openChains: contours.filter((contour) => !contour.closed).length,
        subjectContours: contours.filter((contour) => contour.role === "subject").length,
        contextContours: contours.filter((contour) => contour.role === "context").length,
      },
      membership: [],
      contours,
      requestKey: heldKey.current ?? "",
      scopeKey: scopeKeyOf(slice.scope, slice.roomId ?? roomId, slice.elementIds, slice.scope !== "selected-chunks" || slice.elementIds.length > 0),
    };
    evaluationRef.current = restored;
    setEvaluation(restored);
    setError(null);
    setStatus(slice.sourceRevision === session?.sourceRevision ? "" : "Saved cut is stale. Its rings are unchanged.");
  }

  async function rename(summary: EvaluatedSliceSummary, nextName: string) {
    const trimmed = nextName.trim();
    if (!trimmed || trimmed === summary.name) return;
    const response = await fetch(`/api/slicing/evaluated-slices/${summary.sliceId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: trimmed,
        showSubject: summary.showSubject,
        showContext: summary.showContext,
        keepNormalSide: summary.view.keepNormalSide,
      }),
    });
    const body = await response.json() as { record?: EvaluatedSliceSummary; error?: string };
    if (!response.ok || !body.record) {
      setError(body.error || "The slice could not be renamed.");
      return;
    }
    setCatalogue((current) => current.map((item) => item.sliceId === body.record?.sliceId ? body.record : item));
    if (activeId === summary.sliceId) setName(trimmed);
  }

  async function remove(summary: EvaluatedSliceSummary) {
    const response = await fetch(`/api/slicing/evaluated-slices/${summary.sliceId}`, { method: "DELETE" });
    if (!response.ok) {
      setError("The slice could not be deleted.");
      return;
    }
    setCatalogue((current) => current.filter((item) => item.sliceId !== summary.sliceId));
    if (activeId === summary.sliceId) {
      heldKey.current = null;
      setActiveId(null);
    }
  }

  const shownContours = useMemo(() => {
    const chosen = new Set(selected);
    return (evaluation?.contours ?? []).filter((contour) => (
      contour.role === "subject"
        ? showSubject && (scope !== "selected-chunks" || contour.sources.some((id) => chosen.has(id)))
        : showContext && scope !== "whole-building"
    ));
  }, [evaluation, selected, scope, showContext, showSubject]);

  useLayoutEffect(() => {
    if (scope === "selected-chunks" && (!chunkCut || selected.length === 0)) {
      viewRef.current?.setContours([]);
      return;
    }
    if (!evaluation || evaluation.scopeKey !== scopeKey) {
      viewRef.current?.setContours([]);
      return;
    }
    viewRef.current?.setContours(shownContours);
  }, [shownContours, evaluation, scope, chunkCut, selected, scopeKey]);

  const plans = catalogue.filter((item) => item.type === "floor-plan");
  const sections = catalogue.filter((item) => item.type === "section");

  return (
    <main
      className={styles.lab}
      data-slicing-source={isChunkSlicingSource(sourceModel) ? sourceModel : "preview-a07"}
      data-final-model="none"
      data-slicing-simulation={simulationKey ? (chunkSpan ? "ready" : "loading") : undefined}
      data-cutting={cutting ? "true" : "false"}
      data-chunk-min-y={chunkSpan?.minY}
      data-chunk-max-y={chunkSpan?.maxY}
      data-chunk-station={chunkSpan?.station}
    >
      <section className={`${styles.frame} ${styles.controls} ${styles.assemblyPanel}`} aria-label="Slicing controls">
        <div className={styles.work}>
        {isChunkSlicingSource(sourceModel) ? (
          <div className={styles.band}>
            <h3>Model</h3>
            <div className={styles.scopeStack}>
              <button type="button" data-on={false} onClick={() => { setSourceModel("a07"); setStatus("Reading the smooth refined A07 assembly"); setError(null); }}>A07 preview</button>
              <button type="button" data-on>{sourceModel.slice("chunk:".length)}</button>
            </div>
          </div>
        ) : null}
        {error ? <p className={styles.error}>{error}</p> : null}
        {status ? <p className={styles.meta}>{status}</p> : null}
        <div className={styles.spread}>
        <div className={styles.band}>
          <h3>Scope</h3>
          <div className={styles.scopeStack}>
            <button type="button" data-on={scope === "whole-building"} onClick={() => { setRoomOpen(false); setScope("whole-building"); }}>Whole building</button>
            <div>
              <button type="button" data-on={scope === "selected-chunks"} aria-expanded={scope === "selected-chunks"} onClick={() => { setRoomOpen(false); if (scope !== "selected-chunks") { setScope("selected-chunks"); setChunkCut(false); } }}>Selected chunks</button>
              {scope === "selected-chunks" ? (
                <div className={styles.scopeNest}>
                  <div className={styles.picker}>
                    <div className={styles.pickerBar}>
                      <span>{selected.length} selected</span>
                      <button type="button" onClick={() => setSelected((session?.elements ?? []).map((element) => element.id))}>Select all</button>
                      <button type="button" onClick={() => setSelected([])}>Clear</button>
                      <button type="button" data-on={chunkCut} disabled={selected.length === 0} onClick={() => { userCut.current = true; setChunkCut(true); }}>Cut</button>
                    </div>
                    <div className={styles.pickerStage}>
                      <canvas ref={pickerCanvasRef} className={styles.pickerCanvas} aria-label="Chunk selector" />
                      <p className={styles.pickerHover}>{chunkHover ? chunkLabel(chunkHover.program, chunkHover.id) : ""}</p>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
            <div>
              <button type="button" data-on={scope === "room-program"} aria-expanded={scope === "room-program"} onClick={() => { setRoomOpen(false); setScope("room-program"); }}>Room program</button>
              {scope === "room-program" ? (
                <div className={styles.scopeNest}>
                  <div className={styles.roomMenu} ref={roomMenuRef}>
                    <button type="button" className={styles.roomCurrent} aria-expanded={roomOpen} aria-haspopup="listbox" onClick={() => setRoomOpen((open) => !open)}>
                      {(session?.rooms.find((room) => room.roomId === roomId)?.name ?? roomId).replaceAll("-", " ")}
                    </button>
                    {roomOpen ? (
                      <ul className={styles.roomList} role="listbox" aria-label="Room program">
                        {session?.rooms.map((room) => (
                          <li key={room.roomId}>
                            <button type="button" role="option" aria-selected={room.roomId === roomId} data-on={room.roomId === roomId} onClick={() => { setRoomId(room.roomId); setRoomOpen(false); }}>
                              {room.name.replaceAll("-", " ")}
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        <div className={styles.panelFoot}>
        <div className={styles.band}>
          <h3>Cut</h3>
          <div className={styles.modes}>
            <button type="button" data-on={cutType === "horizontal"} onClick={() => { userCut.current = true; setFollowCut(true); setCutType("horizontal"); setName((current) => keepSliceName(current, "horizontal")); }}>Horizontal</button>
            <button type="button" data-on={cutType === "vertical"} onClick={() => { userCut.current = true; setFollowCut(true); setCutType("vertical"); setName((current) => keepSliceName(current, "vertical")); }}>Vertical</button>
            <button type="button" data-on={cutType === "vertical" && rotationDeg === 90} onClick={() => { userCut.current = true; setFollowCut(true); setCutType("vertical"); setRotationDeg(90); setName((current) => keepSliceName(current, "vertical")); }}>Longitudinal</button>
            <button type="button" data-on={cutType === "vertical" && rotationDeg === 0} onClick={() => { userCut.current = true; setFollowCut(true); setCutType("vertical"); setRotationDeg(0); setName((current) => keepSliceName(current, "vertical")); }}>Transverse</button>
          </div>
          {cutType === "horizontal" && session ? (
            <label className={styles.slider}>Elevation
              <strong>{offsetFt.toFixed(1)} ft</strong>
              <input type="range" min={session.bounds.minY} max={session.bounds.maxY} step={0.5} value={offsetFt} onChange={(event) => { userCut.current = true; setOffsetFt(Number(event.target.value)); }} />
            </label>
          ) : null}
          {cutType === "vertical" ? (
            <>
              <label className={styles.slider}>Station
                <strong>{offsetFt.toFixed(1)} ft</strong>
                <input type="range" min={-verticalLimit} max={verticalLimit} step={0.5} value={offsetFt} onChange={(event) => { userCut.current = true; setOffsetFt(Number(event.target.value)); }} />
              </label>
              <label className={styles.slider}>Rotation
                <strong>{rotationDeg}°</strong>
                <input type="range" min={0} max={180} step={1} value={rotationDeg} onChange={(event) => { userCut.current = true; setRotationDeg(Number(event.target.value)); }} />
              </label>
              <div className={styles.modes}>
                <button type="button" data-on={keepNormalSide} onClick={() => { setFollowCut(true); setKeepNormalSide((current) => !current); }}>Flip side</button>
              </div>
            </>
          ) : null}
        </div>
        <div className={styles.band}>
          <h3>Orientation</h3>
          <div className={styles.modes}>
            {(["plan", "perspective", "longitudinal", "transverse"] as const).map((item) => (
              <button key={item} type="button" data-on={!followCut && buildingView === item} onClick={() => { setFollowCut(false); setBuildingView(item); }}>
                {item === "longitudinal" ? "Long" : item === "transverse" ? "Trans" : item === "perspective" ? "Perspective" : "Plan"}
              </button>
            ))}
            <button type="button" className={styles.save} onClick={() => { setFollowCut(false); setTurn(0); viewRef.current?.resetOrientation(); }}>Reset orientation</button>
          </div>
        </div>
        </div>
        </div>
        </div>
      </section>
      <section className={`${styles.frame} ${styles.assembly}`} aria-label="Assembly">
        <header className={styles.frameHead}>
          <div className={styles.tools}>
            <p>{followCut ? (cutType === "horizontal" ? "Top oblique" : "Cut oblique") : viewCaption(buildingView)}</p>
            <button type="button" data-on={showContext} onClick={() => setShowContext((value) => !value)}>Context</button>
            <button type="button" onClick={() => viewRef.current?.fit()}>Fit</button>
          </div>
          <h2>Assembly</h2>
        </header>
        <div className={styles.stage}>
          <canvas ref={canvasRef} className={styles.viewport} />
          {scope === "selected-chunks" && !chunkCut ? null : <p className={styles.cutTag}>{cutType === "horizontal" ? `Elevation ${offsetFt.toFixed(1)} ft` : `Station ${offsetFt.toFixed(1)} ft · ${rotationDeg}°`}</p>}
        </div>
      </section>
      <div className={styles.cutColumn}>
      <SliceDrawing
        type={cutType}
        plane={evaluation?.plane ?? null}
        contours={shownContours}
        counts={evaluation?.counts ?? null}
        solidFill={solidFill}
        onSolidFill={setSolidFill}
        fitToken={fitToken}
        onFit={() => setFitToken((current) => current + 1)}
        turn={turn}
        onTurn={setTurn}
        keepNormalSide={keepNormalSide}
        cutting={cutting}
      />
      <section className={`${styles.frame} ${styles.controls} ${styles.cataloguePanel}`} aria-label="Saved slices">
        <div className={styles.saveBar}>
          <button type="button" className={styles.gradientButton} onClick={() => { userCut.current = true; heldKey.current = null; setCutNonce((current) => current + 1); }} disabled={!session}>Cut preview</button>
          <button type="button" className={styles.gradientButton} onClick={() => void save()} disabled={evaluation === null}>{activeId ? "Update slice" : "Save preview"}</button>
          <input value={name} onChange={(event) => setName(event.target.value)} aria-label="Slice name" placeholder="insert name here" />
        </div>
        <div className={styles.catalogue}>
          {([["Floor plans", plans, "No saved floor plans."], ["Sections", sections, "No saved sections."]] as const).map(([title, items, empty]) => (
            <div key={title} className={styles.group}>
              <h3>{title}</h3>
              <div className={styles.cards}>
                {items.length ? items.map((item) => (
                  <article key={item.sliceId} className={styles.card} data-on={item.sliceId === activeId} data-stale={item.status === "stale"}>
                    <button type="button" className={styles.cardMain} onClick={() => void restore(item)}>
                      <b>{item.sliceId}</b>
                      <strong>{item.name}</strong>
                      <small>{item.type === "floor-plan" ? "Elevation" : "Station"} {item.cutter.offsetFt.toFixed(1)} ft{item.status === "stale" ? " · Stale" : ""}</small>
                    </button>
                    <SliceOptions name={item.name} onRename={(next) => void rename(item, next)} onDelete={() => void remove(item)} />
                  </article>
                )) : <p className={styles.empty}>{empty}</p>}
              </div>
            </div>
          ))}
        </div>
      </section>
      </div>
    </main>
  );
}
