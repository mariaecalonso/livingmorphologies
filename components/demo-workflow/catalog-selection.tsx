"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { TYPOLOGIES } from "@/lib/catalog";
import type { LabRunData } from "@/lib/demo-workflow/lab-run";
import { extractTopology } from "@/lib/skill1/analysis";
import { formatCandidateId, formatGeneration } from "@/components/evolution/evolution-data";
import { formatMatch } from "@/components/evolution/format-match";
import { playClock, playSeconds, useExplainTime } from "@/components/demo-workflow/explain-clock";
import { PhysarumAnalysisFrame } from "@/components/demo-workflow/lab-run";
import styles from "@/components/demo-workflow/catalog-selection.module.css";

const ARCHETYPE = "vertical-void";
const COLUMNS = 8;
const ROWS = 5;
const PAGE_SIZE = COLUMNS * ROWS;
const DURATION = 44;

type Aim =
  | { kind: "enter" }
  | { kind: "card"; id: number }
  | { kind: "next" }
  | { kind: "commit" };

type Step = {
  at: number;
  aim: Aim;
  press: boolean;
};

type Candidate = {
  id: number;
  generation: number;
  formal: number;
  spatial: number;
  atmospheric: number;
  pareto: boolean;
  diversity: string;
  parentId: number | null;
  image: string;
  observed: Record<string, number>;
};

type View = { page: number; focus: number | null; chosen: boolean };

/** Four plates opened in the replay. The last one is the stored handoff. */
const VISIT_IDS = [346, 347, 350, 351];
/** Slots on the first 8×5 page, kept apart so the cursor travels the grid. */
const VISIT_SLOTS = [2, 15, 24, 37];
const CHOSEN_ID = VISIT_IDS[VISIT_IDS.length - 1];

function spreadVisits(list: Candidate[]) {
  const visits = VISIT_IDS
    .map((id) => list.find((item) => item.id === id))
    .filter((item): item is Candidate => item != null);
  const rest = list.filter((item) => !VISIT_IDS.includes(item.id));
  const page: Array<Candidate | undefined> = [];
  let cursor = 0;
  for (let index = 0; index < PAGE_SIZE; index += 1) {
    const visit = VISIT_SLOTS.indexOf(index);
    if (visit >= 0 && visits[visit]) {
      page.push(visits[visit]);
      continue;
    }
    page.push(rest[cursor]);
    cursor += 1;
  }
  return [...page.filter((item): item is Candidate => item != null), ...rest.slice(cursor)];
}

const STEPS: Step[] = [
  { at: 0.35, aim: { kind: "enter" }, press: false },
  { at: 1.15, aim: { kind: "card", id: VISIT_IDS[0] }, press: false },
  { at: 1.9, aim: { kind: "card", id: VISIT_IDS[0] }, press: true },
  { at: 2.2, aim: { kind: "card", id: VISIT_IDS[0] }, press: false },
  { at: 3.5, aim: { kind: "card", id: VISIT_IDS[1] }, press: false },
  { at: 4.25, aim: { kind: "card", id: VISIT_IDS[1] }, press: true },
  { at: 4.55, aim: { kind: "card", id: VISIT_IDS[1] }, press: false },
  { at: 5.85, aim: { kind: "card", id: VISIT_IDS[2] }, press: false },
  { at: 6.6, aim: { kind: "card", id: VISIT_IDS[2] }, press: true },
  { at: 6.9, aim: { kind: "card", id: VISIT_IDS[2] }, press: false },
  { at: 8.2, aim: { kind: "card", id: VISIT_IDS[3] }, press: false },
  { at: 8.95, aim: { kind: "card", id: VISIT_IDS[3] }, press: true },
  { at: 9.25, aim: { kind: "card", id: VISIT_IDS[3] }, press: false },
  { at: 10.6, aim: { kind: "commit" }, press: false },
  { at: 11.45, aim: { kind: "commit" }, press: true },
  { at: 11.8, aim: { kind: "commit" }, press: false },
];

