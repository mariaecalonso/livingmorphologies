"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  ACRYLIC_THICKNESS,
  CATEGORY_NAMES,
  evaluateLayout,
  formatMillimeters,
  labelRect,
  layoutStats,
  MM_PER_INCH,
  SHEET_SIZES,
  worldRing,
  type ExhibitionLayout,
  type LayoutWarning,
  type PreparedCluster,
  type Pt,
} from "@/lib/experiments/cluster-exhibition-layout";

type StudyRow = {
  sizeId: string;
  widthIn: number;
  heightIn: number;
  sheets: number | null;
  utilization: number | null;
  unfit: string[];
};

type Model = {
  clusters: PreparedCluster[];
  layouts: ExhibitionLayout[];
  study: StudyRow[];
  recommendation: { id: string; text: string };
  scaleMmPerUnit: number;
  previousExportMmPerUnit: number;
};

const ACCENTS = ["#49d7de", "#c77e5f"];

function pointsOf(ring: Pt[]) {
  return ring.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
}

function accentFor(clusters: PreparedCluster[], categoryId: string) {
  const order: string[] = [];
  for (const cluster of clusters) {
    if (!order.includes(cluster.categoryId)) order.push(cluster.categoryId);
  }
  return ACCENTS[Math.max(0, order.indexOf(categoryId)) % ACCENTS.length];
}

