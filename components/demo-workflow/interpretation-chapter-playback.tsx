"use client";

import { useEffect, useRef, useState } from "react";
import { ChunkLab } from "@/components/interpretation/chunk-lab";
import { DrawingStudio } from "@/components/drawing/drawing-studio";
import { demoMotion } from "@/components/demo-workflow/explain-clock";
import styles from "@/components/demo-workflow/context-chapter.module.css";

function sleep(host: HTMLElement, ms: number, cancelled: () => boolean) {
  return new Promise<void>((resolve) => {
    let elapsed = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (cancelled()) {
        resolve();
        return;
      }
      if (demoMotion(host)) elapsed += Math.min(40, now - last);
      last = now;
      if (elapsed >= ms) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

function place(root: HTMLElement, target: HTMLElement) {
  const box = root.getBoundingClientRect();
  const scale = box.width / root.offsetWidth || 1;
  const rect = target.getBoundingClientRect();
  return {
    x: (rect.left - box.left + rect.width * 0.72) / scale,
    y: (rect.top - box.top + rect.height * 0.62) / scale,
  };
}

function Cursor({ cursor }: { cursor: { x: number; y: number; hidden: boolean } }) {
  return (
    <span className={styles.cursor} data-hidden={cursor.hidden ? "true" : "false"} aria-hidden="true" style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}>
      <svg viewBox="0 0 18 22">
        <path d="M1 1v17l4.6-4.2 3.2 7 3-1.4-3.2-6.8 6.4-.2z" />
      </svg>
    </span>
  );
}

/** Chapter 07 page 02. The Architectural Interpretation Lab walks its three saved chunks. */
export function InterpretationLabPlayback() {
  const root = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState({ x: 48, y: 48, hidden: true });

  useEffect(() => {
    const host = root.current;
    if (!host) return undefined;
    let cancel = false;
    const stopped = () => cancel;
    const run = async () => {
      const started = performance.now();
      while (!cancel && performance.now() - started < 20000) {
        const selected = host.querySelector("[data-chunk-lab]")?.getAttribute("data-selected-chunk");
        if (selected) break;
        await sleep(host, 200, stopped);
      }
      const listed = [...host.querySelectorAll<HTMLButtonElement>("[data-chunk-lab] button[data-selected]")].slice(0, 3);
      for (const card of listed) {
        if (cancel) return;
        setCursor({ ...place(host, card), hidden: false });
        await sleep(host, 500, stopped);
        card.click();
        await sleep(host, 1600, stopped);
        const play = [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Play");
        if (play && !play.hasAttribute("disabled")) {
          setCursor({ ...place(host, play), hidden: false });
          await sleep(host, 400, stopped);
          play.click();
          await sleep(host, 5200, stopped);
          if (play.textContent?.trim() === "Pause") play.click();
        }
      }
    };
    void run();
    return () => {
      cancel = true;
    };
  }, []);

  return (
    <div ref={root} className={styles.host} data-part="interpretation-lab">
      <ChunkLab />
      <Cursor cursor={cursor} />
    </div>
  );
}

/** Chapter 07 page 03. The Drawing Lab opens the saved chunk sheets. Nothing is redrafted. */
export function SavedChunkDrawingPlayback() {
  const root = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState({ x: 48, y: 48, hidden: true });

  useEffect(() => {
    const host = root.current;
    if (!host) return undefined;
    let cancel = false;
    const stopped = () => cancel;
    const run = async () => {
      const started = performance.now();
      let rows: HTMLButtonElement[] = [];
      while (!cancel && performance.now() - started < 20000) {
        rows = [...host.querySelectorAll<HTMLButtonElement>("button[data-slice-id]")].filter((button) => (button.getAttribute("data-slice-id") ?? "").startsWith("chunk-"));
        if (rows.length > 0) break;
        await sleep(host, 200, stopped);
      }
      for (const row of rows) {
        if (cancel) return;
        const summary = row.closest("details")?.querySelector("summary");
        if (summary && !summary.parentElement?.hasAttribute("open")) summary.click();
        setCursor({ ...place(host, row), hidden: false });
        await sleep(host, 450, stopped);
        row.click();
        await sleep(host, 2800, stopped);
      }
    };
    void run();
    return () => {
      cancel = true;
    };
  }, []);

  return (
    <div ref={root} className={styles.host} data-part="chunk-drawings">
      <DrawingStudio retainRoute />
      <Cursor cursor={cursor} />
    </div>
  );
}