const FIELD = 20;
const DNA = [
  ["centrality", "Centrality", "centrality"],
  ["connectivity", "Connectivity", "connectivity"],
  ["openness", "Openness", "openness"],
  ["directionality", "Directionality", "directionality"],
  ["visibility", "Visibility", "visibility"],
  ["immersion", "Immersion", "immersive"],
] as const;
const VOID_RATINGS = TYPOLOGIES.flatMap((group) => group.archetypes).find((item) => item.id === ARCHETYPE)?.ratings ?? {};

let selectionFlying = false;

/** True while the chosen plate is travelling into the next catalog. */
export function selectionFlightActive() {
  return selectionFlying;
}

type FlightBox = { left: number; top: number; width: number; height: number };

function frameBox(box: FlightBox): FlightBox {
  const frame = document.querySelector("body > .site-frame");
  if (!(frame instanceof HTMLElement)) return box;
  const rect = frame.getBoundingClientRect();
  const scale = rect.width / Math.max(1, frame.offsetWidth);
  return {
    left: (box.left - rect.left) / scale,
    top: (box.top - rect.top) / scale,
    width: box.width / scale,
    height: box.height / scale,
  };
}

function fitted(from: FlightBox, into: FlightBox): FlightBox {
  const aspect = from.width / Math.max(1, from.height);
  let width = into.width;
  let height = width / aspect;
  if (height > into.height) {
    height = into.height;
    width = height * aspect;
  }
  return {
    left: into.left + (into.width - width) / 2,
    top: into.top + (into.height - height) / 2,
    width,
    height,
  };
}

/** The chosen plate lifts off the specs and lands on its slot in the next catalog. */
function launchSelectionFlight(image: HTMLImageElement) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const openNext = () => document.querySelector<HTMLButtonElement>('button[aria-label="Selected Candidates"]')?.click();
  const stage = image.getBoundingClientRect();
  if (reduced || stage.width < 8) {
    openNext();
    return;
  }
  const from = frameBox(stage);
  const layer = document.createElement("div");
  layer.className = styles.catalogFlight;
  const ghost = document.createElement("img");
  ghost.alt = "";
  ghost.src = image.currentSrc || image.src;
  layer.append(ghost);
  image.style.visibility = "hidden";
  const place = (box: FlightBox, opacity: number) => {
    layer.style.left = `${box.left}px`;
    layer.style.top = `${box.top}px`;
    layer.style.width = `${box.width}px`;
    layer.style.height = `${box.height}px`;
    layer.style.opacity = String(opacity);
  };
  place(from, 1);
  const frame = document.querySelector("body > .site-frame");
  (frame ?? document.body).append(layer);
  selectionFlying = true;
  const holdMs = 720;
  const flyMs = 2400;
  const started = performance.now();
  const clock = playClock();
  let handed = false;
  let revealed = false;
  const wait = (now: number) => {
    if (!layer.isConnected) return;
    const held = playSeconds(now, started, clock, layer) * 1000;
    if (!handed && held >= holdMs) {
      handed = true;
      openNext();
    }
    const slot = document.querySelector("[data-arrival=\"vertical-void\"] img") ?? document.querySelector("[data-arrival=\"vertical-void\"]");
    const landed = slot instanceof HTMLElement ? frameBox(slot.getBoundingClientRect()) : null;
    const ready = handed && landed != null && landed.width > 12 && landed.height > 12;
    if (!ready && held < 3200) {
      const lift = Math.min(1, held / holdMs);
      const grow = 1 + lift * 0.08;
      const width = from.width * grow;
      const height = from.height * grow;
      place({
        left: from.left - (width - from.width) / 2,
        top: from.top - lift * from.height * 0.16 - (height - from.height) / 2,
        width,
        height,
      }, 1);
      window.requestAnimationFrame(wait);
      return;
    }
    const origin = frameBox(layer.getBoundingClientRect());
    const into = landed && landed.width > 12
      ? landed
      : { left: origin.left + origin.width * 0.2, top: origin.top - 36, width: origin.width * 0.42, height: origin.height * 0.42 };
    const to = fitted(origin, into);
    const flyFrom = performance.now();
    const flyClock = playClock();
    const fly = (frameNow: number) => {
      const amount = Math.min(1, (playSeconds(frameNow, flyFrom, flyClock, layer) * 1000) / flyMs);
      const ease = amount < 0.5 ? 2 * amount * amount : 1 - ((-2 * amount + 2) ** 2) / 2;
      const arc = Math.sin(Math.PI * amount) * -Math.min(origin.height * 0.08, 28);
      place({
        left: origin.left + (to.left - origin.left) * ease,
        top: origin.top + (to.top - origin.top) * ease + arc,
        width: origin.width + (to.width - origin.width) * ease,
        height: origin.height + (to.height - origin.height) * ease,
      }, amount > 0.88 ? 1 - (amount - 0.88) / 0.12 : 1);
      if (amount > 0.88 && !revealed) {
        revealed = true;
        selectionFlying = false;
        window.dispatchEvent(new Event("lm-selection-arrived"));
      }
      if (amount < 1) window.requestAnimationFrame(fly);
      else layer.remove();
    };
    window.requestAnimationFrame(fly);
  };
  window.requestAnimationFrame(wait);
}