function SheetDrawing({
  layout,
  clusters,
  scale,
  interactive,
  selectedId,
  warnings,
  onSelect,
  onMove,
}: {
  layout: ExhibitionLayout;
  clusters: PreparedCluster[];
  scale: number;
  interactive: boolean;
  selectedId: string | null;
  warnings: LayoutWarning[];
  onSelect: (id: string) => void;
  onMove: (id: string, sheetId: string, x: number, y: number) => void;
}) {
  const byId = useMemo(() => new Map(clusters.map((cluster) => [cluster.id, cluster])), [clusters]);
  const warned = useMemo(() => {
    const map = new Map<string, LayoutWarning["kind"]>();
    for (const warning of warnings) {
      for (const id of warning.clusterIds) {
        const current = map.get(id);
        if (current === "collision") continue;
        if (!current || warning.kind === "collision" || (warning.kind === "boundary" && current === "spacing")) map.set(id, warning.kind);
      }
    }
    return map;
  }, [warnings]);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);

  function localMm(svg: SVGSVGElement, event: ReactPointerEvent<SVGElement>, width: number, height: number) {
    const rect = svg.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * width,
      y: ((event.clientY - rect.top) / rect.height) * height,
    };
  }

  return (
    <div className="exhibit-sheets">
      {layout.sheets.map((sheet) => {
        const widthIn = Math.round((sheet.widthMm / MM_PER_INCH) * 10) / 10;
        const heightIn = Math.round((sheet.heightMm / MM_PER_INCH) * 10) / 10;
        return (
          <figure key={sheet.id} className="exhibit-sheet-figure">
            <svg
              className={interactive ? "exhibit-sheet is-live" : "exhibit-sheet"}
              data-sheet={sheet.id}
              data-w={sheet.widthMm}
              data-h={sheet.heightMm}
              width={sheet.widthMm * scale}
              height={sheet.heightMm * scale}
              viewBox={`0 0 ${sheet.widthMm} ${sheet.heightMm}`}
              role="img"
              aria-label={`${widthIn} by ${heightIn} inch acrylic sheet`}
              onPointerMove={(event) => {
                const active = drag.current;
                if (!active) return;
                const hit = document.elementsFromPoint(event.clientX, event.clientY).find((element) => element instanceof SVGSVGElement && element.dataset.sheet);
                const svg = hit instanceof SVGSVGElement ? hit : event.currentTarget;
                const width = Number(svg.dataset.w);
                const height = Number(svg.dataset.h);
                const sheetId = svg.dataset.sheet ?? sheet.id;
                const point = localMm(svg, event, width, height);
                onMove(active.id, sheetId, point.x + active.dx, point.y + active.dy);
              }}
              onPointerUp={() => {
                drag.current = null;
              }}
            >
              <rect className="exhibit-acrylic" x={0} y={0} width={sheet.widthMm} height={sheet.heightMm} />
              <rect
                className="exhibit-margin"
                x={layout.spacing.edge}
                y={layout.spacing.edge}
                width={sheet.widthMm - layout.spacing.edge * 2}
                height={sheet.heightMm - layout.spacing.edge * 2}
              />
              {layout.plates.filter((plate) => plate.sheetId === sheet.id).map((plate) => (
                <g key={`${plate.categoryId}-${plate.x}`}>
                  <rect className="exhibit-plate" x={plate.x} y={plate.y} width={plate.w} height={plate.h} stroke={accentFor(clusters, plate.categoryId)} />
                  <text className="exhibit-plate-text" x={plate.x + plate.w / 2} y={plate.y + plate.h * 0.68} fontSize={Math.min(11, plate.h * 0.62)}>
                    {clusters.find((cluster) => cluster.categoryId === plate.categoryId)?.mark}
                  </text>
                </g>
              ))}
              {layout.placements.filter((placement) => placement.sheetId === sheet.id).map((placement) => {
                const cluster = byId.get(placement.clusterId);
                if (!cluster) return null;
                const ring = worldRing(cluster, placement);
                const label = labelRect(ring, layout.spacing);
                const kind = warned.get(cluster.id);
                const selected = selectedId === cluster.id;
                return (
                  <g
                    key={cluster.id}
                    className={interactive ? "exhibit-piece is-live" : "exhibit-piece"}
                    onPointerDown={(event) => {
                      if (!interactive) return;
                      event.stopPropagation();
                      onSelect(cluster.id);
                      const point = localMm(event.currentTarget.ownerSVGElement ?? event.currentTarget as unknown as SVGSVGElement, event, sheet.widthMm, sheet.heightMm);
                      drag.current = { id: cluster.id, dx: placement.x - point.x, dy: placement.y - point.y };
                      event.currentTarget.ownerSVGElement?.setPointerCapture(event.pointerId);
                    }}
                  >
                    <polygon
                      points={pointsOf(ring)}
                      className={kind === "collision" ? "exhibit-foot is-collision" : kind === "boundary" ? "exhibit-foot is-boundary" : kind === "spacing" ? "exhibit-foot is-spacing" : selected ? "exhibit-foot is-selected" : "exhibit-foot"}
                    />
                    <rect x={label.x} y={label.y} width={label.w} height={label.h} className="exhibit-label" />
                    <text className="exhibit-label-text" x={label.x + label.w / 2} y={label.y + label.h * 0.72} fontSize={4.4}>
                      {cluster.mark} {cluster.suffix}
                    </text>
                  </g>
                );
              })}
            </svg>
            <figcaption>
              <span>{widthIn} × {heightIn} in</span>
              <span>{formatMillimeters(sheet.widthMm, sheet.heightMm)}</span>
              <span>{ACRYLIC_THICKNESS}</span>
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

export function ClusterExhibitionLayout({ model }: { model: Model }) {
  const [layouts, setLayouts] = useState(model.layouts);
  const [activeId, setActiveId] = useState(model.recommendation.id);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pxPerMm, setPxPerMm] = useState(1.1);
  const stageRef = useRef<HTMLDivElement>(null);
  const active = layouts.find((layout) => layout.id === activeId) ?? layouts[0];
  const original = model.layouts.find((layout) => layout.id === active.id) ?? active;
  const edited = JSON.stringify(active.placements) !== JSON.stringify(original.placements) || JSON.stringify(active.plates) !== JSON.stringify(original.plates);
  const byId = useMemo(() => new Map(model.clusters.map((cluster) => [cluster.id, cluster])), [model.clusters]);
  const warnings = useMemo(() => evaluateLayout(active, model.clusters), [active, model.clusters]);
  const stats = useMemo(() => layoutStats(active, model.clusters), [active, model.clusters]);
  const selected = selectedId ? byId.get(selectedId) ?? null : null;

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const measure = () => {
      const maxH = Math.max(...active.sheets.map((sheet) => sheet.heightMm));
      const available = Math.max(240, node.clientHeight - 28);
      setPxPerMm(Math.min(1.7, available / maxH));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [active]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!selectedId) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      const step = event.shiftKey ? 8 : 2;
      if (event.key === "ArrowLeft") moveBy(selectedId, -step, 0);
      else if (event.key === "ArrowRight") moveBy(selectedId, step, 0);
      else if (event.key === "ArrowUp") moveBy(selectedId, 0, -step);
      else if (event.key === "ArrowDown") moveBy(selectedId, 0, step);
      else if (event.key === "r") turn(selectedId, event.shiftKey ? -15 : 15);
      else if (event.key === "R") turn(selectedId, -15);
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function updatePlacement(clusterId: string, change: (placement: ExhibitionLayout["placements"][number]) => ExhibitionLayout["placements"][number]) {
    setLayouts((current) => current.map((layout) => {
      if (layout.id !== active.id) return layout;
      return { ...layout, placements: layout.placements.map((placement) => placement.clusterId === clusterId ? change(placement) : placement) };
    }));
  }

  function moveBy(clusterId: string, dx: number, dy: number) {
    updatePlacement(clusterId, (placement) => ({ ...placement, x: placement.x + dx, y: placement.y + dy }));
  }

  function turn(clusterId: string, delta: number) {
    updatePlacement(clusterId, (placement) => ({ ...placement, rotation: placement.rotation + delta }));
  }

  function restore() {
    setLayouts((current) => current.map((layout) => layout.id === original.id ? original : layout));
  }

  const compareScale = 0.16;
  const footprintIn2 = stats.footprintArea / (MM_PER_INCH * MM_PER_INCH);
  const sheetIn2 = stats.sheetArea / (MM_PER_INCH * MM_PER_INCH);

  return (
    <div className="exhibit-experiment">
      <header className="exhibit-title">
        <div>
          <p className="exhibit-kicker">Experiment · not a lab · not final</p>
          <h1>Cluster Exhibition Layout</h1>
        </div>
        <p>
          21 approved clusters, seven categories, at {model.scaleMmPerUnit.toFixed(2)} mm per source unit ({Math.round((model.scaleMmPerUnit / model.previousExportMmPerUnit) * 100)}% of the {model.previousExportMmPerUnit.toFixed(2)} mm export). Clear acrylic, {ACRYLIC_THICKNESS}. White category lettering and cluster labels keep their own reserved space.
        </p>
      </header>

      <div className="exhibit-strategies" role="tablist" aria-label="Layout strategies">
        {layouts.map((layout) => {
          const count = layout.sheets.length;
          return (
            <button key={layout.id} type="button" role="tab" aria-selected={layout.id === active.id} className={layout.id === active.id ? "is-on" : ""} onClick={() => { setActiveId(layout.id); setSelectedId(null); }}>
              <strong>{layout.title}</strong>
              <span>{count} sheet{count === 1 ? "" : "s"}{layout.id === model.recommendation.id ? " · proposal" : ""}</span>
            </button>
          );
        })}
      </div>

      <section className="exhibit-compare" aria-label="Visual comparison">
        {model.layouts.map((layout) => (
          <button key={layout.id} type="button" className={layout.id === active.id ? "exhibit-compare-board is-on" : "exhibit-compare-board"} onClick={() => { setActiveId(layout.id); setSelectedId(null); }}>
            <span className="exhibit-compare-name">{layout.title}</span>
            <SheetDrawing layout={layout} clusters={model.clusters} scale={compareScale} interactive={false} selectedId={null} warnings={[]} onSelect={() => undefined} onMove={() => undefined} />
          </button>
        ))}
      </section>

      <div className="exhibit-body">
        <div className="exhibit-stage" ref={stageRef}>
          <div className="exhibit-stage-bar">
            <p>{active.title}{edited ? " · adjusted" : ""}</p>
            <p className="exhibit-scale">True scale · {pxPerMm.toFixed(2)} px/mm</p>
            <div className="exhibit-ruler" aria-hidden="true">
              <span style={{ width: MM_PER_INCH * pxPerMm }}>1 in</span>
              <span style={{ width: 50 * pxPerMm }}>50 mm</span>
            </div>
            {edited ? <button type="button" onClick={restore}>Restore proposal</button> : null}
          </div>
          <p className="exhibit-summary">{active.summary}</p>
          <SheetDrawing
            layout={active}
            clusters={model.clusters}
            scale={pxPerMm}
            interactive
            selectedId={selectedId}
            warnings={warnings}
            onSelect={setSelectedId}
            onMove={(id, sheetId, x, y) => updatePlacement(id, (placement) => ({ ...placement, sheetId, x, y }))}
          />
        </div>

        <aside className="exhibit-rail">
          <section>
            <h2>Proposal</h2>
            <p>{model.recommendation.text}</p>
          </section>
          <section>
            <h2>This arrangement</h2>
            <dl>
              <div><dt>Sheets</dt><dd>{stats.sheetCount}</dd></div>
              <div><dt>Acrylic</dt><dd>{Math.round(sheetIn2)} in² · {(stats.sheetArea / 1e6).toFixed(3)} m²</dd></div>
              <div><dt>Footprints</dt><dd>{footprintIn2.toFixed(1)} in²</dd></div>
              <div><dt>Utilization</dt><dd>{Math.round(stats.utilization * 100)}%</dd></div>
              <div><dt>Gap</dt><dd>{active.spacing.gap} mm</dd></div>
              <div><dt>Edge</dt><dd>{active.spacing.edge} mm</dd></div>
            </dl>
            <ul className="exhibit-mix">
              {stats.counts.filter((count) => count.count > 0).map((count) => {
                const size = SHEET_SIZES.find((item) => item.id === count.id);
                return <li key={count.id}>{count.count} × {size?.widthIn} × {size?.heightIn} in</li>;
              })}
            </ul>
          </section>
          <section>
            <h2>Sheet sizes</h2>
            <table>
              <thead>
                <tr><th>Stock</th><th>Sheets</th><th>Fits</th></tr>
              </thead>
              <tbody>
                {model.study.map((row) => (
                  <tr key={row.sizeId}>
                    <td>{row.widthIn} × {row.heightIn} in</td>
                    <td>{row.sheets ?? "—"}</td>
                    <td>{row.unfit.length === 0 ? "All seven" : row.unfit.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="exhibit-note">A single stock size has to hold Lobby × Lobby, whose plan is about 301 × 175 mm. That cluster does not fit 8 × 10, 12 × 12, or 12 × 16 once the edge margin and its label are reserved. 16 × 20 in is the smallest sheet that does.</p>
          </section>
          <section>
            <h2>Selected</h2>
            {selected ? (
              <>
                <p className="exhibit-selected">{selected.name}</p>
                <p>{selected.mark} {selected.suffix} · plan {selected.planWidth.toFixed(0)} × {selected.planDepth.toFixed(0)} mm · height {selected.heightMm.toFixed(0)} mm</p>
                <div className="exhibit-actions">
                  <button type="button" onClick={() => turn(selected.id, -15)}>−15°</button>
                  <button type="button" onClick={() => turn(selected.id, 15)}>+15°</button>
                  <button type="button" onClick={() => turn(selected.id, 90)}>90°</button>
                </div>
                <p className="exhibit-note">Drag a footprint to move it, including onto another sheet. Arrows nudge. R rotates. Labels stay upright and keep their reserved rectangle.</p>
              </>
            ) : <p className="exhibit-note">Select a cluster on the sheet to move or rotate it.</p>}
          </section>
          <section>
            <h2>Warnings</h2>
            {warnings.length === 0 ? <p>No collision, spacing, or boundary warnings.</p> : (
              <ul className="exhibit-warnings">
                {warnings.slice(0, 12).map((warning) => <li key={`${warning.kind}-${warning.message}`} data-kind={warning.kind}>{warning.message}</li>)}
              </ul>
            )}
          </section>
          <section>
            <h2>Categories</h2>
            <ul className="exhibit-categories">
              {Array.from(new Set(model.clusters.map((cluster) => cluster.categoryId))).map((categoryId) => (
                <li key={categoryId}>
                  <i style={{ background: accentFor(model.clusters, categoryId) }} />
                  <span>{CATEGORY_NAMES[categoryId]}</span>
                  <span>{model.clusters.find((cluster) => cluster.categoryId === categoryId)?.mark}</span>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}

