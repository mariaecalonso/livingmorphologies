"use client";

import { useEffect, useState } from "react";
import {
  contentSlot,
  fitFrame,
  frameAtScale,
  moveClip,
  moveSlot,
  parseViewBox,
  scopePixelsPerFoot,
  setPixelsPerFoot,
  setSlotSize,
  type CompositionFrame,
  type SheetWindow,
} from "@/lib/drawing/framing";
import styles from "./drawing-studio.module.css";

type SliceRow = { sliceId: string; name: string; type: string; scope: string };
type DrawingRow = { drawingId: string; sourceSliceId: string; revision: number; drawingType: string };
type Item = { drawingId: string; revision: number; scope: string; sourceView: SheetWindow; frame: CompositionFrame };
type Composition = {
  id: string;
  name: string;
  kind: "single" | "narrative" | "comparative";
  pixelsPerFoot: number;
  scaleGroupId: string | null;
  revisedFrom: string | null;
  title: string;
  narrative: string;
  items: Item[];
};
type Sequence = { id: string; name: string; compositionIds: string[] };
type ScaleGroup = { id: string; scope: string; pixelsPerFoot: number };

const SCOPES = [
  ["whole-building", "Whole Building"],
  ["selected-chunks", "Selected Chunks"],
  ["room-program", "Room Program"],
] as const;

