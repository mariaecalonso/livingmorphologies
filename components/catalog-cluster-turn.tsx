"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { decodeSolidifiedMesh } from "@/lib/skill3/solidified-mesh";

/**
 * The Graph / WFC catalog camera: one shared turn, pitch 0.58, Z up.
 * Skill 3 modules are stored with Y up, so the model is stood on Z before that camera runs.
 */
const PITCH = 0.58;
const SPIN = 0.16;

type Slot = {
  canvas: HTMLCanvasElement;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  center: THREE.Vector3;
  fitHeight: number;
  fitWidth: number;
};

const slots = new Set<Slot>();
let renderer: THREE.WebGLRenderer | null = null;
let frame = 0;
let started = 0;

function paint(now: number) {
  if (!renderer) return;
  const yaw = Math.PI / 4 + (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ((now - started) / 1000) * SPIN);
  const cos = Math.cos(PITCH);
  let fitHeight = 0;
  let fitWidth = 0;
  for (const slot of slots) {
    fitHeight = Math.max(fitHeight, slot.fitHeight);
    fitWidth = Math.max(fitWidth, slot.fitWidth);
  }
  for (const slot of slots) {
    const width = Math.max(1, slot.canvas.clientWidth);
    const height = Math.max(1, slot.canvas.clientHeight);
    if (width < 2 || height < 2) continue;
    renderer.setSize(width, height, false);
    const vertical = (slot.camera.fov * Math.PI) / 360;
    const horizontal = Math.atan(Math.tan(vertical) * (width / height));
    const seenHeight = Math.max(fitHeight, fitHeight * Math.cos(PITCH) + fitWidth * Math.sin(PITCH) * 0.35);
    const distance = Math.max(seenHeight / (2 * Math.tan(vertical)), fitWidth / (2 * Math.tan(horizontal))) * 1.22;
    slot.camera.aspect = width / height;
    slot.camera.position.set(
      slot.center.x + distance * cos * Math.sin(yaw),
      slot.center.y - distance * cos * Math.cos(yaw),
      slot.center.z + distance * Math.sin(PITCH),
    );
    slot.camera.up.set(0, 0, 1);
    slot.camera.lookAt(slot.center);
    slot.camera.updateProjectionMatrix();
    renderer.render(slot.scene, slot.camera);
    const context = slot.canvas.getContext("2d");
    if (!context) continue;
    if (slot.canvas.width !== width || slot.canvas.height !== height) {
      slot.canvas.width = width;
      slot.canvas.height = height;
    }
    context.clearRect(0, 0, width, height);
    context.drawImage(renderer.domElement, 0, 0, width, height);
  }
  frame = requestAnimationFrame(paint);
}

function watch(slot: Slot) {
  slots.add(slot);
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(1);
    started = performance.now();
    frame = requestAnimationFrame(paint);
  }
  return () => {
    slots.delete(slot);
    if (slots.size === 0) {
      cancelAnimationFrame(frame);
      frame = 0;
      renderer?.dispose();
      renderer = null;
    }
  };
}

function tone(rise: number) {
  return new THREE.Color(
    0.78 + rise * (0.286 - 0.78),
    0.494 + rise * (0.843 - 0.494),
    0.373 + rise * (0.871 - 0.373),
  );
}

/** 20×20×20 cage in module space, Y up. Orange at the base, cyan at the top. */
function moduleCage() {
  const half = 10;
  const corners: number[][] = [];
  for (const x of [-half, half]) {
    for (const y of [-half, half]) {
      for (const z of [-half, half]) corners.push([x, y, z]);
    }
  }
  const edges: [number, number][] = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  const positions: number[] = [];
  const colors: number[] = [];
  for (const [ia, ib] of edges) {
    for (const index of [ia, ib]) {
      const corner = corners[index];
      positions.push(corner[0], corner[1], corner[2]);
      const color = tone((corner[1] + half) / (half * 2));
      colors.push(color.r, color.g, color.b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.92,
  }));
}

export function CatalogClusterTurn({ meshUrl }: { meshUrl: string }) {
  const hostRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = hostRef.current;
    if (!canvas) return;
    let live = true;
    let release = () => {};
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 800);
    const stand = new THREE.Group();
    stand.rotation.x = Math.PI / 2;
    scene.add(stand);
    scene.add(new THREE.HemisphereLight(0xf2f2f0, 0x1a1a1a, 0.62));
    scene.add(new THREE.AmbientLight(0xffffff, 0.38));
    const key = new THREE.DirectionalLight(0xfff8f2, 1.45);
    key.position.set(12, -16, 18);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xc77e5f, 0.28);
    fill.position.set(-14, 8, 6);
    scene.add(fill);
    stand.add(moduleCage());
    const controller = new AbortController();
    void fetch(meshUrl, { signal: controller.signal, cache: "force-cache" })
      .then(async (response) => response.ok ? response.json() as Promise<{ geometry?: { positions: string; normals: string; indices: string; triangles: number } }> : null)
      .then((body) => {
        if (!live || !body?.geometry) return;
        const decoded = decodeSolidifiedMesh(body.geometry);
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(decoded.positions, 3));
        geometry.setAttribute("normal", new THREE.BufferAttribute(decoded.normals, 3));
        geometry.setIndex(new THREE.BufferAttribute(decoded.indices, 1));
        stand.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0xf7f7f6, roughness: 0.62, metalness: 0.02 })));
        stand.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(stand);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        release = watch({
          canvas,
          scene,
          camera,
          center,
          fitHeight: Math.max(size.z, 0.5),
          fitWidth: Math.max(Math.hypot(size.x, size.y), 0.5),
        });
      })
      .catch(() => undefined);
    return () => {
      live = false;
      controller.abort();
      release();
      scene.traverse((node) => {
        const mesh = node as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material?.dispose();
      });
    };
  }, [meshUrl]);
  return <canvas ref={hostRef} style={{ display: "block", width: "100%", height: "100%" }} />;
}
