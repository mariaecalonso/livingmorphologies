"use client";

import { useEffect, useRef, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import {
  Color,
  DirectionalLight,
  DoubleSide,
  Mesh,
  ACESFilmicToneMapping,
  MeshLambertMaterial,
  MeshPhysicalMaterial,
  Object3D,
  PCFSoftShadowMap,
  PerspectiveCamera,
  RGBADepthPacking,
  ShaderMaterial,
  SRGBColorSpace,
  UniformsLib,
  UniformsUtils,
  Vector3,
  MeshDepthMaterial,
  BufferGeometry,
  BufferAttribute,
  type Material,
} from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { SSAOPass } from "three/examples/jsm/postprocessing/SSAOPass.js";
import { SiteContextLayer } from "@/components/enclosure/site-context-layer";
import context from "@/data/skill5/herald-site.json";
import {
  encloseDisplayedNetworkChunked,
  prepareDisplayedEnclosureQuick,
  polishDisplayedEnclosureChunked,
  sealDisplayedPores,
  writeShellNormals,
} from "@/lib/enclosure/display-shell";
import { fetchFinalDisplayShell } from "@/lib/enclosure/final-display-shell";
import { buildPorousEnvelope } from "@/lib/enclosure/porous-envelope";
import { loadPrimaryShell } from "@/lib/enclosure/primary-shell-client";
import { NETWORK_THICKNESS_FT, seatNetworkMembraneThickness, solidifyDualMembrane } from "@/lib/enclosure/solidify-membrane";
import type { ExteriorSurface, PackedSubstrate } from "@/lib/enclosure/substrate";
import { loadEnclosureBodies, loadEnclosureSubstrate } from "@/components/enclosure/warm-payloads";
import {
  CINE_ASPECT,
  CINE_FRAMES,
  CINE_FPS,
  CINE_HEIGHT,
  CINE_WIDTH,
  fitDistance,
  sampleShot,
} from "@/lib/render/cinematic-path";
import { pointInRing } from "@/lib/skill5/placement";
import { RENDER_GROUP_SCALE, storedToWorld } from "@/lib/skill5/render-frame";
import type { SiteContext } from "@/lib/skill5/site-model";

type PackedMesh = { positions: string; indices: string };
type DisplayBodies = { solids: PackedMesh[]; voidMesh: PackedMesh | null };

type Sphere = { x: number; y: number; z: number; radius: number };

type CineState = {
  phase: string;
  frame: number;
  frames: number;
  error: string | null;
  done: boolean;
  bytes: number;
};

declare global {
  interface Window {
    __cine?: CineState;
    __cineReady?: boolean;
    __cineMp4?: ArrayBuffer;
    __cineGrab?: (frame: number) => string;
    __cinePreviews?: { name: string; jpeg: string }[];
    __cinePreviewDone?: boolean;
  }
}

const CLUSTER_WHITE = `
vec3 clusterWhite(vec3 n) {
  vec3 normal = normalize(n);
  if (dot(normal, vec3(0.0, 0.0, 1.0)) < 0.0) normal = -normal;
  float lambert = clamp(dot(normal, normalize(vec3(0.38, 0.78, 0.48))), 0.0, 1.0);
  float wrap = clamp(lambert * 0.55 + 0.45, 0.0, 1.0);
  float sky = clamp(normal.y * 0.22 + 0.78, 0.0, 1.0);
  float shadeLit = mix(0.5, 0.78, wrap) * sky;
  return vec3(0.975, 0.975, 0.968) * shadeLit;
}
`;

const VERT = `
  #include <common>
  #include <shadowmap_pars_vertex>
  varying vec3 vNormalW;
  varying vec3 vWorld;
  void main() {
    #include <beginnormal_vertex>
    #include <defaultnormal_vertex>
    vNormalW = normalize(transformedNormal);
    #include <begin_vertex>
    #include <project_vertex>
    #include <worldpos_vertex>
    #include <shadowmap_vertex>
    vWorld = worldPosition.xyz;
  }
`;

const SOLID_FRAG = `
  #include <common>
  #include <packing>
  #include <lights_pars_begin>
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>
  varying vec3 vNormalW;
  varying vec3 vWorld;
  ${CLUSTER_WHITE}
  void main() {
    vec3 n = normalize(vNormalW);
    if (dot(n, normalize(cameraPosition - vWorld)) < 0.0) n = -n;
    vec3 body = clusterWhite(n);
    body *= mix(0.72, 1.0, getShadowMask());
    gl_FragColor = vec4(body, 1.0);
  }
`;

const SKIN_FRAG = `
  #include <common>
  #include <packing>
  #include <lights_pars_begin>
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>
  varying vec3 vNormalW;
  varying vec3 vWorld;
  varying float vPore;
  varying float vRim;
  varying float vAge;
  varying float vCover;
  ${CLUSTER_WHITE}
  void main() {
    if (vCover < 0.14) discard;
    float opened = smoothstep(0.3, 0.95, vAge);
    float threshold = mix(1.02, 0.52, opened);
    if (vRim > 0.5 && opened < 0.4) discard;
    if (vRim < 0.5 && vPore > threshold) discard;
    vec3 n = normalize(vNormalW);
    if (dot(n, normalize(cameraPosition - vWorld)) < 0.0) n = -n;
    vec3 body = clusterWhite(n);
    body *= mix(0.72, 1.0, getShadowMask());
    gl_FragColor = vec4(body, 1.0);
  }
`;

const SKIN_VERT = `
  #include <common>
  #include <shadowmap_pars_vertex>
  attribute float aPore;
  attribute float aRim;
  attribute float aAge;
  attribute float aCover;
  varying vec3 vNormalW;
  varying vec3 vWorld;
  varying float vPore;
  varying float vRim;
  varying float vAge;
  varying float vCover;
  void main() {
    vPore = aPore;
    vRim = aRim;
    vAge = aAge;
    vCover = aCover;
    #include <beginnormal_vertex>
    #include <defaultnormal_vertex>
    vNormalW = normalize(transformedNormal);
    #include <begin_vertex>
    #include <project_vertex>
    #include <worldpos_vertex>
    #include <shadowmap_vertex>
    vWorld = worldPosition.xyz;
  }
`;

function litMaterial(fragment: string, vertex: string) {
  return new ShaderMaterial({
    uniforms: UniformsUtils.merge([UniformsLib.lights]),
    vertexShader: vertex,
    fragmentShader: fragment,
    lights: true,
    side: DoubleSide,
    toneMapped: false,
  });
}

function publish(next: Partial<CineState>) {
  const current = window.__cine ?? { phase: "starting", frame: 0, frames: CINE_FRAMES, error: null, done: false, bytes: 0 };
  window.__cine = { ...current, ...next };
  console.log(`[cine] ${window.__cine.phase} ${window.__cine.frame}/${window.__cine.frames}`);
}

function decodeBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function decodeF32(value: string) {
  const bytes = decodeBytes(value);
  return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
}

function decodeI32(value: string) {
  const bytes = decodeBytes(value);
  return new Int32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
}

function geometryFromPacked(mesh: PackedMesh) {
  const positions = decodeF32(mesh.positions);
  const indices = decodeBytes(mesh.indices);
  const index = new Uint32Array(indices.buffer, indices.byteOffset, Math.floor(indices.byteLength / 4));
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function expand(target: { min: Vector3; max: Vector3 }, positions: Float32Array) {
  for (let index = 0; index < positions.length; index += 3) {
    target.min.x = Math.min(target.min.x, positions[index]);
    target.min.y = Math.min(target.min.y, positions[index + 1]);
    target.min.z = Math.min(target.min.z, positions[index + 2]);
    target.max.x = Math.max(target.max.x, positions[index]);
    target.max.y = Math.max(target.max.y, positions[index + 1]);
    target.max.z = Math.max(target.max.z, positions[index + 2]);
  }
}

function sphereFromBox(box: { min: Vector3; max: Vector3 }): Sphere {
  const center = box.min.clone().add(box.max).multiplyScalar(0.5);
  const radius = box.max.clone().sub(center).length();
  return { x: center.x, y: center.y, z: center.z, radius: Math.max(radius, 8) };
}

function parcelCorners(building: { min: Vector3; max: Vector3 }) {
  const site = context as SiteContext;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of site.site.ring) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const top = Math.max(48, building.max.y);
  return boxCorners({ min: new Vector3(minX, 0, minZ), max: new Vector3(maxX, top, maxZ) });
}

/** Pull coat vertices that left the parcel back onto the site so the network reads inside it. */
function containToSite(positions: Float32Array) {
  const ring = (context as SiteContext).site.ring;
  if (ring.length < 3) return;
  let cx = 0;
  let cz = 0;
  for (const [x, z] of ring) {
    cx += x;
    cz += z;
  }
  cx /= ring.length;
  cz /= ring.length;
  const count = positions.length / 3;
  for (let index = 0; index < count; index += 1) {
    const x = positions[index * 3];
    const z = positions[index * 3 + 2];
    if (pointInRing(x, z, ring)) continue;
    let best = Infinity;
    let px = x;
    let pz = z;
    for (let edge = 0, previous = ring.length - 1; edge < ring.length; previous = edge, edge += 1) {
      const [ax, az] = ring[previous];
      const [bx, bz] = ring[edge];
      const dx = bx - ax;
      const dz = bz - az;
      const span = dx * dx + dz * dz || 1;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / span));
      const qx = ax + t * dx;
      const qz = az + t * dz;
      const distance = (x - qx) * (x - qx) + (z - qz) * (z - qz);
      if (distance < best) {
        best = distance;
        px = qx;
        pz = qz;
      }
    }
    const inset = 2;
    const towardX = cx - px;
    const towardZ = cz - pz;
    const length = Math.hypot(towardX, towardZ) || 1;
    positions[index * 3] = px + (towardX / length) * inset;
    positions[index * 3 + 2] = pz + (towardZ / length) * inset;
  }
}

