"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { JunctionCamera } from "@/lib/interpretation/experiment/junction-soften";
import styles from "./junction-study.module.css";

type MeshPayload = { id: string; positions: string; indices: string };

export type JunctionPayload = {
  pair: readonly [string, string];
  reason: string;
  states: { id: string; label: string; meshes: MeshPayload[] }[];
  seam: string;
  camera: JunctionCamera;
  metrics: {
    seamVertices: number;
    seamGapFt: number;
    seamGapAfterSofteningFt: number;
    silhouetteDeltaFt: { junction: [number, number]; softened: [number, number] };
    outsideBandMaxMoveFt: number;
    featureMoveFt: { outsideContact: [number, number]; insideContact: [number, number] };
    groundShiftFt: [number, number];
  };
};

function decode(value: string, bytes: 2 | 4) {
  const binary = atob(value);
  const raw = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) raw[index] = binary.charCodeAt(index);
  return bytes === 4 ? new Float32Array(raw.buffer) : new Uint32Array(raw.buffer);
}

type Aim = { yaw: number; pitch: number; distance: number };
type Orbit = { aim: Aim; home: number; listeners: Set<() => void> };

function notify(orbit: Orbit) {
  orbit.listeners.forEach((listener) => listener());
}

function place(camera: THREE.PerspectiveCamera, look: [number, number, number], aim: Aim) {
  camera.position.set(
    look[0] + aim.distance * Math.cos(aim.pitch) * Math.sin(aim.yaw),
    look[1] + aim.distance * Math.sin(aim.pitch),
    look[2] + aim.distance * Math.cos(aim.pitch) * Math.cos(aim.yaw),
  );
  camera.lookAt(look[0], look[1], look[2]);
  camera.updateMatrixWorld();
}

function Pane({
  label,
  meshes,
  seam,
  camera,
  orbit,
  mode,
}: {
  label: string;
  meshes: MeshPayload[];
  seam: string;
  camera: JunctionCamera;
  orbit: Orbit;
  mode: "oblique" | "section";
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.setClearColor(0x000000, 1);
    renderer.localClippingEnabled = mode === "section";
    const shot = new THREE.PerspectiveCamera(32, 1, 0.2, 4000);
    place(shot, camera.look, orbit.aim);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 0.72));
    const sun = new THREE.DirectionalLight(0xfff4ea, 1.05);
    sun.position.set(30, 80, 20);
    scene.add(sun);
    const clip = mode === "section"
      ? [new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...camera.section.normal), new THREE.Vector3(...camera.look))]
      : [];
    const colors = [0xd8d4cc, 0xc77e5f];
    meshes.forEach((mesh, ordinal) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(decode(mesh.positions, 4), 3));
      geometry.setIndex(new THREE.BufferAttribute(decode(mesh.indices, 2), 1));
      geometry.computeVertexNormals();
      const material = new THREE.MeshStandardMaterial({
        color: colors[ordinal] ?? 0xd8d4cc,
        roughness: 0.72,
        metalness: 0,
        side: THREE.DoubleSide,
        clippingPlanes: clip,
      });
      scene.add(new THREE.Mesh(geometry, material));
    });
    if (mode === "oblique" && seam) {
      const points = decode(seam, 4) as Float32Array;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(points, 3));
      scene.add(new THREE.Points(geometry, new THREE.PointsMaterial({ color: 0x49d7de, size: 0.18, clippingPlanes: clip })));
    }
    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width > 2 && height > 2) {
        renderer.setSize(width, height, false);
        shot.aspect = width / height;
        shot.updateProjectionMatrix();
        renderer.render(scene, shot);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    const onAim = () => {
      place(shot, camera.look, orbit.aim);
      draw();
    };
    orbit.listeners.add(onAim);
    canvas.style.touchAction = "none";
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const onPointerDown = (event: PointerEvent) => {
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      try { canvas.setPointerCapture(event.pointerId); } catch { /* The pointer can already be released. */ }
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!dragging) return;
      const stepX = event.clientX - lastX;
      const stepY = event.clientY - lastY;
      lastX = event.clientX;
      lastY = event.clientY;
      if (stepX === 0 && stepY === 0) return;
      orbit.aim.yaw -= stepX * 0.005;
      orbit.aim.pitch = Math.max(-1.2, Math.min(1.35, orbit.aim.pitch + stepY * 0.004));
      notify(orbit);
    };
    const onPointerUp = () => {
      dragging = false;
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const next = orbit.aim.distance * Math.exp(event.deltaY * 0.0011);
      orbit.aim.distance = Math.min(orbit.home * 4, Math.max(orbit.home * 0.2, next));
      notify(orbit);
    };
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      orbit.listeners.delete(onAim);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      observer.disconnect();
      renderer.dispose();
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
          object.geometry.dispose();
          const material = object.material;
          if (Array.isArray(material)) material.forEach((item) => item.dispose());
          else material.dispose();
        }
      });
    };
  }, [camera, label, meshes, mode, orbit, seam]);

  return (
    <div className={styles.pane}>
      <span>{label}</span>
      <canvas ref={canvasRef} />
    </div>
  );
}

export function JunctionFrames({ study }: { study: JunctionPayload }) {
  const orbits = useRef<{ oblique: Orbit; section: Orbit } | null>(null);
  if (!orbits.current) {
    orbits.current = {
      oblique: { aim: { ...study.camera.oblique }, home: study.camera.oblique.distance, listeners: new Set() },
      section: { aim: { ...study.camera.section }, home: study.camera.section.distance, listeners: new Set() },
    };
  }
  const { oblique, section } = orbits.current;
  return (
    <div className={styles.board}>
      <p className={styles.rowLabel}>Oblique · drag to rotate</p>
      <div className={styles.row}>
        {study.states.map((state) => (
          <Pane key={`oblique-${state.id}`} label={state.label} meshes={state.meshes} seam={state.id === "original" ? "" : study.seam} camera={study.camera} orbit={oblique} mode="oblique" />
        ))}
      </div>
      <p className={styles.rowLabel}>Section through the contact · drag to rotate</p>
      <div className={styles.row}>
        {study.states.map((state) => (
          <Pane key={`section-${state.id}`} label={state.label} meshes={state.meshes} seam="" camera={study.camera} orbit={section} mode="section" />
        ))}
      </div>
    </div>
  );
}
