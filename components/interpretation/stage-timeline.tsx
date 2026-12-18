"use client";

import { useEffect, useId, useRef, useState } from "react";
import styles from "./chunk-lab.module.css";

/** Copper at the first stop, white in the middle, teal at the last. Spread across however many stages are shown. */
const COPPER = [199, 126, 95] as const;
const RAMP_WHITE_RGB = [242, 242, 238] as const;
const TEAL = [73, 215, 222] as const;
const RAMP_WHITE = "#f2f2ee";

function lerpRgb(from: readonly number[], to: readonly number[], t: number) {
  const u = Math.min(1, Math.max(0, t));
  return from.map((channel, index) => Math.round(channel + (to[index] - channel) * u));
}

function cssRgb(rgb: number[]) {
  return `rgb(${rgb.join(",")})`;
}

function rampRgb(index: number, count: number) {
  if (count <= 1) return [...RAMP_WHITE_RGB];
  const t = Math.min(1, Math.max(0, index / (count - 1)));
  if (t <= 0.5) return lerpRgb(COPPER, RAMP_WHITE_RGB, t / 0.5);
  return lerpRgb(RAMP_WHITE_RGB, TEAL, (t - 0.5) / 0.5);
}

function rampColor(index: number, count: number) {
  return cssRgb(rampRgb(index, count));
}
const INK = "rgba(242,242,238,0.92)";
const GUIDE = "rgba(242,242,238,0.12)";
const HALO = [
  { r: 14, o: 0.07 },
  { r: 9, o: 0.12 },
  { r: 5.5, o: 0.22 },
] as const;

type Motion = {
  shown: number;
  from: number;
  to: number;
  t0: number;
  dur: number;
  travel: boolean;
  doneT0: number;
  ready: boolean;
  w: number[];
  wFrom: number[];
  wTo: number[];
  wT0: number;
  wDur: number;
  sparkT0: number;
  nextSpark: number;
};

function easeInOut(t: number) {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped < 0.5 ? 2 * clamped * clamped : 1 - ((-2 * clamped + 2) ** 2) / 2;
}

function smoothstep(edge0: number, edge1: number, value: number) {
  const span = edge1 - edge0 || 1;
  const t = Math.min(1, Math.max(0, (value - edge0) / span));
  return t * t * (3 - 2 * t);
}

function stageShort(label: string) {
  return label.trim().split(/\s+/)[0] || label;
}

function colorAt(position: number, count: number) {
  if (count <= 1) return rampColor(0, count);
  const last = count - 1;
  const clamped = Math.min(last, Math.max(0, position));
  const index = Math.min(last - 1, Math.floor(clamped));
  return cssRgb(lerpRgb(rampRgb(index, count), rampRgb(index + 1, count), clamped - index));
}

function xAt(position: number, xs: readonly number[]) {
  if (xs.length === 0) return 0;
  const last = xs.length - 1;
  const clamped = Math.min(last, Math.max(0, position));
  const index = Math.floor(clamped);
  if (index >= last) return xs[last];
  return xs[index] + (xs[index + 1] - xs[index]) * (clamped - index);
}