function yieldFrame() {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
  });
}

async function finishedEnclosure(packed: PackedSubstrate) {
  const surface: ExteriorSurface = {
    faceCount: packed.faceCount,
    centers: decodeF32(packed.centers),
    normals: decodeF32(packed.normals),
    areas: decodeF32(packed.areas),
    neighbors: decodeI32(packed.neighbors),
    corners: decodeF32(packed.corners),
  };
  const span = packed.span ? decodeF32(packed.span) : new Float32Array(surface.faceCount);
  const openness = packed.openness ? decodeF32(packed.openness) : new Float32Array(surface.faceCount).fill(0.45);
  publish({ phase: "Building the finished enclosure" });
  const shellInput = {
    surface,
    openness: openness.length === surface.faceCount ? openness : new Float32Array(surface.faceCount).fill(0.45),
    span: span.length === surface.faceCount ? span : new Float32Array(surface.faceCount),
    seeds: packed.seeds.map((seed) => seed.point),
  };
  let built = await loadPrimaryShell(shellInput);
  if (!built) {
    try {
      built = buildPorousEnvelope(shellInput.surface, shellInput.openness, shellInput.span, shellInput.seeds);
    } catch (reason) {
      console.error("[cine] shell", reason);
      throw reason;
    }
  }
  if (!built) throw new Error("Primary Enclosure could not be built.");
  const quick = prepareDisplayedEnclosureQuick(built);
  const shell = solidifyDualMembrane({
    ...built,
    positions: quick.positions,
    normals: quick.normals,
  });
  const poreBase = new Float32Array(shell.pore);
  publish({ phase: "Smoothing the finished enclosure" });
  const positions = new Float32Array(shell.positions);
  const normals = new Float32Array(shell.normals);
  await polishDisplayedEnclosureChunked(positions, shell.indices, shell.span, normals, yieldFrame);
  seatNetworkMembraneThickness(positions, normals, shell.span, shell.basis, NETWORK_THICKNESS_FT, shell.rim);
  writeShellNormals(positions, shell.indices, normals);
  await encloseDisplayedNetworkChunked(
    positions,
    normals,
    shell.indices,
    new Float32Array(poreBase),
    shell.span,
    yieldFrame,
    [],
  );
  seatNetworkMembraneThickness(positions, normals, shell.span, shell.basis, NETWORK_THICKNESS_FT, shell.rim);
  writeShellNormals(positions, shell.indices, normals);
  shell.positions.set(positions);
  shell.normals.set(normals);
  shell.pore.set(poreBase);
  sealDisplayedPores(shell.positions, shell.pore, shell.span, [], poreBase);
  return shell;
}

