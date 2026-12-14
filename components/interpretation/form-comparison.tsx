"use client";

import { useEffect, useRef, useState } from "react";
import {
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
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
import styles from "./form-comparison.module.css";

const CLUSTER = "occ-z16--1y";
const VARIANTS = [
  ["refined", "Refined"],
  ["reformed", "Reformed"],
] as const;

type Part = { occupancyId: string; positions: string; indices: string };
type Aim = { yaw: number; pitch: number; distance: number; look: Vector3 };

function decode(value: string, bytes: 2 | 4) {
  const binary = atob(value);
  const raw = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) raw[index] = binary.charCodeAt(index);
  return bytes === 4 ? new Float32Array(raw.buffer) : new Uint32Array(raw.buffer);
}

function clay() {
  return new MeshStandardMaterial({ color: 0xd4cfc6, roughness: 0.62, metalness: 0.02 });
}

function place(camera: PerspectiveCamera, aim: Aim) {
  const look = storedToWorld(aim.look.x, aim.look.y, aim.look.z);
  camera.position.set(
    look.x + aim.distance * Math.cos(aim.pitch) * Math.sin(aim.yaw),
    look.y + aim.distance * Math.sin(aim.pitch),
    look.z + aim.distance * Math.cos(aim.pitch) * Math.cos(aim.yaw),
  );
  camera.lookAt(look.x, look.y, look.z);
  camera.updateMatrixWorld();
}

export function FormComparison() {
  const [parts, setParts] = useState<Record<string, Part[]> | null>(null);
  const [error, setError] = useState("");
  const aim = useRef<Aim>({ yaw: 0.7, pitch: 0.45, distance: 180, look: new Vector3() });
  const listeners = useRef(new Set<() => void>());

  useEffect(() => {
    let live = true;
    void Promise.all(VARIANTS.map(async ([id]) => {
      const response = await fetch(`/api/interpretation/chunk-comparison?variant=${id}&occupancy=${CLUSTER}`, { cache: "no-store" });
      const body = await response.json() as { parts?: Part[]; error?: string };
      if (!response.ok) throw new Error(body.error || "The comparison could not be read.");
      return [id, body.parts ?? []] as const;
    })).then((rows) => {
      if (!live) return;
      const next = Object.fromEntries(rows);
      if (VARIANTS.some(([id]) => (next[id]?.length ?? 0) === 0)) {
        setError("One comparison variant has no meshes.");
        return;
      }
      const box = new Box3();
      const extent = new Box3();
      const cluster = next.refined.filter((part) => part.occupancyId === CLUSTER);
      const include = (parts: Part[], target: Box3) => {
        for (const part of parts) {
          const positions = decode(part.positions, 4) as Float32Array;
          for (let index = 0; index < positions.length; index += 3) target.expandByPoint(new Vector3(positions[index], positions[index + 1], positions[index + 2]));
        }
      };
      include(cluster.length > 0 ? cluster : next.refined, box);
      for (const [id] of VARIANTS) include(next[id].filter((part) => part.occupancyId === CLUSTER), extent);
      aim.current.look = box.getCenter(new Vector3());
      const reach = extent.getSize(new Vector3()).length() * 0.5 + aim.current.look.distanceTo(extent.getCenter(new Vector3()));
      const vertical = (32 * Math.PI) / 360;
      const horizontal = Math.atan(Math.tan(vertical) * 0.5);
      aim.current.distance = reach / Math.sin(Math.min(vertical, horizontal)) * 1.06;
      setParts(next);
    }).catch((caught: unknown) => {
      if (live) setError(caught instanceof Error ? caught.message : "The comparison could not be read.");
    });
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className={styles.host}>
      <div className={styles.frame}>
        <header className={styles.bar}>
          <span className={styles.label}>Laplacian reformation · refined baseline · biological research</span>
          <a href="/lab/archived?sheet=interpretation">Back</a>
        </header>
        <div className={styles.row}>
          {error ? <p className={styles.wait}>{error}</p> : null}
          {!error && !parts ? <p className={styles.wait}>Loading the cluster comparison</p> : null}
          {parts ? VARIANTS.map(([id, label]) => (
            <Pane
              key={id}
              label={label}
              meshes={parts[id]}
              aim={aim.current}
              listeners={listeners.current}
            />
          )) : null}
        </div>
      </div>
    </div>
  );
}

function Pane({
  label,
  meshes,
  aim,
  listeners,
}: {
  label: string;
  meshes: Part[];
  aim: Aim;
  listeners: Set<() => void>;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.setClearColor(0x000000, 1);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    const camera = new PerspectiveCamera(32, 1, 0.5, 5000);
    camera.up.set(0, 1, 0);
    const scene = new Scene();
    scene.add(new HemisphereLight(0xf2f2f0, 0x1a1a1a, 0.62));
    scene.add(new AmbientLight(0xffffff, 0.38));
    const key = new DirectionalLight(0xfff8f2, 1.45);
    const keyAt = storedToWorld(120, 180, 80);
    key.position.set(keyAt.x, keyAt.y, keyAt.z);
    scene.add(key);
    const fill = new DirectionalLight(0xc77e5f, 0.22);
    const fillAt = storedToWorld(-80, 40, -40);
    fill.position.set(fillAt.x, fillAt.y, fillAt.z);
    scene.add(fill);
    const site = new Group();
    site.scale.set(RENDER_GROUP_SCALE[0], RENDER_GROUP_SCALE[1], RENDER_GROUP_SCALE[2]);
    for (const part of meshes) {
      const positions = decode(part.positions, 4) as Float32Array;
      const indices = decode(part.indices, 2) as Uint32Array;
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(positions, 3));
      geometry.setIndex(new BufferAttribute(indices, 1));
      geometry.computeVertexNormals();
      site.add(new Mesh(geometry, clay()));
    }
    scene.add(site);

    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width < 2 || height < 2) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      place(camera, aim);
      renderer.render(scene, camera);
    };
    listeners.add(draw);
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();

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
      listeners.forEach((listener) => listener());
    };
    const up = () => {
      dragging = false;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      aim.distance = Math.max(20, aim.distance * (event.deltaY > 0 ? 1.08 : 0.92));
      listeners.forEach((listener) => listener());
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    window.addEventListener("resize", draw);
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      listeners.delete(draw);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      window.removeEventListener("resize", draw);
      canvas.removeEventListener("wheel", wheel);
      renderer.dispose();
      site.traverse((object) => {
        const mesh = object as Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material;
        if (material && !Array.isArray(material)) material.dispose();
      });
    };
  }, [aim, listeners, meshes]);

  return (
    <section className={styles.pane}>
      <span>{label}</span>
      <canvas ref={canvasRef} />
    </section>
  );
}

