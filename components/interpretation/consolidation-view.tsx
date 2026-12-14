"use client";

import { useEffect, useRef, useState } from "react";
import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { RENDER_GROUP_SCALE, storedToWorld } from "@/lib/skill5/render-frame";
import styles from "./consolidation-view.module.css";

const SLAB_FT = 0.45;

type Manifest = {
  floor: { file: string };
  enclosure: { route: string };
  parts: { id: string; files: string[] }[];
  coverage: { placed: number; assigned: number; missing: string[] };
};

type MeshData = { positions: Float32Array; indices: Uint32Array };

function decodeReference(buffer: ArrayBuffer): MeshData {
  const view = new DataView(buffer);
  const vertices = view.getUint32(0, true);
  const indexCount = view.getUint32(4, true);
  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(indexCount);
  positions.set(new Float32Array(buffer, 8, vertices * 3));
  indices.set(new Uint32Array(buffer, 8 + vertices * 12, indexCount));
  return { positions, indices };
}

function decodeJson(body: { positions?: string; indices?: string }): MeshData {
  const binary = atob(body.positions ?? "");
  const raw = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) raw[index] = binary.charCodeAt(index);
  const positions = new Float32Array(raw.buffer);
  const indexBinary = atob(body.indices ?? "");
  const indexRaw = new Uint8Array(indexBinary.length);
  for (let index = 0; index < indexBinary.length; index += 1) indexRaw[index] = indexBinary.charCodeAt(index);
  return { positions, indices: new Uint32Array(indexRaw.buffer) };
}

/** Same rule as assemble-building-view dropSlab. Display only. */
function aboveSlab(mesh: MeshData) {
  const keep: number[] = [];
  for (let face = 0; face < mesh.indices.length; face += 3) {
    let top = -Infinity;
    for (let corner = 0; corner < 3; corner += 1) {
      top = Math.max(top, mesh.positions[mesh.indices[face + corner] * 3 + 1]);
    }
    if (top <= SLAB_FT) continue;
    keep.push(mesh.indices[face], mesh.indices[face + 1], mesh.indices[face + 2]);
  }
  return { positions: mesh.positions, indices: Uint32Array.from(keep) };
}

function addMesh(group: Group, mesh: MeshData, color: number, opacity: number) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  const material = new MeshStandardMaterial({
    color,
    roughness: 0.72,
    metalness: 0,
    flatShading: true,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
    side: opacity < 1 ? DoubleSide : undefined,
  });
  group.add(new Mesh(geometry, material));
}

