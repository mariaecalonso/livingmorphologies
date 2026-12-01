"use client";

import { useEffect, useRef, useState } from "react";
import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  DoubleSide,
  FrontSide,
  Group,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Plane,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { RENDER_GROUP_SCALE, storedToWorld, worldToStored } from "@/lib/skill5/render-frame";
import styles from "./consolidation-view.module.css";

/** Floor top is y = 0. Faces entirely below it sit inside the slab. The fillet above it stays. */
const FLOOR_TOP = 0;

type Manifest = {
  floor: { file: string };
  enclosure: { route: string };
  parts: { id: string; files: string[]; wrapFiles?: string[] }[];
  coverage: { placed: number; assigned: number; missing: string[] };
  junction?: { file: string; files?: string[]; look?: { x: number; y: number; z: number } };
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

/** Same rule as assemble-building-view dropSlab. Display only. */
function aboveSlab(mesh: MeshData) {
  const keep: number[] = [];
  for (let face = 0; face < mesh.indices.length; face += 3) {
    let top = -Infinity;
    for (let corner = 0; corner < 3; corner += 1) {
      top = Math.max(top, mesh.positions[mesh.indices[face + corner] * 3 + 1]);
    }
    const bottom = Math.min(
      mesh.positions[mesh.indices[face] * 3 + 1],
      mesh.positions[mesh.indices[face + 1] * 3 + 1],
      mesh.positions[mesh.indices[face + 2] * 3 + 1],
    );
    if (top <= FLOOR_TOP) continue;
    if (bottom < -0.02 && top < 0.35) continue;
    keep.push(mesh.indices[face], mesh.indices[face + 1], mesh.indices[face + 2]);
  }
  return { positions: mesh.positions, indices: Uint32Array.from(keep) };
}

const Z20_BASE = [1, 2, 3, 4].map((number) => `data/interpretation/reformed/zone-z20-z22-z25-z27/base/component-0${number}.obj`);
const LOBBY_B = [1, 2, 3, 4].map((number) => `data/interpretation/reformed/public-lobby/B/component-0${number}.obj`);

function addMesh(group: Group, mesh: MeshData, color: number, opacity: number, doubleSide = false, name = "", depthBias = 0, normals?: Float32Array) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  const material = new MeshLambertMaterial({
    color,
    flatShading: false,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
    side: doubleSide || opacity < 1 ? DoubleSide : FrontSide,
    polygonOffset: depthBias !== 0,
    polygonOffsetFactor: depthBias,
    polygonOffsetUnits: depthBias,
  });
  if (normals && normals.length === mesh.positions.length) geometry.setAttribute("normal", new BufferAttribute(normals, 3));
  else geometry.computeVertexNormals();
  const solid = new Mesh(geometry, material);
  solid.name = name;
  group.add(solid);
}

