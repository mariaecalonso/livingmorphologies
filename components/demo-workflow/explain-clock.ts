"use client";

import { useEffect, useRef } from "react";

export type ExplainDraw = (ctx: CanvasRenderingContext2D, time: number, width: number, height: number) => void;

function demoNode(node: HTMLElement | null) {
  let current = node;
  while (current) {
    if (current.style.getPropertyValue("--demo-transition")) return current;
    current = current.parentElement;
  }
  return null;
}

/** True while this node should move. Motion plays on its own. The corner control holds it only after a pause. */
export function demoMotion(node?: Node | null) {
  const root = node instanceof Element
    ? node.closest("[data-demo-root]")
    : document.querySelector("[data-demo-root]");
  if (!root) return true;
  return !root.hasAttribute("data-held");
}

export type PlayClock = { carry: number; held: number | null };

export function playClock(): PlayClock {
  return { carry: 0, held: null };
}

/** Seconds since `start`, frozen while the presentation play control is paused. */
export function playSeconds(now: number, start: number, clock: PlayClock, node?: Node | null) {
  if (!demoMotion(node)) {
    if (clock.held == null) clock.held = now;
    return Math.max(0, (clock.held - start - clock.carry) / 1000);
  }
  if (clock.held != null) {
    clock.carry += now - clock.held;
    clock.held = null;
  }
  return Math.max(0, (now - start - clock.carry) / 1000);
}

/** Milliseconds since the last call. Zero while the presentation is paused. */
export function playDelta(now: number, stamp: { last: number }, node?: Node | null) {
  const gap = Math.min(48, Math.max(0, now - stamp.last));
  stamp.last = now;
  return demoMotion(node) ? gap : 0;
}

/** An interval that runs until the corner control is paused. */
export function bindPresentationInterval(ms: number, tick: () => void) {
  const root = document.querySelector<HTMLElement>("[data-demo-root]");
  let timer = 0;
  const sync = () => {
    const on = root ? !root.hasAttribute("data-held") : true;
    if (on && !timer) timer = window.setInterval(tick, ms);
    if (!on && timer) {
      window.clearInterval(timer);
      timer = 0;
    }
  };
  const observer = new MutationObserver(sync);
  if (root) observer.observe(root, { attributes: true, attributeFilter: ["data-held"] });
  sync();
  return () => {
    if (timer) window.clearInterval(timer);
    observer.disconnect();
  };
}

/** A timeout that waits only while the presentation is playing. */
export function bindPlayDelay(ms: number, fire: () => void) {
  let frame = 0;
  let elapsed = 0;
  const stamp = { last: performance.now() };
  let stopped = false;
  const tick = (now: number) => {
    if (stopped) return;
    elapsed += playDelta(now, stamp);
    if (elapsed >= ms) fire();
    else frame = window.requestAnimationFrame(tick);
  };
  frame = window.requestAnimationFrame(tick);
  return () => {
    stopped = true;
    window.cancelAnimationFrame(frame);
  };
}

function advance(_node: HTMLElement | null, reduced: boolean, time: number, dt: number, duration: number, loop: boolean) {
  if (reduced || !demoMotion()) return time;
  const next = time + dt;
  if (next < duration) return next;
  return loop ? next - duration : duration;
}

/** A presentation clock. It holds while the demo is paused and shows the finished frame when motion is reduced. */
export function useExplainFrame(draw: ExplainDraw, duration: number) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let last = performance.now();
    let time = reduced ? Math.max(0, duration - 0.05) : 0;

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      time = advance(demoNode(canvas), reduced, time, dt, duration, true);
      const bounds = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, canvas.clientWidth || bounds.width);
      const height = Math.max(1, canvas.clientHeight || bounds.height);
      const bufferW = Math.round(width * dpr);
      const bufferH = Math.round(height * dpr);
      if (canvas.width !== bufferW || canvas.height !== bufferH) {
        canvas.width = bufferW;
        canvas.height = bufferH;
      }
      const ctx = canvas.getContext("2d");
      if (ctx && width > 2 && height > 2) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);
        draw(ctx, time, width, height);
      }
      frame = window.requestAnimationFrame(tick);
    };

    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [draw, duration]);

  return ref;
}

/** The same clock for a DOM replay. It stays on the last frame instead of looping. */
export function useExplainTime(duration: number, onTime: (time: number, node: HTMLElement) => void) {
  const ref = useRef<HTMLElement>(null);
  const onTimeRef = useRef(onTime);

  useEffect(() => {
    onTimeRef.current = onTime;
  });

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let last = performance.now();
    let time = reduced ? duration : 0;

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      time = advance(demoNode(node), reduced, time, dt, duration, false);
      onTimeRef.current(time, node);
      frame = window.requestAnimationFrame(tick);
    };

    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [duration]);

  return ref;
}

export function ramp(time: number, start: number, end: number) {
  if (time <= start) return 0;
  if (time >= end) return 1;
  const t = (time - start) / (end - start);
  return t * t * (3 - 2 * t);
}

export function phaseOn(time: number, start: number) {
  return time >= start ? 1 : 0;
}