export function StageTimeline({
  stages,
  active,
  playing,
  onSelect,
}: {
  stages: readonly { label: string; stale?: boolean }[];
  active: number;
  playing: boolean;
  onSelect: (index: number) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const layoutRef = useRef({ xs: [] as number[], axis: 0, scale: 1 });
  const reduceRef = useRef(false);
  const playingRef = useRef(playing);
  const motionRef = useRef<Motion | null>(null);
  const rawId = useId().replace(/:/g, "");
  playingRef.current = playing;

  const count = stages.length;
  const scale = box.h > 1 ? box.h / 78 : 1;
  const shorts = stages.map((stage) => stageShort(stage.label));
  const longest = Math.max(1, ...shorts.map((item) => item.length));
  let labelSize = 11 * scale;
  let tracking = 1.5 * scale;
  let pad = labelSize;
  if (box.w > 1 && count > 1) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const width = longest * (labelSize * 0.62 + tracking);
      pad = width / 2 + 2 * scale;
      const gap = (box.w - pad * 2) / (count - 1);
      if (gap >= width * 1.04) break;
      labelSize *= 0.92;
      tracking = labelSize * (1.5 / 11);
    }
  }
  const span = Math.max(0, box.w - pad * 2);
  const xs = Array.from({ length: count }, (_, index) => pad + (count <= 1 ? span / 2 : (span * index) / (count - 1)));
  const axis = box.h * (42 / 78);
  const labelY = box.h * (16 / 78);
  const numberY = box.h * (68 / 78);
  layoutRef.current = { xs, axis, scale };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => {
      const next = { w: Math.max(1, host.clientWidth), h: Math.max(1, host.clientHeight) };
      setBox((current) => (current.w === next.w && current.h === next.h ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      reduceRef.current = query.matches;
    };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const motion = ensureMotion(motionRef, count, active);
    const now = performance.now();
    if (!motion.ready) {
      motion.shown = active;
      motion.from = active;
      motion.to = active;
      motion.travel = false;
      motion.w = motion.w.map((_, index) => (index === active ? 1 : 0));
      motion.wFrom = motion.w.slice();
      motion.wTo = motion.w.slice();
      motion.ready = true;
      return;
    }
    motion.from = motion.shown;
    motion.to = active;
    const distance = Math.abs(motion.to - motion.from);
    motion.t0 = now;
    motion.dur = reduceRef.current ? 180 : Math.min(1200, 820 * Math.max(distance, 0.04));
    motion.travel = !reduceRef.current && distance > 0.02;
    motion.doneT0 = 0;
    motion.wFrom = motion.w.slice();
    motion.wTo = motion.w.map((_, index) => (index === active ? 1 : 0));
    motion.wT0 = now;
    motion.wDur = reduceRef.current ? 180 : 520;
  }, [active, count]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || count === 0) return;
    const cache = readCache(svg);
    let frame = 0;
    const loop = (now: number) => {
      paint(cache, motionRef.current, layoutRef.current, reduceRef.current, playingRef.current, now);
      const shown = motionRef.current?.shown;
      if (shown != null) svg.dataset.shown = shown.toFixed(3);
      if (motionRef.current) {
        svg.dataset.dur = String(Math.round(motionRef.current.dur));
        svg.dataset.travel = motionRef.current.travel ? "1" : "0";
      }
      frame = window.requestAnimationFrame(loop);
    };
    frame = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(frame);
  }, [box.w, box.h, count]);

  if (count === 0) return <div ref={hostRef} className={styles.steps} />;

  const coreW = Math.max(1, 1.25 * scale);
  const column = count > 1 ? span / (count - 1) : box.w;
  const shownNow = motionRef.current?.shown ?? active;

  return (
    <div ref={hostRef} className={styles.steps} role="group" aria-label="Stages">
      {box.w > 1 ? (
        <svg ref={svgRef} className={styles.trailSvg} viewBox={`0 0 ${box.w} ${box.h}`} preserveAspectRatio="xMidYMid meet" role="presentation">
          <defs>
            {xs.slice(0, -1).map((from, index) => (
              <linearGradient key={stages[index].label + index} id={`${rawId}-seg-${index}`} gradientUnits="userSpaceOnUse" x1={from} y1={axis} x2={xs[index + 1]} y2={axis}>
                <stop offset="0" stopColor={rampColor(index, count)} />
                <stop offset="1" stopColor={rampColor(index + 1, count)} />
              </linearGradient>
            ))}
            <clipPath id={`${rawId}-lit`}>
              <rect data-clip="true" x="0" y="0" width={xAt(shownNow, xs)} height={box.h} />
            </clipPath>
          </defs>
          {count > 1 ? (
            <line x1={xs[0]} y1={axis} x2={xs[count - 1]} y2={axis} stroke={GUIDE} strokeWidth={Math.max(1, scale)} strokeDasharray={`${2 * scale} ${4 * scale}`} />
          ) : null}
          <g opacity="0.22">
            {xs.slice(0, -1).map((_, index) => (
              <Segment key={`dim-${index}`} href={`${rawId}-seg-${index}`} x1={xs[index]} x2={xs[index + 1]} y={axis} wide={11 * scale} mid={5.5 * scale} core={coreW} />
            ))}
          </g>
          <g clipPath={`url(#${rawId}-lit)`}>
            {xs.slice(0, -1).map((_, index) => (
              <Segment key={`lit-${index}`} href={`${rawId}-seg-${index}`} x1={xs[index]} x2={xs[index + 1]} y={axis} wide={11 * scale} mid={5.5 * scale} core={coreW} />
            ))}
          </g>
          {xs.map((x, index) => {
            const stage = stages[index];
            const short = shorts[index] ?? stageShort(stage.label);
            const color = rampColor(index, count);
            const number = String(index + 1).padStart(2, "0");
            const title = stage.stale ? `${stage.label}. Stale against the current boundary.` : stage.label;
            const weight = motionRef.current?.w[index] ?? (index === active ? 1 : 0);
            const along = smoothstep(index - 0.85, index - 0.05, shownNow);
            const presence = index === (motionRef.current?.to ?? active) ? Math.max(along, weight) : along;
            const graphic = 0.4 + 0.6 * presence;
            const core = (5 + 2.6 * weight) * scale;
            return (
              <g
                key={stage.label + index}
                data-node={index}
                className={styles.trailNode}
                tabIndex={0}
                role="button"
                aria-current={index === active ? "step" : undefined}
                aria-label={`${short}, stage ${number}. ${stage.label}`}
                onClick={() => onSelect(index)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onSelect(index);
                }}
              >
                <title>{title}</title>
                {HALO.map((halo) => (
                  <circle key={halo.r} data-halo="true" data-r={halo.r} data-o={halo.o} cx={x} cy={axis} r={halo.r * scale * (1 + weight * 0.12)} fill={color} opacity={halo.o * graphic} />
                ))}
                <circle data-ring="true" cx={x} cy={axis} r={core + 3.2 * scale} fill="none" stroke={color} strokeWidth={Math.max(1, scale)} opacity={0.6 * weight} />
                <circle data-core="true" cx={x} cy={axis} r={core} fill={color} opacity={graphic} />
                <circle data-center="true" cx={x} cy={axis} r={core * 0.38} fill={RAMP_WHITE} opacity={graphic} />
                <circle className={styles.trailFocus} cx={x} cy={axis} r={12 * scale} fill="none" stroke={color} strokeWidth={Math.max(1, scale)} opacity="0" />
                <text data-ink="true" x={x} y={labelY} textAnchor="middle" fill={INK} fontSize={labelSize} letterSpacing={tracking} opacity={(0.34 + 0.28 * along) * (1 - weight * 0.85)}>
                  {short.toUpperCase()}
                </text>
                <text data-hot="true" x={x} y={labelY} textAnchor="middle" fill={color} fontSize={labelSize} letterSpacing={tracking} opacity={weight * graphic}>
                  {short.toUpperCase()}
                </text>
                <text data-num="true" x={x} y={numberY} textAnchor="middle" fill={INK} fontSize={9 * scale} letterSpacing={1.1 * scale} opacity={(0.32 + 0.5 * Math.max(weight, along * 0.45)) * (0.55 + 0.45 * graphic)}>
                  {number}
                </text>
                <rect x={x - column / 2} y={0} width={column} height={box.h} fill="transparent" />
              </g>
            );
          })}
          <g data-head="true" pointerEvents="none" opacity={motionRef.current?.travel ? 1 : 0} transform={`translate(${xAt(shownNow, xs)} 0)`}>
            {Array.from({ length: 7 }, (_, index) => (
              <circle key={index} data-tail="true" cy={axis} r={2 * scale} fill={RAMP_WHITE} />
            ))}
            <circle data-head-halo="true" cy={axis} r={8 * scale} fill={RAMP_WHITE} opacity="0.35" />
            <circle data-head-dot="true" cy={axis} r={2.4 * scale} fill={RAMP_WHITE} />
          </g>
          <circle data-bloom="true" cy={axis} r={8 * scale} fill={RAMP_WHITE} opacity="0" pointerEvents="none" />
          <circle data-spark="true" cy={axis} r={1.7 * scale} fill={RAMP_WHITE} opacity="0" pointerEvents="none" />
        </svg>
      ) : null}
    </div>
  );
}

