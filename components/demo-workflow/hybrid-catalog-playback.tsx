"use client";

import { useEffect, useRef, useState } from "react";
import { HybridCatalogBoard } from "@/components/demo-workflow/hybrid-catalog-board";
import styles from "@/components/demo-workflow/context-chapter.module.css";

function point(root: HTMLElement, target: HTMLElement) {
  const box = root.getBoundingClientRect();
  const scale = box.width / root.offsetWidth || 1;
  const rect = target.getBoundingClientRect();
  return {
    x: (rect.left - box.left + rect.width * 0.62) / scale,
    y: (rect.top - box.top + rect.height * 0.55) / scale,
  };
}

function byText(root: ParentNode, selector: string, text: string) {
  return [...root.querySelectorAll<HTMLElement>(selector)].find((node) => (node.textContent || "").trim() === text) ?? null;
}

/** Workspace, then Lobby with shrink wrap on the middle model, then Mixed Program. */
export function HybridCatalogPlayback() {
  const root = useRef<HTMLDivElement>(null);
  const cursorNode = useRef<HTMLSpanElement>(null);
  const [cursor, setCursor] = useState({ x: 48, y: 48, hidden: true, drag: false, press: false });

  useEffect(() => {
    const host = root.current;
    if (!host) return;
    let cancel = false;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, reduce ? 40 : ms));
    const hold = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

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
      await hold(160);
      if (!cancel) target.click();
      await hold(40);
      delete target.dataset.simPress;
      if (!cancel) setCursor((place) => ({ ...place, press: false }));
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

    const cardAt = (index: number) => host.querySelectorAll("article")[index] ?? null;
    const canvasAt = (index: number) => cardAt(index)?.querySelector("canvas") ?? null;

    const waitCard = async (index: number, previous: Element | null) => {
      const until = performance.now() + 12000;
      while (!cancel && performance.now() < until) {
        const canvas = canvasAt(index);
        if (canvas && canvas !== previous) return canvas.parentElement;
        await sleep(40);
      }
      const canvas = canvasAt(index);
      return canvas && canvas !== previous ? canvas.parentElement : null;
    };

    const tipped = new WeakSet<HTMLElement>();

    const turn = async (orbit: HTMLElement) => {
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
      const box = orbit.getBoundingClientRect();
      const startX = box.left + box.width * 0.46;
      const startY = box.top + box.height * 0.58;
      // Drag up ~96px: pitch -0.95 moves to about -0.18, a frontal view instead of the top.
      const lift = 96;
      // Almost 270° at 0.008 rad per pixel.
      const spin = (260 * Math.PI) / 180 / 0.008;
      show(startX, startY);
      const pointer = (type: string, clientX: number, clientY: number, buttons = 0) => {
        orbit.dispatchEvent(new PointerEvent(type, {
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
      const glide = async (fromX: number, fromY: number, toX: number, toY: number, steps: number) => {
        for (let step = 1; step <= steps; step += 1) {
          if (cancel) return;
          const t = step / steps;
          const x = fromX + (toX - fromX) * t;
          const y = fromY + (toY - fromY) * t;
          pointer("pointermove", x, y, 1);
          show(x, y);
          await sleep(reduce ? 24 : 88);
        }
      };
      pointer("pointerdown", startX, startY, 1);
      let handY = startY;
      if (!tipped.has(orbit)) {
        tipped.add(orbit);
        handY = startY - lift;
        await glide(startX, startY, startX, handY, reduce ? 3 : 12);
      }
      if (!cancel) await glide(startX, handY, startX + spin, handY, reduce ? 4 : 34);
      pointer("pointerup", startX + spin, handY);
      setCursor((place) => ({ ...place, drag: false }));
      await sleep(220);
    };

    const run = async () => {
      const workspace = await waitFor(() => byText(host, "button", "Workspace + Workspace"), 12000);
      if (!workspace || cancel) return;
      setCursor((place) => ({ ...place, hidden: false }));
      await clickControl(workspace);
      if (cancel) return;
      const firstCard = cardAt(0);
      if (firstCard) void aim(firstCard);
      const first = await waitCard(0, null);
      if (first) await turn(first);
      if (cancel) return;

      const lobby = byText(host, "button", "Lobby + Lobby");
      if (!lobby || cancel) return;
      const lobbyBefore = [0, 1, 2].map((index) => canvasAt(index));
      await clickControl(lobby);
      if (cancel) return;
      for (let index = 0; index < 3; index += 1) {
        if (cancel) return;
        const card = cardAt(index);
        if (card) void aim(card);
        const orbit = await waitCard(index, lobbyBefore[index] ?? null);
        if (orbit) await turn(orbit);
      }
      if (cancel) return;

      const wrap = await waitFor(() => byText(host, "button", "Shrink wrap Off"), 4000);
      if (!wrap || cancel) return;
      await clickControl(wrap);
      if (cancel) return;
      await waitFor(() => byText(host, "button", "Shrink wrap On"), 4000);
      if (cancel) return;
      const wrappedCard = cardAt(1);
      if (wrappedCard) void aim(wrappedCard);
      await sleep(80);
      const wrapped = canvasAt(1)?.parentElement ?? null;
      if (wrapped) await turn(wrapped);
      if (cancel) return;

      const wrapOn = await waitFor(() => byText(host, "button", "Shrink wrap On"), 4000);
      if (!wrapOn || cancel) return;
      await clickControl(wrapOn);
      if (cancel) return;
      await waitFor(() => byText(host, "button", "Shrink wrap Off"), 4000);
      if (cancel) return;

      const mixed = byText(host, "button", "Mixed Program");
      if (!mixed || cancel) return;
      const mixedBefore = canvasAt(1);
      await clickControl(mixed);
      if (cancel) return;
      const mixedCard = cardAt(1);
      if (mixedCard) void aim(mixedCard);
      const mixedModel = await waitCard(1, mixedBefore);
      if (mixedModel) await turn(mixedModel);
      if (!cancel) setCursor((place) => ({ ...place, hidden: true, drag: false, press: false }));
    };

    void run();
    return () => {
      cancel = true;
    };
  }, []);

  return (
    <div ref={root} className={styles.host} data-part="hybrid-catalog">
      <HybridCatalogBoard />
      <span ref={cursorNode} className={styles.cursor} data-hidden={cursor.hidden ? "true" : "false"} data-drag={cursor.drag ? "true" : "false"} data-press={cursor.press ? "true" : "false"} aria-hidden="true" style={{ transform: `translate(${cursor.x}px, ${cursor.y}px)` }}>
        <svg viewBox="0 0 18 22">
          <path d="M1 1v17l4.6-4.2 3.2 7 3-1.4-3.2-6.8 6.4-.2z" />
        </svg>
      </span>
    </div>
  );
}