function skinGeometry(shell: Awaited<ReturnType<typeof finishedEnclosure>>) {
  const count = shell.positions.length / 3;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(shell.positions, 3));
  geometry.setAttribute("normal", new BufferAttribute(shell.normals, 3));
  geometry.setAttribute("aPore", new BufferAttribute(fitAttribute(shell.pore, count), 1));
  geometry.setAttribute("aRim", new BufferAttribute(fitAttribute(shell.rim, count), 1));
  geometry.setAttribute("aSpan", new BufferAttribute(fitAttribute(shell.span, count), 1));
  geometry.setAttribute("aCover", new BufferAttribute(new Float32Array(count).fill(1), 1));
  geometry.setAttribute("aAge", new BufferAttribute(new Float32Array(count).fill(1), 1));
  geometry.setIndex(new BufferAttribute(shell.indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

function fitAttribute(values: Float32Array, count: number) {
  if (values.length === count) return values;
  const next = new Float32Array(count);
  next.set(values.subarray(0, Math.min(values.length, count)));
  return next;
}

function worldPoint(x: number, y: number, z: number) {
  const world = storedToWorld(x, y, z);
  return new Vector3(world.x, world.y, world.z);
}

function boxCorners(box: { min: Vector3; max: Vector3 }) {
  const corners: Vector3[] = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) corners.push(worldPoint(x, y, z));
    }
  }
  return corners;
}