function Segment({ href, x1, x2, y, wide, mid, core }: { href: string; x1: number; x2: number; y: number; wide: number; mid: number; core: number }) {
  const stroke = `url(#${href})`;
  return (
    <g>
      <line x1={x1} y1={y} x2={x2} y2={y} stroke={stroke} strokeWidth={wide} strokeLinecap="round" opacity="0.07" />
      <line x1={x1} y1={y} x2={x2} y2={y} stroke={stroke} strokeWidth={mid} strokeLinecap="round" opacity="0.14" />
      <line x1={x1} y1={y} x2={x2} y2={y} stroke={stroke} strokeWidth={core} strokeLinecap="round" opacity="0.92" />
    </g>
  );
}

function ensureMotion(ref: { current: Motion | null }, count: number, active: number) {
  if (!ref.current || ref.current.w.length !== count) {
    const weights = Array.from({ length: count }, (_, index) => (index === active ? 1 : 0));
    ref.current = {
      shown: active,
      from: active,
      to: active,
      t0: 0,
      dur: 0,
      travel: false,
      doneT0: 0,
      ready: false,
      w: weights,
      wFrom: weights.slice(),
      wTo: weights.slice(),
      wT0: 0,
      wDur: 520,
      sparkT0: 0,
      nextSpark: performance.now() + 2800,
    };
  }
  return ref.current;
}