export function DrawingPresentation({ initialDrawingId }: { initialDrawingId?: string }) {
  const [slices, setSlices] = useState<SliceRow[]>([]);
  const [drawings, setDrawings] = useState<DrawingRow[]>([]);
  const [compositions, setCompositions] = useState<Composition[]>([]);
  const [sequences, setSequences] = useState<Sequence[]>([]);
  const [groups, setGroups] = useState<ScaleGroup[]>([]);
  const [chosen, setChosen] = useState<string[]>(initialDrawingId ? [initialDrawingId] : []);
  const [kind, setKind] = useState<Composition["kind"]>("single");
  const [title, setTitle] = useState("");
  const [narrative, setNarrative] = useState("");
  const [pixelsPerFoot, setPixels] = useState(28);
  const [frames, setFrames] = useState<Record<string, CompositionFrame>>({});
  const [views, setViews] = useState<Record<string, SheetWindow>>({});
  const [baseline, setBaseline] = useState<Composition | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [sequenceIds, setSequenceIds] = useState<string[]>([]);
  const [svg, setSvg] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [frameId, setFrameId] = useState<string | null>(initialDrawingId ?? null);
  const [error, setError] = useState<string | null>(null);

  const drawingFor = (sliceId: string) => drawings.find((item) => item.sourceSliceId === sliceId);
  const sliceFor = (drawingId: string) => slices.find((slice) => slice.sliceId === drawings.find((item) => item.drawingId === drawingId)?.sourceSliceId);

  async function load() {
    const [catalogue, saved] = await Promise.all([
      fetch("/api/documentation/catalogue", { cache: "no-store" }).then((response) => response.json() as Promise<{ slices?: SliceRow[]; drawings?: DrawingRow[] }>),
      fetch("/api/drawing/presentation", { cache: "no-store" }).then((response) => response.json() as Promise<{ compositions?: Composition[]; sequences?: Sequence[]; scaleGroups?: ScaleGroup[] }>),
    ]);
    setSlices(catalogue.slices ?? []);
    setDrawings(catalogue.drawings ?? []);
    setCompositions(saved.compositions ?? []);
    setSequences(saved.sequences ?? []);
    setGroups(saved.scaleGroups ?? []);
  }

  useEffect(() => { void load().catch(() => setError("The presentation catalogue could not be read.")); }, []);

  async function viewFor(drawingId: string) {
    const known = views[drawingId];
    if (known) return known;
    const drawing = drawings.find((item) => item.drawingId === drawingId);
    if (!drawing) return null;
    const response = await fetch(`/api/drawing/sheet?sliceId=${encodeURIComponent(drawing.sourceSliceId)}`, { cache: "no-store" });
    const body = await response.json() as { svg?: string | null };
    const box = body.svg ? parseViewBox(body.svg) : null;
    if (!box) return null;
    setViews((current) => ({ ...current, [drawingId]: box }));
    return box;
  }

  function scaleFor(drawingId: string) {
    const scope = sliceFor(drawingId)?.scope;
    return groups.find((group) => group.scope === scope)?.pixelsPerFoot ?? scopePixelsPerFoot(scope);
  }

  async function toggleDrawing(id: string) {
    const limit = kind === "comparative" ? 2 : 1;
    const next = chosen.includes(id) ? chosen.filter((item) => item !== id) : [...chosen, id].slice(-limit);
    setChosen(next);
    setFrameId(next[0] ?? null);
    setBaseline(null);
    const box = await viewFor(id);
    if (!box) return;
    const scale = kind === "comparative" ? pixelsPerFoot : scaleFor(id);
    setPixels(scale);
    setFrames((current) => {
      const draft = { ...current };
      next.forEach((drawingId, index) => {
        const window = drawingId === id ? box : views[drawingId];
        if (window) draft[drawingId] = frameAtScale(window, contentSlot(kind, index), scale, null);
      });
      return draft;
    });
  }

  function applyScale(value: number) {
    if (!Number.isFinite(value) || value <= 0) return;
    setPixels(value);
    setFrames((current) => {
      const next = { ...current };
      chosen.forEach((id) => { if (next[id]) next[id] = setPixelsPerFoot(next[id], value); });
      return next;
    });
  }

  function fit() {
    const ready = chosen.filter((id) => views[id] || baseline?.items.find((item) => item.drawingId === id)?.sourceView);
    if (!ready.length) return;
    const windows = ready.map((id) => views[id] ?? baseline!.items.find((item) => item.drawingId === id)!.sourceView);
    const scale = Math.min(...windows.map((box, index) => {
      const slot = contentSlot(kind, index);
      return Math.min(slot.width / box.width, slot.height / box.height);
    }));
    setPixels(scale);
    setFrames((current) => {
      const next = { ...current };
      ready.forEach((id, index) => {
        const box = windows[index];
        const fitted = fitFrame(box, contentSlot(kind, index));
        next[id] = { ...fitted, pixelsPerFoot: scale, slot: { ...fitted.slot, width: box.width * scale, height: box.height * scale }, view: box };
      });
      return next;
    });
  }

  function reset() {
    if (!baseline) {
      fit();
      return;
    }
    setKind(baseline.kind);
    setTitle(baseline.title);
    setNarrative(baseline.narrative);
    setPixels(baseline.pixelsPerFoot);
    setChosen(baseline.items.map((item) => item.drawingId));
    setFrameId(baseline.items[0]?.drawingId ?? null);
    setFrames(Object.fromEntries(baseline.items.map((item) => [item.drawingId, item.frame])));
    setZoom(1);
  }

  async function preview() {
    setError(null);
    const response = await fetch("/api/drawing/presentation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        preview: true,
        composition: {
          reviseFrom: baseline?.id,
          kind,
          drawingIds: chosen,
          title,
          narrative,
          pixelsPerFoot,
          frames: chosen.map((id) => ({ drawingId: id, ...frames[id] })),
        },
      }),
    });
    const body = await response.json() as { svg?: string; error?: string };
    if (!response.ok || !body.svg) {
      setError(body.error || "The composition could not be drawn.");
      return;
    }
    setSvg(body.svg);
  }

  async function save() {
    setError(null);
    const response = await fetch("/api/drawing/presentation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        composition: {
          reviseFrom: baseline?.id,
          kind,
          drawingIds: chosen,
          title,
          narrative,
          name: title || chosen[0],
          pixelsPerFoot,
          frames: chosen.map((id) => ({ drawingId: id, ...frames[id] })),
        },
      }),
    });
    const body = await response.json() as { compositions?: Composition[]; error?: string };
    if (!response.ok) {
      setError(body.error || "The composition could not be saved.");
      return;
    }
    const next = body.compositions ?? [];
    setCompositions(next);
    const saved = next[next.length - 1];
    if (!saved) return;
    setBaseline(saved);
    setActive(saved.id);
    setSvg(null);
    const drawn = await fetch(`/api/drawing/export?kind=presentation&composition=${encodeURIComponent(saved.id)}`);
    if (drawn.ok) setSvg(await drawn.text());
  }

  function openComposition(item: Composition) {
    setBaseline(item);
    setActive(item.id);
    setKind(item.kind);
    setTitle(item.title);
    setNarrative(item.narrative);
    setPixels(item.pixelsPerFoot);
    setChosen(item.items.map((entry) => entry.drawingId));
    setFrameId(item.items[0]?.drawingId ?? null);
    setFrames(Object.fromEntries(item.items.map((entry) => [entry.drawingId, entry.frame])));
    setViews((current) => ({ ...current, ...Object.fromEntries(item.items.map((entry) => [entry.drawingId, entry.sourceView])) }));
    setZoom(1);
    void fetch(`/api/drawing/export?kind=presentation&composition=${encodeURIComponent(item.id)}`).then(async (response) => {
      if (response.ok) setSvg(await response.text());
    });
  }

  async function saveGroup() {
    const scope = sliceFor(chosen[0])?.scope;
    if (!scope) return;
    const response = await fetch("/api/drawing/presentation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scaleGroup: { scope, pixelsPerFoot, name: scope } }),
    });
    const body = await response.json() as { scaleGroups?: ScaleGroup[] };
    if (response.ok) setGroups(body.scaleGroups ?? []);
  }

  async function saveSequence() {
    const response = await fetch("/api/drawing/presentation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sequence: { name: "Sequence", compositionIds: sequenceIds } }),
    });
    const body = await response.json() as { sequences?: Sequence[] };
    if (response.ok) setSequences(body.sequences ?? []);
  }

  function dragSlot(id: string, event: React.PointerEvent<HTMLDivElement>) {
    const frame = frames[id];
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!frame || bounds.width < 1) return;
    const originX = ((event.clientX - bounds.left) / bounds.width) * 7407;
    const originY = ((event.clientY - bounds.top) / bounds.height) * 2160;
    if (originX < frame.slot.x || originY < frame.slot.y || originX > frame.slot.x + frame.slot.width || originY > frame.slot.y + frame.slot.height) return;
    const start = { x: frame.slot.x, y: frame.slot.y, pointerX: event.clientX, pointerY: event.clientY };
    const move = (pointer: PointerEvent) => {
      const dx = ((pointer.clientX - start.pointerX) / bounds.width) * 7407;
      const dy = ((pointer.clientY - start.pointerY) / bounds.height) * 2160;
      setFrames((current) => current[id] ? { ...current, [id]: moveSlot(current[id], start.x + dx, start.y + dy) } : current);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const activeFrameId = frameId && chosen.includes(frameId) ? frameId : chosen[0] ?? null;
  const primary = activeFrameId ? frames[activeFrameId] : null;

  return (
    <div className={styles.present} data-presentation="drawing">
      <aside className={styles.panel} aria-label="Presentation">
        <section className={styles.band}>
          <h2><i>01</i>Drawings</h2>
          {SCOPES.map(([scope, label]) => (
            <div key={scope} className={styles.group}>
              <h3>{label}</h3>
              <div className={styles.list}>
                {slices.filter((slice) => slice.scope === scope).map((slice) => {
                  const drawing = drawingFor(slice.sliceId);
                  return (
                    <button key={slice.sliceId} type="button" disabled={!drawing} data-on={drawing && chosen.includes(drawing.drawingId) ? "true" : "false"} onClick={() => drawing && void toggleDrawing(drawing.drawingId)}>
                      <strong>{slice.name}</strong>
                      <span>{drawing ? `${drawing.drawingId} · ${groups.find((group) => group.scope === scope)?.pixelsPerFoot ?? scopePixelsPerFoot(scope)} px/ft` : "No drawing"}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
        <section className={styles.band}>
          <h2><i>02</i>Frame</h2>
          <div className={styles.tools}>
            {(["single", "narrative", "comparative"] as const).map((item) => (
              <button key={item} type="button" data-on={kind === item ? "true" : "false"} onClick={() => setKind(item)}>{item}</button>
            ))}
          </div>
          <label className={styles.field}><span>Title</span><input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <label className={styles.field}><span>Narrative</span><input value={narrative} onChange={(event) => setNarrative(event.target.value)} /></label>
          <label className={styles.field}><span>Pixels / ft</span><input type="number" min={0.25} max={400} step={0.5} value={pixelsPerFoot} onChange={(event) => applyScale(Number(event.target.value))} /></label>
          {chosen.length > 1 ? (
            <div className={styles.tools}>
              {chosen.map((id) => <button key={id} type="button" data-on={activeFrameId === id ? "true" : "false"} onClick={() => setFrameId(id)}>{id}</button>)}
            </div>
          ) : null}
          {primary && activeFrameId ? (
            <>
              <label className={styles.field}><span>X</span><input type="number" value={Math.round(primary.slot.x)} onChange={(event) => setFrames((current) => ({ ...current, [activeFrameId]: moveSlot(current[activeFrameId], Number(event.target.value), current[activeFrameId].slot.y) }))} /></label>
              <label className={styles.field}><span>Y</span><input type="number" value={Math.round(primary.slot.y)} onChange={(event) => setFrames((current) => ({ ...current, [activeFrameId]: moveSlot(current[activeFrameId], current[activeFrameId].slot.x, Number(event.target.value)) }))} /></label>
              <label className={styles.field}><span>Width</span><input type="number" value={Math.round(primary.slot.width)} onChange={(event) => setFrames((current) => ({ ...current, [activeFrameId]: setSlotSize(current[activeFrameId], Number(event.target.value), current[activeFrameId].slot.height) }))} /></label>
              <label className={styles.field}><span>Height</span><input type="number" value={Math.round(primary.slot.height)} onChange={(event) => setFrames((current) => ({ ...current, [activeFrameId]: setSlotSize(current[activeFrameId], current[activeFrameId].slot.width, Number(event.target.value)) }))} /></label>
              <label className={styles.field}><span>Clip X</span><input type="number" step={0.1} value={Number(primary.view.minX.toFixed(2))} onChange={(event) => setFrames((current) => ({ ...current, [activeFrameId]: moveClip(current[activeFrameId], Number(event.target.value), current[activeFrameId].view.minY) }))} /></label>
              <label className={styles.field}><span>Clip Y</span><input type="number" step={0.1} value={Number(primary.view.minY.toFixed(2))} onChange={(event) => setFrames((current) => ({ ...current, [activeFrameId]: moveClip(current[activeFrameId], current[activeFrameId].view.minX, Number(event.target.value)) }))} /></label>
            </>
          ) : null}
          <div className={styles.tools}>
            <button className={styles.textButton} type="button" onClick={fit}>Fit</button>
            <button className={styles.textButton} type="button" onClick={() => void preview()}>Update</button>
            <button className={styles.textButton} type="button" onClick={reset}>Reset</button>
            <button className={styles.textButton} type="button" onClick={() => void save()}>Save</button>
          </div>
          <button className={styles.textButton} type="button" onClick={() => void saveGroup()} disabled={!chosen[0]}>Save scale for this scope</button>
          <p className={styles.quiet}>Save writes a new snapshot. The page zoom is not stored. Studio pan and zoom are not this frame.</p>
        </section>
        <section className={styles.band}>
          <h2><i>03</i>Collections</h2>
          <div className={styles.list}>
            {compositions.map((item) => (
              <button key={item.id} type="button" data-on={active === item.id ? "true" : "false"} onClick={() => { openComposition(item); setSequenceIds((current) => current.includes(item.id) ? current : [...current, item.id]); }}>
                <strong>{item.title || item.name}</strong>
                <span>{item.kind} · {item.pixelsPerFoot} px/ft{item.revisedFrom ? ` · from ${item.revisedFrom}` : ""} · {item.items.map((entry) => `${entry.drawingId} r${entry.revision}`).join(", ")}</span>
              </button>
            ))}
            {!compositions.length ? <p className={styles.quiet}>No saved composition.</p> : null}
          </div>
          <button className={styles.textButton} type="button" onClick={() => void saveSequence()} disabled={sequenceIds.length < 1}>Save sequence</button>
          {sequences.map((item) => <p key={item.id} className={styles.note}>{item.name}: {item.compositionIds.join(" → ") || "empty"}</p>)}
          {active ? (
            <div className={styles.tools}>
              <a className={styles.export} href={`/api/drawing/export?kind=presentation&composition=${active}`}>SVG</a>
              <a className={styles.export} href={`/api/drawing/export?kind=png&composition=${active}`}>PNG</a>
              <a className={styles.export} href={`/api/drawing/export?kind=png&raster=2&composition=${active}`}>PNG 2×</a>
              <a className={styles.export} href="/lab/drawing">Studio</a>
            </div>
          ) : null}
        </section>
        {error ? <p className={styles.note}>{error}</p> : null}
      </aside>
      <section className={styles.presentFrame} aria-label="Presentation sheet">
        <div className={styles.tools}>
          <button className={styles.textButton} type="button" onClick={() => setZoom((value) => Math.min(4, value * 1.25))}>Zoom</button>
          <button className={styles.textButton} type="button" onClick={() => setZoom(1)}>Fit view</button>
        </div>
        <div style={{ width: `${zoom * 100}%` }} onPointerDown={(event) => activeFrameId && dragSlot(activeFrameId, event)}>
          {svg ? <div dangerouslySetInnerHTML={{ __html: svg }} /> : <p className={styles.empty}>Update draws this frame. Save keeps it.</p>}
        </div>
      </section>
    </div>
  );
}