function projectionPeak(camera: PerspectiveCamera, look: Vector3, direction: Vector3, corners: Vector3[], distance: number) {
  camera.position.copy(look).addScaledVector(direction, distance);
  camera.lookAt(look);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  let peak = 0;
  for (const corner of corners) {
    const ndc = corner.clone().project(camera);
    if (!Number.isFinite(ndc.x)) return 4;
    peak = Math.max(peak, Math.abs(ndc.x), Math.abs(ndc.y));
  }
  return peak;
}

function fitToCorners(camera: PerspectiveCamera, look: Vector3, direction: Vector3, corners: Vector3[], fill: number) {
  camera.near = 0.5;
  camera.far = 1e7;
  camera.updateProjectionMatrix();
  let low = 40;
  let high = 20000;
  let best = high;
  for (let pass = 0; pass < 18; pass += 1) {
    const distance = (low + high) / 2;
    const peak = projectionPeak(camera, look, direction, corners, distance);
    if (peak > fill) low = distance;
    else {
      best = distance;
      high = distance;
    }
  }
  return best;
}

function placeCamera(
  camera: PerspectiveCamera,
  building: Sphere,
  buildingCorners: Vector3[],
  siteCorners: Vector3[],
  t: number,
) {
  const shot = sampleShot(t);
  const look = worldPoint(building.x, building.y, building.z);
  const cos = Math.cos(shot.elevation);
  const heading = worldPoint(
    building.x + Math.cos(shot.azimuth) * cos,
    building.y + Math.sin(shot.elevation),
    building.z + Math.sin(shot.azimuth) * cos,
  );
  const direction = heading.sub(look).normalize();
  camera.fov = shot.fov;
  camera.aspect = CINE_ASPECT;
  camera.up.set(0, 1, 0);
  camera.near = 1;
  camera.far = 80000;
  camera.updateProjectionMatrix();
  const wide = fitToCorners(camera, look, direction, siteCorners, 0.88);
  const orbit = fitToCorners(camera, look, direction, siteCorners, 0.8);
  const axo = fitToCorners(camera, look, direction, siteCorners, 0.84);
  const outro = Math.min(1, Math.max(0, (t - 0.74) / 0.26));
  const outroEase = outro * outro * outro * (outro * (outro * 6 - 15) + 10);
  const distance = wide + (orbit - wide) * shot.lookBlend + (axo - orbit) * outroEase * shot.lookBlend;
  camera.position.copy(look).addScaledVector(direction, distance);
  camera.near = Math.max(0.6, distance * 0.01);
  camera.far = distance + Math.max(building.radius * 8, 4000);
  camera.lookAt(look);
  camera.updateProjectionMatrix();
  return { look, distance };
}