type NodeCache = {
  halos: SVGCircleElement[];
  core: SVGCircleElement;
  center: SVGCircleElement;
  ring: SVGCircleElement;
  ink: SVGTextElement;
  hot: SVGTextElement;
  num: SVGTextElement;
};

type Cache = {
  clip: SVGRectElement | null;
  head: SVGGElement | null;
  headDot: SVGCircleElement | null;
  tails: SVGCircleElement[];
  headHalo: SVGCircleElement | null;
  bloom: SVGCircleElement | null;
  spark: SVGCircleElement | null;
  nodes: NodeCache[];
};

function readCache(svg: SVGSVGElement): Cache {
  return {
    clip: svg.querySelector("[data-clip]") as SVGRectElement | null,
    head: svg.querySelector("[data-head]") as SVGGElement | null,
    headDot: svg.querySelector("[data-head-dot]") as SVGCircleElement | null,
    tails: [...svg.querySelectorAll<SVGCircleElement>("[data-tail]")],
    headHalo: svg.querySelector("[data-head-halo]") as SVGCircleElement | null,
    bloom: svg.querySelector("[data-bloom]") as SVGCircleElement | null,
    spark: svg.querySelector("[data-spark]") as SVGCircleElement | null,
    nodes: [...svg.querySelectorAll<SVGGElement>("[data-node]")].map((node) => ({
      halos: [...node.querySelectorAll<SVGCircleElement>("[data-halo]")],
      core: node.querySelector("[data-core]") as SVGCircleElement,
      center: node.querySelector("[data-center]") as SVGCircleElement,
      ring: node.querySelector("[data-ring]") as SVGCircleElement,
      ink: node.querySelector("[data-ink]") as SVGTextElement,
      hot: node.querySelector("[data-hot]") as SVGTextElement,
      num: node.querySelector("[data-num]") as SVGTextElement,
    })),
  };
}