function stepAt(time: number) {
  let index = 0;
  for (let i = 0; i < STEPS.length; i += 1) {
    if (STEPS[i].at <= time) index = i;
  }
  return { step: STEPS[index], next: STEPS[index + 1] ?? null };
}

function aimPoint(board: HTMLElement, aim: Aim) {
  const host = board.getBoundingClientRect();
  const scale = host.width / board.offsetWidth || 1;
  if (aim.kind === "enter") return { x: 28, y: board.clientHeight * 0.46 };
  const selector = aim.kind === "card" ? `[data-card="${aim.id}"]` : `[data-aim="${aim.kind}"]`;
  const node = board.querySelector<HTMLElement>(selector);
  if (!node) return null;
  const rect = node.getBoundingClientRect();
  const along = aim.kind === "card" ? 0.62 : 0.45;
  const down = aim.kind === "card" ? 0.4 : 0.55;
  return {
    x: (rect.left - host.left + rect.width * along) / scale,
    y: (rect.top - host.top + rect.height * down) / scale,
  };
}

/** A replay of reading the Vertical Void catalog. It does not write a lab selection. */
export function CatalogSelection() {
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [view, setView] = useState<View>({ page: 0, focus: null, chosen: false });
  const pressed = useRef("");

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch("/demo/skill2/catalog.json", { signal: controller.signal });
        if (!response.ok) throw new Error(String(response.status));
        const catalog = (await response.json()) as {
          archetypes: { archetypeId: string; candidates: (Candidate & { catalogVisible?: boolean; image: string | null; observed?: Record<string, number>; parentId?: number | null })[] }[];
        };
        const archetype = catalog.archetypes.find((item) => item.archetypeId === ARCHETYPE);
        const visible = (archetype?.candidates ?? []).filter((item) => item.catalogVisible !== false && item.image);
        if (!visible.length) return;
        setCandidates(visible.map((item) => ({
          id: item.id,
          generation: item.generation,
          formal: item.formal,
          spatial: item.spatial,
          atmospheric: item.atmospheric,
          pareto: Boolean(item.pareto),
          diversity: item.diversity || "none",
          parentId: typeof item.parentId === "number" ? item.parentId : null,
          image: item.image,
          observed: item.observed ?? {},
        })));
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    };
    void load();
    return () => controller.abort();
  }, []);

  const ref = useExplainTime(DURATION, (time, board) => {
    const { step, next } = stepAt(time);
    const cursor = board.querySelector<HTMLElement>("[data-pointer]");
    if (cursor) {
      const from = aimPoint(board, step.aim) ?? { x: 28, y: board.clientHeight * 0.46 };
      const to = next ? aimPoint(board, next.aim) ?? from : from;
      const span = next ? Math.max(0.05, next.at - step.at) : 1;
      const glide = next ? Math.max(0, Math.min(1, (time - step.at) / span)) : 1;
      const eased = glide * glide * (3 - 2 * glide);
      cursor.style.transform = `translate(${from.x + (to.x - from.x) * eased}px, ${from.y + (to.y - from.y) * eased}px)`;
      cursor.dataset.press = step.press ? "true" : "false";
      cursor.dataset.hidden = time < 0.25 ? "true" : "false";
    }
    if (!step.press) return;
    const mark = String(step.at);
    if (pressed.current === mark) return;
    const selector = step.aim.kind === "card" ? `[data-card="${step.aim.id}"]` : `[data-aim="${step.aim.kind}"]`;
    const target = board.querySelector<HTMLElement>(selector);
    if (!target) return;
    pressed.current = mark;
    target.click();
  });

  return (
    <article ref={ref} className={styles.board} data-explain="">
      <CatalogView
        candidates={candidates}
        view={view}
        onPage={(page) => setView((current) => ({ ...current, page }))}
        onSelect={(id) => setView((current) => ({ ...current, focus: id }))}
        onCommit={() => {
          setView((current) => ({ ...current, chosen: current.focus === CHOSEN_ID }));
          const image = ref.current?.querySelector<HTMLImageElement>("[data-plate]");
          if (image) launchSelectionFlight(image);
        }}
      />
      <span className={styles.cursor} data-pointer="" data-hidden="true" aria-hidden="true">
        <svg viewBox="0 0 12 16"><path d="M1 1 L1 13 L4.2 10.2 L7.2 15 L9 14.2 L6 9.4 L11 9.2 Z" /></svg>
      </span>
    </article>
  );
}