function aimSun(sun: DirectionalLight, target: Object3D, look: Vector3, radius: number) {
  const key = new Vector3(0.38, 0.78, 0.48).normalize();
  sun.position.copy(look).addScaledVector(key, radius * 4);
  target.position.copy(look);
  sun.target = target;
  const shadow = sun.shadow.camera;
  const span = radius * 2.4;
  shadow.left = -span;
  shadow.right = span;
  shadow.top = span;
  shadow.bottom = -span;
  shadow.near = 1;
  shadow.far = radius * 10;
  shadow.updateProjectionMatrix();
  sun.updateMatrixWorld();
  target.updateMatrixWorld();
}

function LightSite() {
  const scene = useThree((state) => state.scene);
  useEffect(() => {
    const paint = () => {
      scene.traverse((obj) => {
        if ((obj as Mesh).isMesh !== true) {
          if ((obj.type === "LineSegments" || obj.type === "Line") && obj.parent?.name === "site-context") obj.visible = false;
          return;
        }
        const mesh = obj as Mesh;
        if (mesh.userData.cineLit || mesh.parent?.name !== "site-context") return;
        const source = mesh.material as Material & { color?: Color };
        const color = source.color?.clone() ?? new Color("#8e9498");
        mesh.material = new MeshLambertMaterial({ color, side: DoubleSide });
        if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
        const reach = mesh.geometry.boundingSphere?.radius ?? 0;
        mesh.castShadow = reach > 4 && reach < 700;
        mesh.receiveShadow = true;
        mesh.userData.cineLit = true;
        source.dispose?.();
      });
    };
    paint();
    const pulse = window.setInterval(paint, 400);
    const stop = window.setTimeout(() => window.clearInterval(pulse), 30000);
    return () => {
      window.clearInterval(pulse);
      window.clearTimeout(stop);
    };
  }, [scene]);
  return null;
}

function Recorder({
  building,
  buildingCorners,
  siteCorners,
  preview,
}: {
  building: Sphere;
  buildingCorners: Vector3[];
  siteCorners: Vector3[];
  preview: boolean;
}) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);

  useEffect(() => {
    if (!(camera instanceof PerspectiveCamera)) return;
    let cancel = false;
    const lights: DirectionalLight[] = [];
    scene.traverse((obj) => {
      if (obj instanceof DirectionalLight) lights.push(obj);
    });
    const sun = lights[0];
    const sunTarget = scene.getObjectByName("cine-sun-target");
    if (!sun || !sunTarget) {
      publish({ phase: "The render light is missing", error: "The render light is missing" });
      return;
    }
    const key = sun;
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = PCFSoftShadowMap;
    gl.setSize(CINE_WIDTH, CINE_HEIGHT, false);
    gl.setClearColor(new Color("#000000"), 1);
    const draw = (t: number) => {
      gl.setSize(CINE_WIDTH, CINE_HEIGHT, false);
      const placed = placeCamera(camera, building, buildingCorners, siteCorners, t);
      aimSun(key, sunTarget, placed.look, Math.max(building.radius, 40));
      gl.render(scene, camera);
      return placed;
    };

    const handle = window.setTimeout(() => {
      if (cancel) return;
    void (async () => {
      try {
        if (cancel) return;
        if (preview) {
          publish({ phase: "Preview frames", frames: 3 });
          const frames = [
            { name: "01-aerial", t: 0 },
            { name: "02-orbit", t: 0.5 },
            { name: "03-axon", t: 1 },
          ];
          const shots: { name: string; jpeg: string }[] = [];
          for (const frame of frames) {
            const placed = draw(frame.t);
            gl.getContext().finish();
            const pixel = new Uint8Array(4);
            gl.getContext().readPixels(Math.floor(CINE_WIDTH / 2), Math.floor(CINE_HEIGHT / 2), 1, 1, gl.getContext().RGBA, gl.getContext().UNSIGNED_BYTE, pixel);
            const probe = document.createElement("canvas");
            probe.width = 96;
            probe.height = 28;
            const probeContext = probe.getContext("2d", { alpha: false });
            probeContext?.drawImage(gl.domElement, 0, 0, 96, 28);
            const sample = probeContext?.getImageData(0, 0, 96, 28).data;
            let maxLuma = 0;
            if (sample) {
              for (let index = 0; index < sample.length; index += 4) maxLuma = Math.max(maxLuma, sample[index], sample[index + 1], sample[index + 2]);
            }
            console.log(`[cine] ${frame.name} cam ${camera.position.x.toFixed(1)} ${camera.position.y.toFixed(1)} ${camera.position.z.toFixed(1)} look ${placed.look.x.toFixed(1)} ${placed.look.y.toFixed(1)} ${placed.look.z.toFixed(1)} dist ${placed.distance.toFixed(1)} radius ${building.radius.toFixed(1)} pixel ${pixel.join(",")} max ${maxLuma}`);
            await yieldFrame();
            shots.push({ name: frame.name, jpeg: gl.domElement.toDataURL("image/jpeg", 0.86) });
            publish({ phase: `Preview ${frame.name}`, frame: shots.length });
          }
          window.__cinePreviews = shots;
          window.__cinePreviewDone = true;
          publish({ phase: "Preview ready", done: true, frame: 3, error: null });
          return;
        }

        window.__cineGrab = (frame: number) => {
          draw(frame / (CINE_FRAMES - 1));
          gl.getContext().finish();
          return gl.domElement.toDataURL("image/jpeg", 0.92);
        };
        window.__cineReady = true;
        publish({ phase: "Ready to film", frame: 0, frames: CINE_FRAMES, error: null });
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : "The film could not be rendered.";
        publish({ phase: message, error: message });
        window.__cinePreviewDone = true;
      }
    })();
    }, 40);
    return () => {
      cancel = true;
      window.clearTimeout(handle);
    };
  }, [building, buildingCorners, camera, gl, preview, scene, siteCorners]);

  return null;
}

