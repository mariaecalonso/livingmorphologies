"use client";

import { useEffect, useRef, useState } from "react";
import "@/app/lab/hybrid/skill4-interface.css";
import { FinalClusterProcess } from "@/components/hybrid/final-cluster-process";
import { HybridState } from "@/components/hybrid/hybrid-state";
import styles from "@/components/demo-workflow/context-chapter.module.css";

/** A little faster than the lab's 30s field reveal. The lab page keeps its own pace. */
const REVEAL_MS = 18000;

function point(root: HTMLElement, target: HTMLElement) {
  const box = root.getBoundingClientRect();
  const scale = box.width / root.offsetWidth || 1;
  const rect = target.getBoundingClientRect();
  return {
    x: (rect.left - box.left + rect.width * 0.62) / scale,
    y: (rect.top - box.top + rect.height * 0.55) / scale,
  };
}

function menuButton(root: ParentNode, label: string) {
  const field = [...root.querySelectorAll<HTMLElement>(".hybrid-generation-field")].find((node) => node.querySelector("span")?.textContent?.trim() === label);
  return field?.querySelector<HTMLButtonElement>("button.hybrid-generation-menu") ?? null;
}

function optionButton(root: ParentNode, label: string, text: string) {
  return [...root.querySelectorAll<HTMLButtonElement>(`[aria-label="${label}"] button`)].find((node) => node.textContent?.trim() === text) ?? null;
}

