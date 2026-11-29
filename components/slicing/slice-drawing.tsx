"use client";

import { useEffect, useRef } from "react";
import { paperPoint, sectionKind } from "@/lib/presentation/building-orientation";
import { gazeCaption } from "@/lib/slicing/evaluated-slice";
import type { Contour, SlicePlaneRecord, SliceType } from "@/lib/slicing/types";
import styles from "./slicing-lab.module.css";

function spanOf(values: number[]) {
  if (values.length === 0) return 0;
  return Math.max(...values) - Math.min(...values);
}

function gazeMark(caption: string) {
  const match = /look (east|west|north|south|up|down)/.exec(caption);
  const marks = { east: "E", west: "W", north: "N", south: "S", up: "U", down: "D" };
  return match ? marks[match[1] as keyof typeof marks] : "W";
}

export function SliceDrawing({
  type,
  plane,
  contours,
  counts,
  solidFill,
  onSolidFill,
  fitToken,
  onFit,
  turn,
  onTurn,
  keepNormalSide,
  cutting,
}: {
  type: SliceType;
  plane: SlicePlaneRecord | null;
  contours: Contour[];
  counts: { closedLoops: number; holes: number; openChains: number; subjectContours: number; contextContours: number } | null;
  solidFill: boolean;
  onSolidFill: (value: boolean) => void;
  fitToken: number;
  onFit: () => void;
  turn: 0 | 90;
  onTurn: (value: 0 | 90) => void;
  keepNormalSide: boolean;
  cutting: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const draw = () => {
      const width = canvas.clientWidth || 1;
      const height = canvas.clientHeight || 1;
      canvas.width = width;
      canvas.height = height;
      context.fillStyle = "#000000";
      context.fillRect(0, 0, width, height);
      const fitted = contours.filter((contour) => contour.role === "subject");
      const framed = fitted.length > 0 ? fitted : contours;
      const mapped = framed.flatMap((contour) => contour.points.map((point) => paperPoint(type, point, plane?.normal ?? null, turn)));
      if (mapped.length === 0) return;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const point of mapped) {
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
      }
      const pad = 36;
      const worldW = Math.max(maxX - minX, 1);
      const worldH = Math.max(maxY - minY, 1);
      const scale = Math.min((width - pad * 2) / worldW, (height - pad * 2) / worldH);
      const offsetX = (width - worldW * scale) / 2;
      const offsetY = (height - worldH * scale) / 2;
      const project = (point: { x: number; y: number }) => ({
        x: offsetX + (point.x - minX) * scale,
        y: height - (offsetY + (point.y - minY) * scale),
      });
      if (solidFill) {
        context.beginPath();
        for (const contour of contours) {
          if (contour.role !== "subject" || !contour.closed || contour.points.length < 3) continue;
          contour.points.forEach((point, index) => {
            const paper = project(paperPoint(type, point, plane?.normal ?? null, turn));
            if (index === 0) context.moveTo(paper.x, paper.y);
            else context.lineTo(paper.x, paper.y);
          });
          context.closePath();
        }
        context.fillStyle = "rgba(242, 242, 238, 0.16)";
        context.fill("evenodd");
      }
      for (const contour of contours) {
        if (contour.points.length < 2) continue;
        context.beginPath();
        contour.points.forEach((point, index) => {
          const paper = project(paperPoint(type, point, plane?.normal ?? null, turn));
          if (index === 0) context.moveTo(paper.x, paper.y);
          else context.lineTo(paper.x, paper.y);
        });
        if (contour.closed) context.closePath();
        context.strokeStyle = contour.hole ? "#c77e5f" : contour.role === "context" ? "rgba(242,242,238,0.28)" : "#f2f2ee";
        context.lineWidth = contour.hole ? 1.5 : contour.role === "context" ? 1 : 1.8;
        context.stroke();
      }
      const bar = [10, 20, 50, 100, 200].reduce((best, feet) => (feet * scale < width * 0.28 ? feet : best), 10);
      const barWidth = bar * scale;
      context.strokeStyle = "#f2f2ee";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(pad, height - 22);
      context.lineTo(pad + barWidth, height - 22);
      context.moveTo(pad, height - 26);
      context.lineTo(pad, height - 18);
      context.moveTo(pad + barWidth, height - 26);
      context.lineTo(pad + barWidth, height - 18);
      context.stroke();
      context.fillStyle = "#f2f2ee";
      context.font = "12px Helvetica, Arial, sans-serif";
      context.fillText(`${bar} ft`, pad, height - 32);
      const kind = type === "horizontal" ? "plan" : sectionKind(plane?.normal ?? { x: 1, y: 0, z: 0 });
      const look = gazeMark(gazeCaption(type, plane?.normal ?? { x: 1, y: 0, z: 0 }, type === "vertical" && keepNormalSide));
      context.strokeStyle = "#c77e5f";
      context.fillStyle = "#f2f2ee";
      context.font = "12px Helvetica, Arial, sans-serif";
      context.beginPath();
      if (kind === "transverse") {
        context.moveTo(width - 78, 28);
        context.lineTo(width - 46, 28);
        context.moveTo(width - 52, 24);
        context.lineTo(width - 46, 28);
        context.lineTo(width - 52, 32);
        context.stroke();
        context.fillText("E", width - 40, 32);
        context.fillText(`look ${look}`, width - 92, 48);
      } else {
        context.moveTo(width - 78, 28);
        context.lineTo(width - 46, 28);
        context.moveTo(width - 52, 24);
        context.lineTo(width - 46, 28);
        context.lineTo(width - 52, 32);
        context.stroke();
        context.fillText("N", width - 40, 32);
        if (kind === "plan") {
          context.beginPath();
          context.moveTo(width - 78, 52);
          context.lineTo(width - 78, 28);
          context.moveTo(width - 82, 36);
          context.lineTo(width - 78, 28);
          context.lineTo(width - 74, 36);
          context.stroke();
          context.fillText("W", width - 96, 36);
        } else {
          context.fillText(`look ${look}`, width - 96, 48);
        }
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [contours, type, solidFill, fitToken, plane, turn, keepNormalSide]);

  const measured = contours.some((contour) => contour.role === "subject") ? contours.filter((contour) => contour.role === "subject") : contours;
  const east = measured.length ? spanOf(measured.flatMap((contour) => contour.points.map((point) => point.x))) : 0;
  const up = measured.length ? spanOf(measured.flatMap((contour) => contour.points.map((point) => point.y))) : 0;
  const north = measured.length ? spanOf(measured.flatMap((contour) => contour.points.map((point) => point.z))) : 0;

  const compass = gazeCaption(type, plane?.normal ?? { x: 1, y: 0, z: 0 }, type === "vertical" && keepNormalSide);
  return (
    <section className={`${styles.frame} ${styles.drawingFrame}`} aria-label="Slice drawing" data-compass={compass} data-turn={turn}>
      <header className={styles.frameHead}>
        <div className={styles.tools}>
          <p>{compass}</p>
          <button type="button" data-on={turn === 0} onClick={() => onTurn(0)}>0°</button>
          <button type="button" data-on={turn === 90} onClick={() => onTurn(90)}>90°</button>
          <button type="button" data-on={solidFill} onClick={() => onSolidFill(!solidFill)}>Fill</button>
          <button type="button" onClick={onFit}>Fit</button>
        </div>
        <h2>{type === "horizontal" ? "Floor plan" : "Section"}</h2>
      </header>
      <div className={styles.stage}>
        <canvas ref={canvasRef} className={styles.drawing} />
        {cutting ? <p className={styles.evaluating} role="status">Evaluating</p> : null}
      </div>
      <p className={styles.meta}>
        {plane ? `${plane.offsetFt.toFixed(1)} ft` : "Waiting for the cut"}
        {measured.length ? ` · ${measured.filter((contour) => contour.closed && !contour.hole).length} loops · ${measured.filter((contour) => contour.hole).length} openings` : counts ? " · 0 loops · 0 openings" : ""}
        {contours.length ? ` · span ${east.toFixed(1)} E × ${up.toFixed(1)} up × ${north.toFixed(1)} N ft` : ""}
      </p>
    </section>
  );
}
