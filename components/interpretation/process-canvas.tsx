"use client";

import { useEffect, useRef } from "react";
import { WebGLRenderer } from "three";
import { paintStill, renderDraw, type DrawLine, type DrawMode, type DrawPart } from "@/components/interpretation/process-draw";

export function ProcessStill({
  parts,
  lines = [],
  mode,
  yaw = 0.78,
  pitch = 0.46,
}: {
  parts: readonly DrawPart[];
  lines?: readonly DrawLine[];
  mode: DrawMode;
  yaw?: number;
  pitch?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const signature = parts.map((part) => part.id).join("|") + lines.map((line) => line.id).join("|") + mode;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let frame = 0;
    let tries = 0;
    const paint = () => {
      tries += 1;
      const painted = paintStill(canvas, parts, lines, mode, yaw, pitch);
      if (!painted && tries < 10) frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [lines, mode, parts, pitch, signature, yaw]);

  return <canvas ref={canvasRef} />;
}

export function ProcessLive({
  parts,
  lines = [],
  frameParts,
  mode,
}: {
  parts: readonly DrawPart[];
  lines?: readonly DrawLine[];
  frameParts: readonly DrawPart[];
  mode: DrawMode;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const yaw = useRef(mode === "sequence" ? 0.12 : 0.74);
  const pitch = useRef(mode === "sequence" ? 0.48 : 0.46);
  const distance = useRef(mode === "orbit" ? 0.92 : 1);
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const partsRef = useRef(parts);
  const linesRef = useRef(lines);
  const frameRef = useRef(frameParts);
  partsRef.current = parts;
  linesRef.current = lines;
  frameRef.current = frameParts;
  const signature = parts.map((part) => `${part.id}:${part.positions.length}:${part.slot ?? ""}`).join("|")
    + lines.map((line) => line.id).join("|");
  const signatureRef = useRef("");
  signatureRef.current = signature;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
    } catch {
      return;
    }
    renderer.setClearColor(0x000000, 1);
    let built = "";
    const draw = () => {
      const width = Math.max(2, canvas.clientWidth);
      const height = Math.max(2, canvas.clientHeight);
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      const next = `${signatureRef.current}:${width}:${height}:${yaw.current.toFixed(3)}:${pitch.current.toFixed(3)}:${distance.current.toFixed(3)}`;
      if (next === built) return;
      built = next;
      renderer.setPixelRatio(ratio);
      renderDraw(
        renderer,
        partsRef.current,
        linesRef.current,
        mode,
        Math.floor(width * ratio),
        Math.floor(height * ratio),
        yaw.current,
        pitch.current,
        distance.current,
        frameRef.current,
      );
    };
    let frame = requestAnimationFrame(function loop() {
      frame = requestAnimationFrame(loop);
      draw();
    });
    const pointer = (event: PointerEvent) => {
      if (mode === "sequence") return;
      const start = drag.current;
      if (!start) return;
      yaw.current = start.yaw - (event.clientX - start.x) * 0.008;
      pitch.current = Math.max(0.12, Math.min(1.15, start.pitch + (event.clientY - start.y) * 0.006));
    };
    const down = (event: PointerEvent) => {
      drag.current = { x: event.clientX, y: event.clientY, yaw: yaw.current, pitch: pitch.current };
      canvas.setPointerCapture(event.pointerId);
    };
    const up = (event: PointerEvent) => {
      drag.current = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      distance.current = Math.min(2.4, Math.max(0.55, distance.current * (event.deltaY > 0 ? 1.06 : 0.94)));
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", pointer);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", pointer);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
      renderer.dispose();
    };
  }, [mode]);

  return <canvas ref={canvasRef} />;
}
