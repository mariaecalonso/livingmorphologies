"use client";

import { useEffect, useRef, useState } from "react";
import { DrawingStudio, type EmbeddedDrawingSheet } from "@/components/drawing/drawing-studio";
import { SlicingLab } from "@/components/slicing/slicing-lab";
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

function setRange(input: HTMLInputElement, value: number) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, String(value));
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function buttonNamed(host: ParentNode, name: string) {
  return [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === name) ?? null;
}

function rangeNamed(host: ParentNode, name: string) {
  const label = [...host.querySelectorAll("label")].find((node) => node.textContent?.trim().startsWith(name));
  return label?.querySelector<HTMLInputElement>("input[type='range']") ?? null;
}

/** Chapter 07 slicing page. The Slicing lab cuts the selected chunk, horizontal then transverse. Nothing is saved. */
export function InterpretationSlicingPlayback() {
  const root = useRef<HTMLDivElement>(null);
  const [ids, setIds] = useState<string[] | null>(null);
  const [note, setNote] = useState("Reading the selected chunk…");
  const [cursor, setCursor] = useState({ x: 48, y: 48, hidden: true });

  useEffect(() => {
    let live = true;
    void fetch("/api/demo/interpretation-process", { cache: "no-store" })
      .then((response) => response.json() as Promise<{ error?: string; focus?: { id: string }[] }>)
      .then((body) => {
        if (!live) return;
        const next = (body.focus ?? []).map((item) => item.id);
        if (body.error || next.length === 0) {
          setNote(body.error || "The selected chunk is not available.");
          return;
        }
        setIds(next);
        setNote("");
      })
      .catch(() => {
        if (live) setNote("The selected chunk could not be read.");
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const host = root.current;
    if (!host || !ids) return undefined;
    let cancel = false;
    const stopped = () => cancel;
    const run = async () => {
      const lab = () => host.querySelector<HTMLElement>("[data-slicing-source]");
      const started = performance.now();
      while (!cancel && performance.now() - started < 90000) {
        if (lab()?.getAttribute("data-slicing-simulation") === "ready") break;
        await sleep(host, 200, stopped);
      }
      const ready = lab();
      if (!ready || cancel) return;
      const settle = async () => {
        const began = performance.now();
        while (!cancel && performance.now() - began < 20000) {
          if (lab()?.getAttribute("data-cutting") !== "true") return;
          await sleep(host, 180, stopped);
        }
      };
      await settle();
      const minY = Number(ready.getAttribute("data-chunk-min-y"));
      const maxY = Number(ready.getAttribute("data-chunk-max-y"));
      const station = Number(ready.getAttribute("data-chunk-station"));
      for (const portion of [0.34, 0.5, 0.66]) {
        if (cancel) return;
        const slider = rangeNamed(host, "Elevation");
        if (!slider) break;
        setCursor({ ...place(host, slider), hidden: false });
        setRange(slider, minY + (maxY - minY) * portion);
        await sleep(host, 1600, stopped);
        await settle();
      }
      const transverse = buttonNamed(host, "Transverse");
      if (transverse && !cancel) {
        setCursor({ ...place(host, transverse), hidden: false });
        await sleep(host, 500, stopped);
        transverse.click();
        await sleep(host, 400, stopped);
        const slider = rangeNamed(host, "Station");
        if (slider && Number.isFinite(station)) {
          setCursor({ ...place(host, slider), hidden: false });
          setRange(slider, station);
          await sleep(host, 1800, stopped);
          await settle();
        }
      }
    };
    void run();
    return () => {
      cancel = true;
    };
  }, [ids]);

  return (
    <div ref={root} className={styles.host} data-part="interpretation-slice">
      {ids ? <SlicingLab simulation={{ elementIds: ids }} /> : <p className={styles.title}>{note}</p>}
      <Cursor cursor={cursor} />
    </div>
  );
}

/** Chapter 07 drawing page. The Drawing lab opens the chunk section, then the plan, and the presentation pauses on the plan. */
export function InterpretationDrawingPlayback() {
  const root = useRef<HTMLDivElement>(null);
  const [sheets, setSheets] = useState<EmbeddedDrawingSheet[] | null>(null);
  const [note, setNote] = useState("Reading the selected chunk…");
  const [cursor, setCursor] = useState({ x: 48, y: 48, hidden: true });

  useEffect(() => {
    let live = true;
    void fetch("/api/demo/interpretation-process", { cache: "no-store" })
      .then((response) => response.json() as Promise<{ error?: string; focus?: { id: string }[] }>)
      .then(async (body) => {
        const elementIds = (body.focus ?? []).map((item) => item.id);
        if (!live) return;
        if (body.error || elementIds.length === 0) {
          setNote(body.error || "The selected chunk is not available.");
          return;
        }
        const response = await fetch("/api/demo/interpretation-drawings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ elementIds }),
        });
        const drafted = await response.json() as { error?: string; sheets?: EmbeddedDrawingSheet[] };
        if (!live) return;
        if (!response.ok || !drafted.sheets?.length) {
          setNote(drafted.error || "The chunk drawings could not be drafted.");
          return;
        }
        setSheets(drafted.sheets);
        setNote("");
      })
      .catch(() => {
        if (live) setNote("The chunk drawings could not be drafted.");
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const host = root.current;
    if (!host || !sheets) return undefined;
    let cancel = false;
    const stopped = () => cancel;
    const run = async () => {
      const started = performance.now();
      while (!cancel && performance.now() - started < 20000) {
        if (host.querySelector("svg")) break;
        await sleep(host, 150, stopped);
      }
      if (cancel) return;
      await sleep(host, 7000, stopped);
      const summary = [...host.querySelectorAll("summary")].find((node) => node.textContent?.trim() === "Floor plans");
      if (summary) {
        setCursor({ ...place(host, summary), hidden: false });
        await sleep(host, 500, stopped);
        if (!summary.parentElement?.hasAttribute("open")) summary.click();
      }
      const plan = host.querySelector<HTMLButtonElement>("button[data-slice-id='chunk-plan']");
      if (plan && !cancel) {
        setCursor({ ...place(host, plan), hidden: false });
        await sleep(host, 600, stopped);
        plan.click();
        await sleep(host, 4200, stopped);
      }
      if (!cancel) document.querySelector<HTMLButtonElement>("[data-demo-root] button[aria-label='Pause presentation']")?.click();
    };
    void run();
    return () => {
      cancel = true;
    };
  }, [sheets]);

  return (
    <div ref={root} className={styles.host} data-part="interpretation-drawings">
      {sheets ? <DrawingStudio embeddedSheets={sheets} /> : <p className={styles.title}>{note}</p>}
      <Cursor cursor={cursor} />
    </div>
  );
}
