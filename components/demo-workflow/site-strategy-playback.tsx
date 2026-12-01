"use client";

import { useEffect, useRef, useState } from "react";
import { SiteWorkspace } from "@/components/site/site-workspace";
import styles from "@/components/demo-workflow/context-chapter.module.css";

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

/** Drives the live Site Strategy lab with the chapter cursor. */
export function SiteStrategyPlayback() {
  const root = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState({ x: 40, y: 40, hidden: true });

  useEffect(() => {
    const host = root.current;
    if (!host) return;
    let cancel = false;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, reduce ? Math.min(60, ms) : ms));

    const aim = async (target: HTMLElement, settle = 620) => {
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

    const layersReady = () => {
      const buttons = [...host.querySelectorAll<HTMLElement>('[aria-label="Analysis layers"] button')];
      return buttons.length >= 4 && buttons.every((node) => node.getAttribute("aria-pressed") === "true");
    };

    const run = async () => {
      const chapter = host.closest("article");
      while (!cancel && chapter && chapter.getAttribute("data-phase") !== "focused") {
        await sleep(40);
      }
      if (cancel) return;
      const analysis = await waitFor(() => byText(host, "button", "Site Analysis Data"), 12000);
      if (!analysis || cancel) return;
      setCursor((place) => ({ ...place, hidden: false }));
      await sleep(500);
      if (analysis.getAttribute("aria-pressed") !== "true") {
        await press(analysis, 400);
      } else {
        await aim(analysis, 400);
        await sleep(200);
      }

      const layersUntil = performance.now() + 6000;
      while (!cancel && !layersReady() && performance.now() < layersUntil) {
        await sleep(160);
      }
      await sleep(700);
      if (cancel) return;

      // Speed first so Regenerate does not remount morph at 1× then jump to 4×.
      const speed = await waitFor(() => byText(host, '[aria-label="Playback speed"] button', "4×"), 4000);
      if (speed && !cancel && speed.getAttribute("aria-pressed") !== "true") {
        await press(speed, 450);
      }
      if (cancel) return;

      const regenerate = await waitFor(() => {
        const button = byText(host, "button", "Regenerate");
        if (!button || button.hasAttribute("disabled")) return null;
        return button;
      }, 10000);
      if (!regenerate || cancel) return;
      await aim(regenerate, 720);
      if (cancel) return;
      regenerate.click();

      // Let the morph panel mount and the first recorded frame land before moving on.
      await waitFor(() => host.querySelector<HTMLElement>(".site-morph-panel"), 8000);
      await sleep(900);
      if (cancel) return;
      await waitFor(() => {
        const title = host.querySelector(".site-morph-title")?.textContent?.trim() ?? "";
        return title && title !== "Preparing" ? host.querySelector<HTMLElement>(".site-morph-title") : null;
      }, 20000);
      await sleep(600);
      if (cancel) return;

      await waitFor(() => {
        const title = host.querySelector(".site-morph-title")?.textContent?.trim() ?? "";
        const button = byText(host, "button", "Reveal Selected Network");
        return title === "Demonstration result" && button ? button : null;
      }, 95000);
      if (cancel) return;
      await sleep(900);
      if (cancel) return;
      const reveal = byText(host, "button", "Reveal Selected Network");
      if (!reveal) return;
      await press(reveal, 900);
      await waitFor(() => (byText(host, "button", "Reveal Selected Network") ? null : host.querySelector(".site-network-side")), 8000);
      if (cancel) return;
      await sleep(700);

      const program = byText(host, "button", "Programmatic Distribution");
      if (program && !cancel) {
        if (program.getAttribute("aria-pressed") !== "true") await press(program, 1400);
        else {
          await aim(program, 400);
          await sleep(600);
        }
      }
      if (cancel) return;

      const zoning = await waitFor(() => {
        const button = byText(host, "button", "Use for Zoning");
        if (!button || button.hasAttribute("disabled")) return null;
        return button;
      }, 6000);
      if (!zoning || cancel) return;
      const zoningLive = byText(host, "button", "Use for Zoning");
      if (!zoningLive || cancel) return;
      await press(zoningLive, 900);
      if (cancel) return;
      setCursor((place) => ({ ...place, hidden: true }));
    };

    void run();
    return () => {
      cancel = true;
    };
  }, []);

  return (
    <div ref={root} className={styles.host} data-part="strategy">
      <SiteWorkspace sheet="strategy" fit="site" openPlan planPad={1.42} />
      <span className={styles.cursor} data-hidden={cursor.hidden ? "true" : "false"} aria-hidden="true" style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}>
        <svg viewBox="0 0 18 22">
          <path d="M1 1v17l4.6-4.2 3.2 7 3-1.4-3.2-6.8 6.4-.2z" />
        </svg>
      </span>
    </div>
  );
}