export function ConsolidationView() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const groups = useRef<{ floor: Group; mass: Group; enclosure: Group } | null>(null);
  const drawRef = useRef<() => void>(() => {});
  const [floor, setFloor] = useState(true);
  const [mass, setMass] = useState(true);
  const [enclosure, setEnclosure] = useState(true);
  const [status, setStatus] = useState("Loading the presentation model");
  const [error, setError] = useState("");

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.setClearColor(0x000000, 1);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    const camera = new PerspectiveCamera(32, 1, 0.5, 8000);
    camera.up.set(0, 1, 0);
    const scene = new Scene();
    scene.add(new HemisphereLight(0xf2f2f0, 0x1a1a1a, 0.62));
    scene.add(new AmbientLight(0xffffff, 0.38));
    const key = new DirectionalLight(0xfff8f2, 1.45);
    const keyAt = storedToWorld(120, 180, 80);
    key.position.set(keyAt.x, keyAt.y, keyAt.z);
    scene.add(key);
    const site = new Group();
    site.scale.set(RENDER_GROUP_SCALE[0], RENDER_GROUP_SCALE[1], RENDER_GROUP_SCALE[2]);
    const floorGroup = new Group();
    const massGroup = new Group();
    const enclosureGroup = new Group();
    site.add(floorGroup, massGroup, enclosureGroup);
    scene.add(site);
    groups.current = { floor: floorGroup, mass: massGroup, enclosure: enclosureGroup };

    const aim = { yaw: 0.7, pitch: 0.42, distance: 420, look: new Vector3(80, 20, -200) };
    const place = () => {
      const look = storedToWorld(aim.look.x, aim.look.y, aim.look.z);
      camera.position.set(
        look.x + aim.distance * Math.cos(aim.pitch) * Math.sin(aim.yaw),
        look.y + aim.distance * Math.sin(aim.pitch),
        look.z + aim.distance * Math.cos(aim.pitch) * Math.cos(aim.yaw),
      );
      camera.lookAt(look.x, look.y, look.z);
    };
    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width < 2 || height < 2) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      place();
      renderer.render(scene, camera);
    };
    drawRef.current = draw;
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const down = (event: PointerEvent) => {
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!dragging) return;
      aim.yaw -= (event.clientX - lastX) * 0.008;
      aim.pitch = Math.max(-1.2, Math.min(1.2, aim.pitch + (event.clientY - lastY) * 0.008));
      lastX = event.clientX;
      lastY = event.clientY;
      draw();
    };
    const up = () => {
      dragging = false;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      aim.distance = Math.max(40, aim.distance * (event.deltaY > 0 ? 1.08 : 0.92));
      draw();
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("wheel", wheel, { passive: false });

    let cancel = false;
    const load = async () => {
      const response = await fetch("/api/interpretation/presentation", { cache: "no-store" });
      const manifest = await response.json() as Manifest & { error?: string };
      if (!response.ok) throw new Error(manifest.error || "The presentation manifest did not load.");
      const files = [manifest.floor.file, ...manifest.parts.flatMap((part) => part.files)];
      const box = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
      const expand = (mesh: MeshData) => {
        for (let index = 0; index < mesh.positions.length; index += 48) {
          box.minX = Math.min(box.minX, mesh.positions[index]);
          box.minY = Math.min(box.minY, mesh.positions[index + 1]);
          box.minZ = Math.min(box.minZ, mesh.positions[index + 2]);
          box.maxX = Math.max(box.maxX, mesh.positions[index]);
          box.maxY = Math.max(box.maxY, mesh.positions[index + 1]);
          box.maxZ = Math.max(box.maxZ, mesh.positions[index + 2]);
        }
      };
      for (let index = 0; index < files.length; index += 1) {
        if (cancel) return;
        setStatus(`Loading ${index + 1} of ${files.length}`);
        const part = await fetch(`/api/interpretation/presentation?file=${encodeURIComponent(files[index])}`, { cache: "no-store" });
        if (!part.ok) throw new Error(`${files[index]} did not load.`);
        const mesh = files[index] === manifest.floor.file
          ? decodeReference(await part.arrayBuffer())
          : aboveSlab(decodeReference(await part.arrayBuffer()));
        expand(mesh);
        addMesh(files[index] === manifest.floor.file ? floorGroup : massGroup, mesh, files[index] === manifest.floor.file ? 0x49d7de : 0xd4cfc6, 1);
      }
      const shell = await fetch(manifest.enclosure.route, { cache: "no-store" });
      if (shell.ok) {
        const body = await shell.json() as { positions?: string; indices?: string };
        if (body.positions && body.indices) addMesh(enclosureGroup, decodeJson(body), 0xd5e0de, 0.28);
      }
      if (Number.isFinite(box.minX)) {
        aim.look.set((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, (box.minZ + box.maxZ) / 2);
        aim.distance = Math.max(box.maxX - box.minX, box.maxZ - box.minZ) * 0.72;
      }
      setStatus(`${manifest.coverage.assigned} of ${manifest.coverage.placed} placements`);
      draw();
    };
    void load().catch((caught: unknown) => {
      if (!cancel) setError(caught instanceof Error ? caught.message : "The presentation model did not load.");
    });
    draw();
    return () => {
      cancel = true;
      observer.disconnect();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("wheel", wheel);
      renderer.dispose();
    };
  }, []);

  useEffect(() => {
    const current = groups.current;
    if (!current) return;
    current.floor.visible = floor;
    current.mass.visible = mass;
    current.enclosure.visible = enclosure;
    drawRef.current();
  }, [enclosure, floor, mass]);

  return (
    <div className={styles.host}>
      <div className={styles.frame}>
        <aside className={styles.panel}>
          <p className={styles.stage}>A07 presentation</p>
          <div className={styles.toggles}>
            <button type="button" data-on={mass} aria-pressed={mass} onClick={() => setMass((value) => !value)}>Morphology</button>
            <button type="button" data-on={floor} aria-pressed={floor} onClick={() => setFloor((value) => !value)}>Floor</button>
            <button type="button" data-on={enclosure} aria-pressed={enclosure} onClick={() => setEnclosure((value) => !value)}>Enclosure</button>
          </div>
          <p className={styles.note}>{error || status}</p>
          <a href="/lab/archived?sheet=interpretation">Inherited inputs</a>
        </aside>
        <div className={styles.view}>
          <canvas ref={canvasRef} />
        </div>
      </div>
    </div>
  );
}
