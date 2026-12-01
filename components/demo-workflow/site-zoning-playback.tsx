"use client";

import { useEffect, useRef, useState } from "react";
import { SiteWorkspace } from "@/components/site/site-workspace";
import styles from "@/components/demo-workflow/context-chapter.module.css";

/** Pocket faces stagger by 0.09s and fill in 0.28s. Assignment regions stagger by 0.08s. */
const DETECT_HOLD_MS = 5200;
const ASSIGN_HOLD_MS = 8800;
const VOLUME_HOLD_MS = 6400;

function point(root: HTMLElement, target: HTMLElement) {
  const box = root.getBoundingClientRect();
  const scale = box.width / root.offsetWidth || 1;
  const rect = target.getBoundingClientRect();
  return {
    x: (rect.left - box.left + rect.width * 0.72) / scale,
    y: (rect.top - box.top + rect.height * 0.58) / scale,
  };
}

function byText(root: ParentNode, selector: string, text: string) {
  return [...root.querySelectorAll<HTMLElement>(selector)].find((node) => (node.textContent || "").trim() === text) ?? null;
}

/** Drives the live Zoning lab: detect pockets, assign program, then raise the 3D massing. */
export function SiteZoningPlayback() {
  const root = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState({ x: 40, y: 40, hidden: true });

  useEffect(() => {
    const host = root.current;
    if (!host) return;
    let cancel = false;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, reduce ? Math.min(80, ms) : ms));

    const aim = async (target: HTMLElement, settle = 400) => {
      setCursor({ ...point(host, target), hidden: false });
      await sleep(settle);
    };

    const press = async (target: HTMLElement, after = 700) => {
      if (cancel) return;
      await aim(target);
      if (cancel) return;
      target.click();
      await sleep(after);
    };

    const waitFor = async (find: () => HTMLElement | null, ms: number) => {
      const until = performance.now() + ms;
      while (!cancel && performance.now() < until) {
        const node = find();
        if (node) return node;
        await sleep(120);
      }
      return find();
    };

    const waitTitle = async (text: string, ms: number) => {
      const until = performance.now() + ms;
      while (!cancel && performance.now() < until) {
        const title = host.querySelector(".site-morph-title")?.textContent?.trim() ?? "";
        if (title === text) return true;
        await sleep(120);
      }
      return (host.querySelector(".site-morph-title")?.textContent?.trim() ?? "") === text;
    };

    const run = async () => {
      const detect = await waitFor(() => byText(host, "button", "Detect Spatial Pockets"), 20000);
      if (!detect || cancel) return;
      setCursor((place) => ({ ...place, hidden: false }));
      await sleep(400);
      if (cancel) return;
      await press(detect, 300);
      await waitTitle("Detect Spatial Pockets", 8000);
      if (cancel) return;
      await sleep(DETECT_HOLD_MS);
      if (cancel) return;

      const assign = byText(host, "button", "Architectural Assignment");
      if (!assign || cancel) return;
      await press(assign, 300);
      await waitTitle("Architectural Assignment", 8000);
      if (cancel) return;

      const show3d = await waitFor(() => byText(host, "button", "Show 3D Zoning"), 8000);
      if (!show3d || cancel) return;
      await sleep(ASSIGN_HOLD_MS);
      if (cancel) return;

      const live3d = byText(host, "button", "Show 3D Zoning");
      if (!live3d || cancel) return;
      await press(live3d, 250);
      await sleep(VOLUME_HOLD_MS);
      if (cancel) return;
      setCursor((place) => ({ ...place, hidden: true }));
    };

    void run();
    return () => {
      cancel = true;
    };
  }, []);

  return (
    <div ref={root} className={styles.host} data-part="zoning">
      <SiteWorkspace sheet="zoning" fit="site" zoningPace={2.2} />
      <span className={styles.cursor} data-hidden={cursor.hidden ? "true" : "false"} aria-hidden="true" style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}>
        <svg viewBox="0 0 18 22">
          <path d="M1 1v17l4.6-4.2 3.2 7 3-1.4-3.2-6.8 6.4-.2z" />
        </svg>
      </span>
    </div>
  );
}