function CatalogView({
  candidates,
  view,
  onPage,
  onSelect,
  onCommit,
}: {
  candidates: Candidate[] | null;
  view: View;
  onPage: (page: number) => void;
  onSelect: (id: number) => void;
  onCommit: () => void;
}) {
  const ordered = spreadVisits(candidates ?? []);
  const pageCount = Math.max(1, Math.ceil(ordered.length / PAGE_SIZE));
  const page = Math.min(view.page, pageCount - 1);
  const visible = ordered.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  const focus = ordered.find((item) => item.id === view.focus) ?? null;

  return (
    <>
      <header>
        <h3>Catalog Selection</h3>
      </header>
      <div className={styles.split}>
        <section className={styles.catalog} aria-label="Optimized candidates">
          <div className={styles.catalogHead}>
            <div className={styles.pager}>
              <button type="button" data-aim="prev" aria-label="Previous page" tabIndex={-1} onClick={() => onPage(Math.max(0, page - 1))}>‹</button>
              <span>{page + 1} / {pageCount}</span>
              <button type="button" data-aim="next" aria-label="Next page" tabIndex={-1} onClick={() => onPage(Math.min(pageCount - 1, page + 1))}>›</button>
            </div>
          </div>
          <div className={styles.grid}>
            {visible.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                className={styles.card}
                data-card={candidate.id}
                data-active={candidate.id === view.focus || undefined}
                tabIndex={-1}
                aria-label={`${formatGeneration(candidate.generation)} ${formatCandidateId(candidate.id)}`}
                onClick={() => onSelect(candidate.id)}
              >
                <span className={styles.image}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={candidate.image} alt="" />
                </span>
              </button>
            ))}
          </div>
        </section>
        <Inspection candidate={focus} chosen={view.chosen && focus?.id === CHOSEN_ID} onCommit={onCommit} />
      </div>
    </>
  );
}

function plateField(src: string) {
  return new Promise<number[]>((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = FIELD;
      canvas.height = FIELD;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        reject(new Error("canvas"));
        return;
      }
      ctx.drawImage(image, 0, 0, FIELD, FIELD);
      const pixels = ctx.getImageData(0, 0, FIELD, FIELD).data;
      const trail = new Array<number>(FIELD * FIELD).fill(0);
      for (let y = 0; y < FIELD; y += 1) {
        const fieldY = FIELD - 1 - y;
        for (let x = 0; x < FIELD; x += 1) {
          const pixel = (y * FIELD + x) * 4;
          trail[fieldY * FIELD + x] = (pixels[pixel] + pixels[pixel + 1] + pixels[pixel + 2]) / (255 * 3);
        }
      }
      resolve(trail);
    };
    image.onerror = () => reject(new Error("image"));
    image.src = src;
  });
}