type FilmModel = {
  solids: BufferGeometry[];
  skin: BufferGeometry;
  building: Sphere;
  buildingCorners: Vector3[];
  siteCorners: Vector3[];
};

let buildOnce: Promise<FilmModel> | null = null;

function loadFilm() {
  if (!buildOnce) {
    buildOnce = (async () => {
      publish({ phase: "Loading the building" });
      const [bodies, substrate] = await Promise.all([
        loadEnclosureBodies<DisplayBodies>(),
        loadEnclosureSubstrate<PackedSubstrate>(),
      ]);
      if (!bodies.solids?.length) throw new Error("The building meshes came back empty.");
      const solids = bodies.solids.map(geometryFromPacked);
      publish({ phase: "Loading the finished enclosure" });
      const saved = await fetchFinalDisplayShell((label) => publish({ phase: label }));
      const shell = saved?.envelope ?? (await finishedEnclosure(substrate));
      const skin = skinGeometry(shell as Awaited<ReturnType<typeof finishedEnclosure>>);
      const box = {
        min: new Vector3(Infinity, Infinity, Infinity),
        max: new Vector3(-Infinity, -Infinity, -Infinity),
      };
      for (const geometry of solids) expand(box, geometry.getAttribute("position").array as Float32Array);
      expand(box, skin.getAttribute("position").array as Float32Array);
      const building = sphereFromBox(box);
      return { solids, skin, building, buildingCorners: boxCorners(box), siteCorners: parcelCorners(box) };
    })().catch((reason: unknown) => {
      buildOnce = null;
      throw reason;
    });
  }
  return buildOnce;
}