export function ConsolidationView() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const groups = useRef<{ floor: Group; mass: Group; enclosure: Group; junction: Group; base: Group; lobbyB: Group; wrap: Group; site: Group } | null>(null);
  const drawRef = useRef<() => void>(() => {});
  const loadAlternate = useRef<(kind: "base" | "lobby") => Promise<void>>(async () => {});
  const wrapFiles = useRef<string[]>([]);
  const wrappedPartIds = useRef<Set<string>>(new Set());
  const aimRef = useRef({ yaw: 0.7, pitch: 0.42, distance: 420, look: new Vector3(80, 20, -200) });
  const junctionLook = useRef(new Vector3(80, 2, -200));
  const clipRef = useRef(new Plane(new Vector3(1, 0, 0), 0));
  const [floor, setFloor] = useState(true);
  const [mass, setMass] = useState(true);
  const [enclosure, setEnclosure] = useState(true);
  const [junction, setJunction] = useState(false);
  const [section, setSection] = useState(false);
  const [smooth, setSmooth] = useState(true);
  const [z20Base, setZ20Base] = useState(false);
  const [lobbyB, setLobbyB] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [status, setStatus] = useState("Loading the presentation model");
  const [error, setError] = useState("");

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
    renderer.localClippingEnabled = true;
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
    const junctionGroup = new Group();
    const baseGroup = new Group();
    const lobbyGroup = new Group();
    const wrapGroup = new Group();
    baseGroup.visible = false;
    lobbyGroup.visible = false;
    wrapGroup.visible = false;
    site.add(floorGroup, massGroup, enclosureGroup, junctionGroup, baseGroup, lobbyGroup, wrapGroup);
    scene.add(site);
    groups.current = { floor: floorGroup, mass: massGroup, enclosure: enclosureGroup, junction: junctionGroup, base: baseGroup, lobbyB: lobbyGroup, wrap: wrapGroup, site };
    const aim = aimRef.current;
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
    const right = new Vector3();
    const cameraUp = new Vector3();
    const pan = new Vector3();
    const offset = new Vector3();
    const pointer = new Vector2();
    const raycaster = new Raycaster();
    const plane = new Plane();
    const hit = new Vector3();
    const held = new Vector3();
    let last: { x: number; y: number; button: number; moved: boolean } | null = null;
    const shiftLook = (worldX: number, worldY: number, worldZ: number) => {
      const look = storedToWorld(aim.look.x, aim.look.y, aim.look.z);
      const stored = worldToStored(look.x + worldX, look.y + worldY, look.z + worldZ);
      aim.look.set(stored.x, stored.y, stored.z);
    };
    const pointUnderCursor = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      pointer.set(
        ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      camera.getWorldDirection(offset);
      const look = storedToWorld(aim.look.x, aim.look.y, aim.look.z);
      plane.setFromNormalAndCoplanarPoint(offset, new Vector3(look.x, look.y, look.z));
      return raycaster.ray.intersectPlane(plane, hit);
    };
    const panBy = (dx: number, dy: number) => {
      place();
      camera.updateMatrixWorld();
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      cameraUp.setFromMatrixColumn(camera.matrixWorld, 1);
      const width = 2 * Math.tan((camera.fov * Math.PI) / 360) * aim.distance * camera.aspect;
      const feetPerPixel = width / Math.max(1, canvas.clientWidth);
      pan.copy(right).multiplyScalar(-dx * feetPerPixel).addScaledVector(cameraUp, dy * feetPerPixel);
      shiftLook(pan.x, pan.y, pan.z);
    };
    const zoomBy = (delta: number, clientX: number, clientY: number) => {
      place();
      camera.updateMatrixWorld();
      const before = pointUnderCursor(clientX, clientY);
      if (before) held.copy(before);
      const next = Math.min(6000, Math.max(5, aim.distance * Math.exp(delta)));
      if (Math.abs(next - aim.distance) < 1e-3) return;
      aim.distance = next;
      place();
      camera.updateMatrixWorld();
      if (!before) return;
      const after = pointUnderCursor(clientX, clientY);
      if (!after) return;
      shiftLook(held.x - after.x, held.y - after.y, held.z - after.z);
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 && event.button !== 2) return;
      last = { x: event.clientX, y: event.clientY, button: event.button, moved: false };
    };
    const move = (event: PointerEvent) => {
      if (!last) return;
      if ((event.buttons & (last.button === 2 ? 2 : 1)) === 0) return;
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      if (!last.moved && Math.hypot(dx, dy) < 4) return;
      if (!last.moved) {
        last.moved = true;
        canvas.setPointerCapture(event.pointerId);
      }
      last.x = event.clientX;
      last.y = event.clientY;
      if (event.ctrlKey && !event.shiftKey) zoomBy(dy * 0.004, event.clientX, event.clientY);
      else if (event.shiftKey) panBy(dx, dy);
      else {
        aim.yaw -= dx * 0.005;
        aim.pitch = Math.min(Math.PI / 2 - 0.12, Math.max(-0.01, aim.pitch + dy * 0.005));
      }
      draw();
    };
    const release = (event: PointerEvent) => {
      if (event.type !== "pointercancel" && event.button !== 0 && event.button !== 2) return;
      last = null;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomBy(event.deltaY * 0.00135, event.clientX, event.clientY);
      draw();
    };
    const menu = (event: Event) => event.preventDefault();
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", release);
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("wheel", wheel, { passive: false });
    canvas.addEventListener("contextmenu", menu);

    let cancel = false;
    const load = async () => {
      const wrapSim = new URLSearchParams(window.location.search).get("sim") === "wrap";
      if (wrapSim) setEnclosure(false);
      const response = await fetch("/api/interpretation/presentation", { cache: "no-store" });
      const manifest = await response.json() as Manifest & { error?: string };
      if (!response.ok) throw new Error(manifest.error || "The presentation manifest did not load.");
      if (manifest.junction?.look) {
        const { x, y, z } = manifest.junction.look;
        junctionLook.current.set(x, y, z);
        clipRef.current.set(new Vector3(1, 0, 0), -x);
      }
      const wrapped = new Set<string>();
      const files: string[] = [];
      for (const part of manifest.parts) {
        if (!part.wrapFiles?.length) continue;
        wrapped.add(part.id);
        files.push(...part.wrapFiles);
      }
      wrappedPartIds.current = wrapped;
      wrapFiles.current = files;
      if (wrapSim) setWrap(true);
      const masses = manifest.parts.flatMap((part) => part.files.map((file) => ({ id: part.id, file })));
      const box = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
      const failures: string[] = [];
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
      const shellPromise = wrapSim
        ? null
        : import("@/components/enclosure/finished-display-shell").then((mod) => mod.loadFinishedDisplayShell((text) => {
          if (!cancel) setStatus(text);
        }));
      const loadFile = async (file: string, group: Group, color: number, slab: boolean, doubleSide = false, name = "", depthBias = 0) => {
        const part = await fetch(`/api/interpretation/presentation?file=${encodeURIComponent(file)}`, { cache: "no-store" });
        if (!part.ok) throw new Error(file);
        const decoded = decodeReference(await part.arrayBuffer());
        const mesh = slab ? aboveSlab(decoded) : decoded;
        expand(mesh);
        addMesh(group, mesh, color, 1, doubleSide, name, depthBias);
        if (Number.isFinite(box.minX)) {
          aim.look.set((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, (box.minZ + box.maxZ) / 2);
          aim.distance = Math.max(80, Math.max(box.maxX - box.minX, box.maxZ - box.minZ) * 0.72);
        }
        draw();
      };
      try {
        setStatus("Floor");
        await loadFile(manifest.floor.file, floorGroup, 0xd4cfc6, false, false, "floor", 4);
      } catch {
        failures.push("floor");
      }
      for (let index = 0; index < masses.length; index += 1) {
        const item = masses[index];
        if (cancel) return;
        setStatus(item.id);
        try {
          await loadFile(item.file, massGroup, 0xd4cfc6, true, false, item.id, index + 1);
        } catch {
          failures.push(item.id);
        }
      }
      const junctionFiles = manifest.junction?.files ?? (manifest.junction?.file ? [manifest.junction.file] : []);
      for (const file of junctionFiles) {
        try {
          await loadFile(file, junctionGroup, 0xc77e5f, false, true);
        } catch {
          failures.push("junction");
        }
      }
      if (shellPromise) {
        try {
          setStatus("Enclosure");
          const shell = await shellPromise;
          addMesh(enclosureGroup, shell, 0xe8ecee, 1, true, "enclosure", 0, shell.normals);
          draw();
        } catch {
          failures.push("enclosure");
        }
      }
      loadAlternate.current = async (kind) => {
        const group = kind === "base" ? baseGroup : lobbyGroup;
        if (group.children.length) return;
        const files = kind === "base" ? Z20_BASE : LOBBY_B;
        for (const file of files) await loadFile(file, group, 0xd4cfc6, true, false, kind);
      };
      const opening = new URLSearchParams(window.location.search).get("opening");
      const openings: Record<string, { x: number; z: number; dx: number; dz: number }> = {
        d01: { x: 10.01, z: -541.84, dx: 0.690940081083193, dz: -0.7229120308535132 },
        v03: { x: 112, z: -225, dx: 0.7, dz: 0.7 },
        v05: { x: 174, z: -502, dx: 0.7, dz: -0.7 },
        v07: { x: 42, z: -236, dx: 0.8, dz: 0.6 },
        v08: { x: 42, z: -467, dx: 0.2, dz: -1 },
        v09: { x: -13, z: -484, dx: -0.4, dz: -0.9 },
        s01: { x: 32, z: -533, dx: 0.2, dz: -1 },
        l01: { x: -18, z: -563, dx: 0.7, dz: -0.7 },
        l02: { x: -3, z: -550, dx: 0.2, dz: -1 },
        l03: { x: 20, z: -537, dx: 0.2, dz: -1 },
        g01: { x: 120, z: -439, dx: 0, dz: 1 },
        s04: { x: 34, z: -465, dx: -0.3, dz: -0.95 },
        v10: { x: 128, z: -300, dx: 0.9, dz: 0.4 },
        v16: { x: 11, z: -232, dx: 0.6, dz: 0.8 },
        d03: { x: 16.9, z: -474.96, dx: -0.7047032009646675, dz: 0.7095022188479408 },
        p10: { x: 43.24, z: -440.17, dx: 0.804, dz: 0.595 },
      };
      const aimed = opening ? openings[opening] : undefined;
      if (aimed) {
        aim.look.set(aimed.x, 8, aimed.z);
        aim.pitch = 0.42;
        aim.yaw = Math.atan2(aimed.dz, -aimed.dx);
        aim.distance = 48;
        setEnclosure(false);
        draw();
      }
      if (new URLSearchParams(window.location.search).get("join") === "lobby") {
        aim.look.set(70, 1.6, -130);
        aim.pitch = 0.08;
        aim.yaw = 0.55;
        aim.distance = 28;
        setJunction(true);
        setEnclosure(false);
        draw();
      }
      if (wrapSim) {
        setWrap(true);
        setEnclosure(false);
      }
      const shot = new URLSearchParams(window.location.search).get("shot");
      if (shot === "ground") {
        aim.look.set(96, 2.4, -400);
        aim.pitch = 0.05;
        aim.yaw = 0.55;
        aim.distance = 64;
        setEnclosure(false);
        draw();
      }
      if (new URLSearchParams(window.location.search).get("region") === "sw") {
        const closeShot = new URLSearchParams(window.location.search).get("shot") !== "wide";
        aim.look.set(closeShot ? 70 : 110, closeShot ? 16 : 22, closeShot ? -555 : -430);
        aim.pitch = closeShot ? 0.38 : 0.42;
        aim.yaw = closeShot ? 0.95 : 0.72;
        aim.distance = closeShot ? 86 : 280;
        setEnclosure(false);
        draw();
      }
      setStatus(failures.length
        ? `${manifest.coverage.assigned} placements. Missing ${failures.join(", ")}`
        : `${manifest.coverage.assigned} of ${manifest.coverage.placed} placements`);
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
      canvas.removeEventListener("pointerup", release);
      canvas.removeEventListener("pointercancel", release);
      canvas.removeEventListener("wheel", wheel);
      canvas.removeEventListener("contextmenu", menu);
      renderer.dispose();
    };
  }, []);

  useEffect(() => {
    const current = groups.current;
    if (!current) return;
    current.floor.visible = floor;
    current.mass.visible = mass;
    current.enclosure.visible = enclosure;
    current.junction.visible = junction;
    current.base.visible = z20Base;
    current.lobbyB.visible = lobbyB;
    current.wrap.visible = wrap;
    const pull = async (kind: "base" | "lobby") => {
      const group = kind === "base" ? current.base : current.lobbyB;
      if (group.children.length || group.userData.loading) return;
      group.userData.loading = true;
      const files = kind === "base" ? Z20_BASE : LOBBY_B;
      for (const file of files) {
        const part = await fetch(`/api/interpretation/presentation?file=${encodeURIComponent(file)}`, { cache: "no-store" });
        if (!part.ok) throw new Error(file);
        addMesh(group, aboveSlab(decodeReference(await part.arrayBuffer())), 0xd4cfc6, 1, false, kind);
        drawRef.current();
      }
    };
    if (z20Base) void pull("base").catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "The z20 base did not load."));
    if (lobbyB) void pull("lobby").catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Lobby B did not load."));
    if (wrap && current.wrap.children.length === 0 && !current.wrap.userData.loading) {
      current.wrap.userData.loading = true;
      const files = wrapFiles.current;
      /** 01 and 05 are about 1.4 GB each and take the tab down. The rest stay. */
      const maxWrapBytes = 220 * 1024 * 1024;
      void (async () => {
        const skipped: string[] = [];
        for (const file of files) {
          const part = await fetch(`/api/interpretation/presentation?file=${encodeURIComponent(file)}`, { cache: "no-store" });
          const length = Number(part.headers.get("content-length") || 0);
          if (length > maxWrapBytes) {
            await part.body?.cancel();
            skipped.push(file.split("/").pop() ?? file);
            continue;
          }
          if (!part.ok) {
            skipped.push(file.split("/").pop() ?? file);
            continue;
          }
          addMesh(current.wrap, aboveSlab(decodeReference(await part.arrayBuffer())), 0xd4cfc6, 1, false, "wrap");
          drawRef.current();
        }
        if (skipped.length) setError(`Wrap skipped ${skipped.join(", ")}. Those meshes are too large to load in the browser.`);
      })().catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "The wrap simulation did not load."));
    }
    current.mass.traverse((object) => {
      if (wrappedPartIds.current.has(object.name)) object.visible = !wrap;
      if (object.name === "zone-z20") object.visible = !z20Base && !(wrap && wrappedPartIds.current.has(object.name));
      if (object.name.startsWith("public-lobby")) object.visible = !lobbyB && !(wrap && wrappedPartIds.current.has(object.name));
    });
    const planes = section ? [clipRef.current] : [];
    current.site.traverse((object) => {
      const mesh = object as Mesh;
      if (smooth && mesh.geometry && !mesh.geometry.getAttribute("normal")) mesh.geometry.computeVertexNormals();
      const material = mesh.material as MeshLambertMaterial | MeshLambertMaterial[] | undefined;
      const list = Array.isArray(material) ? material : material ? [material] : [];
      for (const item of list) {
        item.clippingPlanes = planes;
        item.flatShading = !smooth;
        item.needsUpdate = true;
      }
    });
    drawRef.current();
  }, [enclosure, floor, junction, lobbyB, mass, section, smooth, wrap, z20Base]);

  return (
    <div className={styles.host}>
      <div className={styles.frame}>
        <aside className={styles.panel}>
          <p className={styles.stage}>A07 presentation</p>
          <div className={styles.toggles}>
            <button type="button" data-on={mass} aria-pressed={mass} onClick={() => setMass((value) => !value)}>Morphology</button>
            <button type="button" data-on={floor} aria-pressed={floor} onClick={() => setFloor((value) => !value)}>Floor</button>
            <button type="button" data-on={enclosure} aria-pressed={enclosure} onClick={() => setEnclosure((value) => !value)}>Enclosure</button>
            <button type="button" data-on={smooth} aria-pressed={smooth} onClick={() => setSmooth((value) => !value)}>Smooth</button>
            <button type="button" data-on={z20Base} aria-pressed={z20Base} onClick={() => { setZ20Base((value) => !value); void loadAlternate.current("base"); }}>Z20 base</button>
            <button type="button" data-on={lobbyB} aria-pressed={lobbyB} onClick={() => { setLobbyB((value) => !value); void loadAlternate.current("lobby"); }}>Lobby B</button>
            <button type="button" data-on={wrap} aria-pressed={wrap} onClick={() => setWrap((value) => !value)}>Wrap</button>
            <button type="button" data-on={junction} aria-pressed={junction} onClick={() => setJunction((value) => !value)}>Floor join</button>
            <button type="button" data-on={section} aria-pressed={section} onClick={() => setSection((value) => !value)}>Section</button>
            <button type="button" onClick={() => {
              const aim = aimRef.current;
              aim.look.copy(junctionLook.current);
              aim.pitch = 0.06;
              aim.yaw = 0.85;
              aim.distance = 36;
              setSection(false);
              drawRef.current();
            }}>Ground</button>
            <button type="button" onClick={() => {
              const aim = aimRef.current;
              aim.look.copy(junctionLook.current);
              aim.pitch = 0.22;
              aim.yaw = 1.55;
              aim.distance = 48;
              setSection(true);
            }}>Cut</button>
          </div>
          <p className={styles.note}>{error || status}</p>
          <a href="/lab/interpretation">Inherited inputs</a>
        </aside>
        <div className={styles.view}>
          <canvas ref={canvasRef} />
        </div>
      </div>
    </div>
  );
}