function analysisOf(candidate: Candidate, trail: number[]): LabRunData {
  const topology = extractTopology(trail, FIELD);
  const zeros = new Array<number>(FIELD * FIELD).fill(0);
  return {
    run: candidate.id,
    seed: 0,
    agents: 0,
    iterations: 0,
    archetypeName: "Vertical Void",
    plate: candidate.image,
    recording: "",
    settings: {
      sensorDistance: 0,
      sensorAngle: 0,
      turnAngle: 0,
      moveDistance: 0,
      deposit: 0,
      diffusion: 0,
      diffusionUsed: 0,
      trailInfluence: 0,
      resistance: 0,
      fieldSize: FIELD,
      attractors: [],
    },
    marks: [],
    sampleInterval: 0,
    dna: DNA.map(([id, label, key]) => {
      const rating = VOID_RATINGS[key];
      const target = typeof rating === "number" ? rating / 2 : null;
      const generated = candidate.observed[key];
      const value = Number.isFinite(generated) ? generated : null;
      return { id, label, target, generated: value, difference: target == null || value == null ? null : value - target };
    }),
    growth: [],
    topology: {
      size: topology.size,
      mask: topology.mask,
      skeleton: topology.skeleton,
      endpoints: topology.endpoints,
      branches: topology.branches,
      branchCount: topology.branchCount,
      endpointCount: topology.endpointCount,
      componentCount: topology.componentCount,
      connectivity: topology.connectivity,
      cycleRank: topology.cycleRank,
      averagePathLength: topology.averagePathLength,
      diameter: topology.diameter,
    },
    density: { size: FIELD, trail },
    direction: {
      bins: new Array<number>(16).fill(0),
      coherence: null,
      bias: null,
      meanSegmentLength: null,
      x: zeros,
      y: zeros,
      count: zeros,
    },
  };
}

function Inspection({ candidate, chosen, onCommit }: { candidate: Candidate | null; chosen: boolean; onCommit: () => void }) {
  const [field, setField] = useState<{ id: number; trail: number[] } | null>(null);
  useEffect(() => {
    if (!candidate) return;
    const id = candidate.id;
    let cancel = false;
    plateField(candidate.image).then(
      (next) => {
        if (!cancel) setField({ id, trail: next });
      },
      () => undefined,
    );
    return () => {
      cancel = true;
    };
  }, [candidate]);
  const trail = field && candidate && field.id === candidate.id ? field.trail : null;
  const analysis = useMemo(
    () => (candidate ? analysisOf(candidate, trail ?? new Array<number>(FIELD * FIELD).fill(0)) : null),
    [candidate, trail],
  );
  return (
    <section className={styles.detail} aria-label={candidate ? "Candidate Specs" : "Inspected candidate"}>
      <header>
        <p>{candidate ? "Candidate Specs" : "Candidate"}</p>
      </header>
      {candidate ? (
        <>
          <div className={styles.sheet}>
            <div className={styles.plateColumn}>
              <div className={styles.plateFit}>
                <div className={styles.preview}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={candidate.image} alt="" data-plate="" />
                </div>
                <ul className={styles.scores}>
                  {(
                    [
                      ["Formal", candidate.formal],
                      ["Spatial", candidate.spatial],
                      ["Atmospheric", candidate.atmospheric],
                    ] as const
                  ).map(([name, value]) => (
                    <li key={name}>
                      <b>{name}</b>
                      <em>{formatMatch(value)}</em>
                      <i><span style={{ width: `${Math.round(value * 100)}%` }} /></i>
                    </li>
                  ))}
                </ul>
                <button type="button" className={styles.commit} data-aim="commit" tabIndex={-1} onClick={onCommit}>
                  {chosen ? "Selected" : "Select morphology"}
                </button>
              </div>
            </div>
            <section className={styles.analysis}>
              {analysis ? (
                <div className={styles.labFrame}>
                  <PhysarumAnalysisFrame data={analysis} stack />
                </div>
              ) : null}
            </section>
          </div>
        </>
      ) : (
        <p className={styles.empty}>Choose an alternative to inspect it. The catalog holds competing tradeoffs.</p>
      )}
    </section>
  );
}