export function CinematicShot() {
  const [model, setModel] = useState<FilmModel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const preview = usePreview();
  const sunTarget = useRef(new Object3D());
  sunTarget.current.name = "cine-sun-target";

  useEffect(() => {
    let live = true;
    void loadFilm()
      .then((next) => {
        if (live) setModel(next);
      })
      .catch((reason: unknown) => {
        const message = reason instanceof Error ? reason.message : "The building could not be loaded.";
        console.error("[cine] load", reason);
        publish({ phase: message, error: message });
        window.__cinePreviewDone = true;
        if (live) setError(message);
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <div style={{ position: "fixed", inset: 0, background: "#000", zIndex: 40 }}>
      <Canvas
        dpr={1}
        frameloop="demand"
        gl={{
          antialias: true,
          alpha: false,
          preserveDrawingBuffer: true,
          powerPreference: "high-performance",
        }}
        camera={{ fov: 32, near: 1, far: 80000, position: [0, 400, 800] }}
        onCreated={({ gl }) => {
          gl.outputColorSpace = SRGBColorSpace;
          gl.toneMapping = ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.08;
          gl.setClearColor(new Color("#000000"), 1);
          gl.shadowMap.enabled = true;
          gl.shadowMap.type = PCFSoftShadowMap;
        }}
      >
        <hemisphereLight args={["#d5dde0", "#2a2724", 0.42]} />
        <ambientLight intensity={0.34} />
        <directionalLight
          name="cine-sun"
          castShadow
          color="#fff3e6"
          intensity={1.65}
          position={[180, 320, 140]}
          shadow-mapSize-width={2048}
          shadow-mapSize-height={2048}
          shadow-bias={-0.00018}
          shadow-normalBias={1.4}
          shadow-radius={8}
        />
        <primitive object={sunTarget.current} />
        <group scale={RENDER_GROUP_SCALE}>
          <SiteContextLayer />
          <LightSite />
          {model?.solids.map((geometry, index) => (
            <mesh key={`solid-${index}`} geometry={geometry} material={sharedSolid()} frustumCulled={false} castShadow receiveShadow />
          ))}
          {model ? (
            <mesh geometry={model.skin} material={sharedSkin()} frustumCulled={false} castShadow receiveShadow />
          ) : null}
        </group>
        {model ? (
          <Recorder
            building={model.building}
            buildingCorners={model.buildingCorners}
            siteCorners={model.siteCorners}
            preview={preview}
          />
        ) : null}
      </Canvas>
      {error ? <p style={{ position: "absolute", left: 24, bottom: 20, color: "#c77e5f" }}>{error}</p> : null}
    </div>
  );
}

let solidMaterial: MeshPhysicalMaterial | null = null;
let skinMaterial: MeshPhysicalMaterial | null = null;

function sharedSolid() {
  if (!solidMaterial) {
    solidMaterial = new MeshPhysicalMaterial({
      color: "#f4f1eb",
      roughness: 0.62,
      metalness: 0,
      side: DoubleSide,
      envMapIntensity: 0.25,
    });
  }
  return solidMaterial;
}

function sharedSkin() {
  if (!skinMaterial) {
    skinMaterial = new MeshPhysicalMaterial({
      color: "#f7f4ee",
      roughness: 0.55,
      metalness: 0,
      side: DoubleSide,
      envMapIntensity: 0.2,
    });
    skinMaterial.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aPore;\nattribute float aRim;\nattribute float aAge;\nattribute float aCover;\nvarying float vPore;\nvarying float vRim;\nvarying float vAge;\nvarying float vCover;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPore = aPore;\nvRim = aRim;\nvAge = aAge;\nvCover = aCover;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vPore;\nvarying float vRim;\nvarying float vAge;\nvarying float vCover;")
        .replace(
          "#include <clipping_planes_fragment>",
          `#include <clipping_planes_fragment>
          if (vCover < 0.14) discard;
          float opened = smoothstep(0.3, 0.95, vAge);
          float threshold = mix(1.02, 0.52, opened);
          if (vRim > 0.5 && opened < 0.4) discard;
          if (vRim < 0.5 && vPore > threshold) discard;`,
        );
    };
  }
  return skinMaterial;
}

function skinDepth() {
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
  depth.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aPore;\nattribute float aRim;\nattribute float aAge;\nattribute float aCover;\nvarying float vPore;\nvarying float vRim;\nvarying float vAge;\nvarying float vCover;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPore = aPore;\nvRim = aRim;\nvAge = aAge;\nvCover = aCover;");
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <clipping_planes_fragment>",
      `#include <clipping_planes_fragment>
      if (vCover < 0.14) discard;
      float opened = smoothstep(0.3, 0.95, vAge);
      float threshold = mix(1.02, 0.52, opened);
      if (vRim > 0.5 && opened < 0.4) discard;
      if (vRim < 0.5 && vPore > threshold) discard;`,
    );
  };
  return depth;
}

function usePreview() {
  const [preview, setPreview] = useState(false);
  useEffect(() => {
    setPreview(new URLSearchParams(window.location.search).get("preview") === "1");
  }, []);
  return preview;
}