function paint(
  cache: Cache,
  motion: Motion | null,
  layout: { xs: number[]; axis: number; scale: number },
  reduce: boolean,
  playing: boolean,
  now: number,
) {
  if (!motion || layout.xs.length === 0) return;
  const { xs, axis, scale } = layout;
  if (motion.dur > 0) {
    const elapsed = now - motion.t0;
    if (elapsed < motion.dur) {
      motion.shown = motion.from + (motion.to - motion.from) * easeInOut(elapsed / motion.dur);
    } else {
      motion.shown = motion.to;
      if (motion.travel && motion.doneT0 === 0) motion.doneT0 = now;
    }
  }
  const weightT = easeInOut((now - motion.wT0) / (motion.wDur || 1));
  for (let index = 0; index < motion.w.length; index += 1) {
    const from = motion.wFrom[index] ?? 0;
    const to = motion.wTo[index] ?? 0;
    motion.w[index] = from + (to - from) * weightT;
  }
  const headFade = motion.doneT0 > 0 ? Math.min(1, (now - motion.doneT0) / 300) : 0;
  const headOpacity = motion.travel && !reduce ? 1 - headFade : 0;
  if (headFade >= 1) motion.travel = false;
  const bloomU = motion.doneT0 > 0 && !reduce ? Math.min(1, (now - motion.doneT0) / 460) : 0;
  const wave = Math.sin((now / 3000) * Math.PI * 2);

  if (cache.clip) cache.clip.setAttribute("width", String(Math.max(0, xAt(motion.shown, xs) + 1.25 * scale)));

  cache.nodes.forEach((node, index) => {
    const weight = motion.w[index] ?? 0;
    const along = smoothstep(index - 0.85, index - 0.05, motion.shown);
    const presence = index === motion.to ? Math.max(along, weight) : along;
    const graphic = 0.4 + 0.6 * presence;
    const breathe = weight > 0.65 && !motion.travel && !reduce ? 1 + wave * 0.045 : 1;
    const breatheOpacity = weight > 0.65 && !motion.travel && !reduce ? 1 + wave * 0.12 : 1;
    node.halos.forEach((halo) => {
      const radius = Number(halo.dataset.r) * scale * (1 + weight * 0.12) * breathe;
      const opacity = Number(halo.dataset.o) * graphic * breatheOpacity;
      halo.setAttribute("r", radius.toFixed(2));
      halo.setAttribute("opacity", opacity.toFixed(3));
    });
    const core = (5 + 2.6 * weight) * scale;
    node.core.setAttribute("r", core.toFixed(2));
    node.core.setAttribute("opacity", graphic.toFixed(3));
    node.center.setAttribute("r", (core * 0.38).toFixed(2));
    node.center.setAttribute("opacity", graphic.toFixed(3));
    node.ring.setAttribute("r", (core + 3.2 * scale).toFixed(2));
    node.ring.setAttribute("opacity", (0.6 * weight).toFixed(3));
    node.ink.setAttribute("opacity", ((0.34 + 0.28 * along) * (1 - weight * 0.85)).toFixed(3));
    node.hot.setAttribute("opacity", (weight * graphic).toFixed(3));
    node.num.setAttribute("opacity", ((0.32 + 0.5 * Math.max(weight, along * 0.45)) * (0.55 + 0.45 * graphic)).toFixed(3));
  });

  if (cache.head) {
    const direction = Math.sign(motion.to - motion.from) || 1;
    const headX = xAt(motion.shown, xs);
    cache.head.setAttribute("opacity", headOpacity.toFixed(3));
    cache.head.setAttribute("transform", `translate(${headX.toFixed(2)} 0)`);
    const tail = 50 * scale;
    const tint = colorAt(motion.shown, xs.length);
    cache.tails.forEach((dot, index) => {
      const t = index / Math.max(1, cache.tails.length - 1);
      dot.setAttribute("cx", (-direction * tail * (1 - t)).toFixed(2));
      dot.setAttribute("cy", axis.toFixed(2));
      dot.setAttribute("r", ((1.1 + t * 1.5) * scale).toFixed(2));
      dot.setAttribute("opacity", (t * t * 0.55).toFixed(3));
      dot.setAttribute("fill", tint);
    });
    if (cache.headHalo) {
      cache.headHalo.setAttribute("cy", axis.toFixed(2));
      cache.headHalo.setAttribute("fill", tint);
    }
    cache.headDot?.setAttribute("cy", axis.toFixed(2));
  }

  if (cache.bloom) {
    const destination = Math.max(0, Math.min(xs.length - 1, Math.round(motion.to)));
    cache.bloom.setAttribute("cx", String(xs[destination] ?? 0));
    cache.bloom.setAttribute("cy", axis.toFixed(2));
    cache.bloom.setAttribute("r", ((8 + bloomU * 18) * scale).toFixed(2));
    cache.bloom.setAttribute("opacity", bloomU > 0 && bloomU < 1 ? ((1 - bloomU) * 0.4).toFixed(3) : "0");
    cache.bloom.setAttribute("fill", rampColor(destination, xs.length));
  }

  if (cache.spark) {
    const settled = !motion.travel && (motion.doneT0 === 0 || now - motion.doneT0 > 480);
    const idle = settled && !reduce && !playing && motion.shown > 0.35;
    if (idle && now >= motion.nextSpark) {
      motion.sparkT0 = now;
      motion.nextSpark = now + 4300;
    }
    const sparkU = motion.sparkT0 > 0 ? (now - motion.sparkT0) / 1600 : 2;
    if (idle && sparkU >= 0 && sparkU <= 1) {
      const position = sparkU * motion.shown;
      cache.spark.setAttribute("cx", xAt(position, xs).toFixed(2));
      cache.spark.setAttribute("cy", axis.toFixed(2));
      cache.spark.setAttribute("fill", colorAt(position, xs.length));
      cache.spark.setAttribute("opacity", (Math.sin(sparkU * Math.PI) * 0.28).toFixed(3));
    } else {
      cache.spark.setAttribute("opacity", "0");
    }
  }
}
