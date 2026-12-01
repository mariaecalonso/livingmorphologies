"use client";

import { useEffect, useRef, useState } from "react";
import { preloadPresentationRenders, RenderPresentation } from "@/components/render/render-lab";
import { demoMotion } from "@/components/demo-workflow/explain-clock";
import styles from "@/components/demo-workflow/context-chapter.module.css";

type Beat = {
  selector: string;
  text?: string;
  label?: string;
  click?: boolean;
  ms: number;
};

/** Walk the live Rendering presentation: Exterior, then Next through the catalogue, then Interior and Details. */
const BEATS: Beat[] = [
  { selector: '[aria-label="Renders"] button', text: "Exterior", click: true, ms: 1600 },
  ...Array.from({ length: 8 }, () => ({ selector: 'button[aria-label="Next"]', click: true, ms: 2200 })),
  { selector: '[aria-label="Renders"] button', text: "Interior", click: true, ms: 1800 },
  { selector: '[aria-label="Renders"] button', text: "Details", click: true, ms: 1800 },
  { selector: '[aria-label="Renders"] button', text: "All", click: true, ms: 1600 },
  ...Array.from({ length: 6 }, () => ({ selector: 'button[aria-label="Next"]', click: true, ms: 2200 })),
];

function find(root: ParentNode, beat: Beat) {
  const nodes = [...root.querySelectorAll<HTMLElement>(beat.selector)];
  const matched = beat.text
    ? nodes.filter((node) => node.textContent?.trim() === beat.text)
    : nodes;
  return matched[0] ?? null;
}

function point(root: HTMLElement, target: HTMLElement) {
  const box = root.getBoundingClientRect();
  const scale = box.width / root.offsetWidth || 1;
  const rect = target.getBoundingClientRect();
  return {
    x: (rect.left - box.left + rect.width * 0.72) / scale,
    y: (rect.top - box.top + rect.height * 0.62) / scale,
  };
}

/** Drives the Rendering lab presentation with the chapter cursor. The catalogue stays the source. */
if (typeof window !== "undefined") void preloadPresentationRenders();

export function RenderingPlayback() {
  const root = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState({ x: 36, y: 36, hidden: true });

  useEffect(() => {
    void preloadPresentationRenders();
    const host = root.current;
    if (!host) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let cancel = false;
    const sleep = (ms: number) => new Promise<void>((resolve) => {
      let elapsed = 0;
      let last = performance.now();
      const tick = (now: number) => {
        if (cancel) {
          resolve();
          return;
        }
        if (demoMotion(host)) elapsed += Math.min(40, now - last);
        last = now;
        if (elapsed >= (reduce ? Math.min(80, ms) : ms)) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    const run = async () => {
      const started = performance.now();
      while (!cancel && performance.now() - started < 12000) {
        const picture = host.querySelector<HTMLImageElement>("img[data-on='true']") ?? host.querySelector("img");
        if (picture && picture.complete && picture.naturalWidth > 0) break;
        await new Promise((resolve) => window.setTimeout(resolve, 80));
      }
      setCursor((place) => ({ ...place, hidden: false }));
      while (!cancel) {
        for (const beat of BEATS) {
          if (cancel) return;
          const target = find(host, beat);
          if (!target || target.hasAttribute("disabled")) continue;
          setCursor({ ...point(host, target), hidden: false });
          if (!reduce) await sleep(680);
          if (cancel) return;
          if (beat.click) target.click();
          await sleep(beat.ms);
        }
      }
    };
    void run();
    return () => {
      cancel = true;
    };
  }, []);

  return (
    <div ref={root} className={styles.host} data-part="rendering">
      <RenderPresentation embedded />
      <span className={styles.cursor} data-hidden={cursor.hidden ? "true" : "false"} aria-hidden="true" style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}>
        <svg viewBox="0 0 18 22">
          <path d="M1 1v17l4.6-4.2 3.2 7 3-1.4-3.2-6.8 6.4-.2z" />
        </svg>
      </span>
    </div>
  );
}