/** Drives the live Hybrid Cluster process with the chapter cursor. */
export function HybridSimulationPlayback() {
  const root = useRef<HTMLDivElement>(null);
  const cursorNode = useRef<HTMLSpanElement>(null);
  const [cursor, setCursor] = useState({ x: 48, y: 48, hidden: true, drag: false, press: false });

  useEffect(() => {
    const host = root.current;
    if (!host) return;
    let cancel = false;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, reduce ? 40 : ms));

    const hold = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

    const aim = async (target: HTMLElement) => {
      setCursor({ ...point(host, target), hidden: false, drag: false, press: false });
      const node = cursorNode.current;
      if (!node) {
        await hold(760);
        return;
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          node.removeEventListener("transitionend", onEnd);
          window.clearTimeout(timer);
          resolve();
        };
        const onEnd = (event: TransitionEvent) => {
          if (event.target === node && event.propertyName === "transform") done();
        };
        node.addEventListener("transitionend", onEnd);
        const timer = window.setTimeout(done, 860);
      });
    };

    const clickControl = async (target: HTMLElement) => {
      await aim(target);
      if (cancel) return;
      setCursor((place) => ({ ...place, press: true }));
      target.dataset.simPress = "true";
      await hold(220);
      if (!cancel) target.click();
      await hold(180);
      delete target.dataset.simPress;
      if (!cancel) setCursor((place) => ({ ...place, press: false }));
    };

    const orbit = async (canvas: HTMLCanvasElement) => {
      const hostBox = () => host.getBoundingClientRect();
      const scale = () => hostBox().width / host.offsetWidth || 1;
      const show = (clientX: number, clientY: number) => {
        const box = hostBox();
        setCursor({
          x: (clientX - box.left) / scale(),
          y: (clientY - box.top) / scale(),
          hidden: false,
          drag: true,
          press: false,
        });
      };
      const box = canvas.getBoundingClientRect();
      const startX = box.left + box.width * 0.46;
      const startY = box.top + box.height * 0.52;
      show(startX, startY);
      await sleep(180);
      const pointer = (type: string, clientX: number, clientY: number, buttons = 0) => {
        canvas.dispatchEvent(new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          buttons,
        }));
      };
      pointer("pointerdown", startX, startY, 1);
      const steps = 16;
      for (let step = 1; step <= steps; step += 1) {
        if (cancel) return;
        const x = startX + (step / steps) * Math.min(160, box.width * 0.34);
        const y = startY - Math.sin((step / steps) * Math.PI) * 28;
        pointer("pointermove", x, y, 1);
        show(x, y);
        await sleep(46);
      }
      pointer("pointerup", startX + Math.min(160, box.width * 0.34), startY);
      const zoomAtX = startX + 24;
      const zoomAtY = startY;
      for (let step = 0; step < 7; step += 1) {
        if (cancel) return;
        show(zoomAtX, zoomAtY);
        canvas.dispatchEvent(new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY: -110,
          clientX: zoomAtX,
          clientY: zoomAtY,
        }));
        await sleep(80);
      }
      setCursor((place) => ({ ...place, drag: false }));
    };

    const run = async () => {
      let category: HTMLButtonElement | null = null;
      const opened = performance.now();
      while (!cancel && performance.now() - opened < 8000) {
        category = menuButton(host, "Category");
        if (category) break;
        await sleep(120);
      }
      if (!category || cancel) return;
      setCursor((place) => ({ ...place, hidden: false }));

      const choose = async (label: string, text: string) => {
        const menu = menuButton(host, label);
        if (!menu || cancel) return;
        if (menu.getAttribute("aria-expanded") !== "true") {
          await clickControl(menu);
          if (cancel) return;
          await sleep(180);
        }
        const choice = optionButton(host, label, text);
        if (!choice || cancel) return;
        await clickControl(choice);
      };

      await choose("Category", "Lobby + Gathering");
      if (cancel) return;
      await choose("Size", "3");
      if (cancel) return;

      const grow = [...host.querySelectorAll<HTMLButtonElement>(".hybrid-generation-actions .hybrid-generate")].find((node) => node.textContent?.includes("Grow"));
      if (grow && !cancel) await clickControl(grow);

      const grownUntil = performance.now() + 28000;
      while (!cancel && performance.now() < grownUntil) {
        const generate = host.querySelector<HTMLButtonElement>(".hybrid-som button.hybrid-generate");
        const growing = [...host.querySelectorAll(".hybrid-generation-actions .hybrid-generate")].some((node) => node.textContent?.includes("Growing"));
        if (generate && !generate.disabled && !growing) break;
        await sleep(140);
      }
      if (cancel) return;

      const canvas = host.querySelector<HTMLCanvasElement>("canvas.hybrid-stage-canvas");
      if (canvas) await orbit(canvas);
      if (cancel) return;

      let generate = host.querySelector<HTMLButtonElement>(".hybrid-som button.hybrid-generate");
      if (!generate) return;
      for (let attempt = 0; attempt < 4 && !cancel; attempt += 1) {
        generate = host.querySelector<HTMLButtonElement>(".hybrid-som button.hybrid-generate");
        if (!generate || generate.disabled) {
          await sleep(500);
          continue;
        }
        await clickControl(generate);
        await sleep(200);
        if ((generate.textContent ?? "").includes("Generating") || (generate.textContent ?? "").includes("/25")) break;
      }

      const doneUntil = performance.now() + 40000;
      let sawRun = false;
      while (!cancel && performance.now() < doneUntil) {
        const label = host.querySelector(".hybrid-som button.hybrid-generate")?.textContent ?? "";
        const units = host.querySelector(".hybrid-som-mini .hybrid-units")?.textContent ?? "";
        if (label.includes("Generating") || label.includes("/25")) sawRun = true;
        if (sawRun && !label.includes("Generating") && !label.includes("/25") && units.includes("sealed")) break;
        await sleep(160);
      }
      if (cancel) return;
      const after = host.querySelector<HTMLCanvasElement>("canvas.hybrid-stage-canvas");
      if (after) await orbit(after);
    };

    void run();
    return () => {
      cancel = true;
    };
  }, []);

  return (
    <HybridState>
      <div ref={root} className={styles.host} data-part="hybrid-simulation">
        <FinalClusterProcess revealBudgetMs={REVEAL_MS} />
        <span ref={cursorNode} className={styles.cursor} data-hidden={cursor.hidden ? "true" : "false"} data-drag={cursor.drag ? "true" : "false"} data-press={cursor.press ? "true" : "false"} aria-hidden="true" style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}>
          <svg viewBox="0 0 18 22">
            <path d="M1 1v17l4.6-4.2 3.2 7 3-1.4-3.2-6.8 6.4-.2z" />
          </svg>
        </span>
      </div>
    </HybridState>
  );
}
