/**
 * Isolated CARVE and GLAZE previews. Does not register capabilities or write project data.
 * Run: npx tsx lib/interpretation/engine/preview-openings.ts
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { emptySubjects, type GeometryInstruction } from "@/lib/interpretation/pipeline/contracts";
import { loadStore } from "@/lib/interpretation/pipeline/store";
import { operationInputs } from "@/lib/interpretation/pipeline/working";
import { CARVE_PROBE_SOLID, GLAZE_PROBE_PAIR, LOBBY_SOLIDS, probeCarve, probeGlaze, type ProbeMesh } from "./opening-probes";

function boundsOf(positions: Float32Array) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    min[0] = Math.min(min[0], positions[index]);
    min[1] = Math.min(min[1], positions[index + 1]);
    min[2] = Math.min(min[2], positions[index + 2]);
    max[0] = Math.max(max[0], positions[index]);
    max[1] = Math.max(max[1], positions[index + 1]);
    max[2] = Math.max(max[2], positions[index + 2]);
  }
  return { min, max };
}

function cropBox(mesh: ProbeMesh, box: { min: number[]; max: number[] }, pad: number): ProbeMesh {
  const faces: number[] = [];
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const a = mesh.indices[index] * 3;
    const b = mesh.indices[index + 1] * 3;
    const c = mesh.indices[index + 2] * 3;
    const x = (mesh.positions[a] + mesh.positions[b] + mesh.positions[c]) / 3;
    const y = (mesh.positions[a + 1] + mesh.positions[b + 1] + mesh.positions[c + 1]) / 3;
    const z = (mesh.positions[a + 2] + mesh.positions[b + 2] + mesh.positions[c + 2]) / 3;
    if (x < box.min[0] - pad || x > box.max[0] + pad || y < box.min[1] - pad || y > box.max[1] + pad || z < box.min[2] - pad || z > box.max[2] + pad) continue;
    faces.push(mesh.indices[index], mesh.indices[index + 1], mesh.indices[index + 2]);
  }
  return packFaces(mesh, faces);
}

function cropNear(mesh: ProbeMesh, point: { x: number; y: number; z: number }, radius: number): ProbeMesh {
  const faces: number[] = [];
  const limit = radius * radius;
  for (let index = 0; index < mesh.indices.length; index += 3) {
    const a = mesh.indices[index] * 3;
    const b = mesh.indices[index + 1] * 3;
    const c = mesh.indices[index + 2] * 3;
    const x = (mesh.positions[a] + mesh.positions[b] + mesh.positions[c]) / 3;
    const y = (mesh.positions[a + 1] + mesh.positions[b + 1] + mesh.positions[c + 1]) / 3;
    const z = (mesh.positions[a + 2] + mesh.positions[b + 2] + mesh.positions[c + 2]) / 3;
    const dx = x - point.x;
    const dy = y - point.y;
    const dz = z - point.z;
    if (dx * dx + dy * dy + dz * dz <= limit) faces.push(mesh.indices[index], mesh.indices[index + 1], mesh.indices[index + 2]);
  }
  return packFaces(mesh, faces);
}

function packFaces(mesh: ProbeMesh, faces: number[]): ProbeMesh {
  const used = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (const vertex of faces) {
    let slot = used.get(vertex);
    if (slot === undefined) {
      slot = positions.length / 3;
      used.set(vertex, slot);
      positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
    }
    indices.push(slot);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function pack(mesh: ProbeMesh, stride = 1) {
  const faces: number[] = [];
  for (let index = 0; index < mesh.indices.length; index += 3 * stride) {
    faces.push(mesh.indices[index], mesh.indices[index + 1], mesh.indices[index + 2]);
  }
  const used = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (const vertex of faces) {
    let slot = used.get(vertex);
    if (slot === undefined) {
      slot = positions.length / 3;
      used.set(vertex, slot);
      positions.push(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
    }
    indices.push(slot);
  }
  return { positions, indices };
}

function lineScript(name: string, positions: Float32Array) {
  return `const ${name} = new Float32Array(${JSON.stringify(Array.from(positions))});`;
}

function meshScript(name: string, mesh: ProbeMesh, stride = 1) {
  const packed = pack(mesh, stride);
  return `const ${name} = { positions: new Float32Array(${JSON.stringify(packed.positions)}), indices: new Uint32Array(${JSON.stringify(packed.indices)}) };`;
}

function lobbyInstruction(): GeometryInstruction {
  return {
    contract: "interpretation-geometry-instruction-v1",
    id: "lobby-opening-probe",
    intentId: "lobby-opening-probe",
    category: "CARVE",
    name: "Lobby opening probe",
    scope: "room",
    scopeIds: ["private-staff-lobby"],
    zoneIds: [],
    subjects: {
      ...emptySubjects(),
      sourceRegions: LOBBY_SOLIDS.map((occupancyId) => ({ occupancyId, regionId: null })),
    },
    capabilityId: null,
    status: "ready",
    withhold: [],
    lineage: { assemblyId: "A07", assemblyRevision: "probe", intentRevision: "probe", voidStanding: "pose-unverified" },
  };
}

function meshOf(geometry: { solids: { occupancyIds: string[]; mesh: ProbeMesh | null }[] }, occupancyId: string): ProbeMesh {
  const mesh = geometry.solids.find((solid) => solid.occupancyIds.includes(occupancyId))?.mesh;
  return mesh ?? { positions: new Float32Array(), indices: new Uint32Array() };
}

async function main() {
  const store = loadStore();
  const prepared = operationInputs(store, lobbyInstruction(), "experiment", store.document.voidStanding ?? "pose-unverified", []);
  const geometry = prepared.context.geometry;
  const carve = await probeCarve(geometry);
  const glaze = probeGlaze(geometry);
  const left = meshOf(geometry, GLAZE_PROBE_PAIR[0]);
  const right = meshOf(geometry, GLAZE_PROBE_PAIR[1]);
  const host = meshOf(geometry, CARVE_PROBE_SOLID);
  const summary = {
    carve: {
      occupancyId: carve.occupancyId,
      approved: carve.approved,
      solidBasis: carve.solidBasis,
      voidStanding: carve.voidStanding,
      voidVerified: carve.voidVerified,
      probe: carve.probe,
      before: carve.before,
      after: carve.after ? { triangles: carve.after.triangles, volume: carve.after.volume, genus: carve.after.genus } : null,
      volumeRemoved: carve.volumeRemoved,
      boundaryEdges: carve.boundaryEdges,
      nonManifoldEdges: carve.nonManifoldEdges,
      watertight: carve.watertight,
      genus: carve.after?.genus ?? null,
      farSamples: carve.farSamples,
      farWithinQuarterFoot: carve.farWithinQuarterFoot,
      maxFarDistanceFt: carve.maxFarDistanceFt,
      failure: carve.failure,
    },
    glaze: {
      pair: glaze.pair,
      approved: glaze.approved,
      solidBasis: glaze.solidBasis,
      voidStanding: glaze.voidStanding,
      voidVerified: glaze.voidVerified,
      boundaryEdges: glaze.boundaryEdges,
      loopVertices: glaze.loopVertices,
      offsetFt: glaze.offsetFt,
      conformsToMeshOpening: glaze.conformsToMeshOpening,
      ribbonTriangles: glaze.ribbon ? glaze.ribbon.indices.length / 3 : 0,
      failure: glaze.failure,
    },
  };
  const out = path.join(process.env.TEMP ?? "C:/Users/renat/AppData/Local/Temp", "opening-probes.html");
  const carvedMesh = carve.after ? { positions: carve.after.positions, indices: carve.after.indices } : host;
  const ribbon = glaze.ribbon ?? { positions: new Float32Array(), indices: new Uint32Array() };
  const outline = glaze.outline ?? { positions: new Float32Array(), indices: new Uint32Array() };
  const facing = glaze.facing ?? { positions: new Float32Array(), indices: new Uint32Array() };
  const localSource = cropNear(host, carve.probe, 18);
  const localCarve = cropNear(carvedMesh, carve.probe, 18);
  const glazeBox = boundsOf(outline.positions.length ? outline.positions : ribbon.positions);
  const localLeft = cropBox(left, glazeBox, 8);
  const localRight = cropBox(right, glazeBox, 8);
  const direction = glaze.direction ?? { x: 1, y: 0, z: 0 };
  const carveNote = carve.failure ?? `Removed ${carve.volumeRemoved?.toFixed(1) ?? "0"} cubic ft. Genus ${carve.after?.genus ?? "—"}. Boundary edges ${carve.boundaryEdges ?? "—"}. Watertight ${carve.watertight ? "yes" : "no"}.`;
  const glazeNote = glaze.failure ?? `Mesh boundary edges ${glaze.boundaryEdges.join(" / ")}. Outline ${glaze.loopVertices} edges. Sheet offset ${glaze.offsetFt.toFixed(2)} ft. Conforms to a mesh opening: ${glaze.conformsToMeshOpening ? "yes" : "no"}.`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Opening probes</title>
<style>
html,body{margin:0;background:#000;color:#f5f5f2;font:12px/1.45 sans-serif}
body{width:980px}
h1{margin:18px 16px 8px;font-size:13px;font-weight:500;letter-spacing:.12em;text-transform:uppercase}
.grid{display:grid;grid-template-columns:1fr 1fr}
figure{margin:0;position:relative;height:460px;border-top:1px solid #2a2a2a;border-right:1px solid #2a2a2a}
figcaption{position:absolute;z-index:2;left:14px;top:12px;right:14px;letter-spacing:.06em;text-transform:uppercase}
canvas{width:100%;height:100%;display:block}
</style></head><body>
<h1>Carve · ${carve.occupancyId} · not an approved opening</h1>
<p style="margin:0 16px 10px;letter-spacing:.04em;text-transform:uppercase">${carveNote}</p>
<div class="grid">
<figure><figcaption>Refined source</figcaption><canvas id="carve-source"></canvas></figure>
<figure><figcaption>Subtraction volume</figcaption><canvas id="carve-cutter"></canvas></figure>
<figure><figcaption>Resulting morphology</figcaption><canvas id="carve-result"></canvas></figure>
<figure><figcaption>Before and after</figcaption><canvas id="carve-compare"></canvas></figure>
</div>
<h1>Glaze · ${glaze.pair.join(" / ")} · not an approved condition</h1>
<p style="margin:0 16px 10px;letter-spacing:.04em;text-transform:uppercase">${glazeNote}</p>
<div class="grid">
<figure><figcaption>Facing solids. Mesh openings ${glaze.boundaryEdges.join(" / ")}</figcaption><canvas id="glaze-opening"></canvas></figure>
<figure><figcaption>Extracted boundary</figcaption><canvas id="glaze-boundary"></canvas></figure>
<figure><figcaption>Transparent sheet</figcaption><canvas id="glaze-sheet"></canvas></figure>
<figure><figcaption>Combined · exterior</figcaption><canvas id="glaze-exterior"></canvas></figure>
<figure><figcaption>Combined · interior</figcaption><canvas id="glaze-interior"></canvas></figure>
</div>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js"}}</script>
<script type="module">
import * as THREE from "three";
${meshScript("source", localSource, 1)}
${meshScript("cutter", carve.cutter, 1)}
${meshScript("carved", localCarve, 1)}
${meshScript("left", localLeft, 1)}
${meshScript("right", localRight, 1)}
${meshScript("facing", facing, 1)}
${meshScript("ribbon", ribbon, 1)}
${lineScript("outline", outline.positions)}
const glazeDirection = new THREE.Vector3(${direction.x}, ${direction.y}, ${-direction.z}).normalize();
function add(scene, mesh, color, opacity, wireframe) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.02, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthWrite: opacity > 0.8, wireframe });
  const body = new THREE.Mesh(geometry, material);
  body.scale.z = -1;
  scene.add(body);
  return body;
}
function addLines(scene, positions, color) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color }));
  lines.scale.z = -1;
  scene.add(lines);
  return lines;
}
function fill(scene, items) {
  const box = new THREE.Box3();
  for (const item of items) {
    const body = item.lines ? addLines(scene, item.lines, item.color) : add(scene, item.data, item.color, item.opacity, item.wireframe === true);
    box.expandByObject(body);
  }
  return box;
}
function shot(canvas, items, cam) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(1);
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  renderer.setClearColor(0x000000, 1);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xf2f2f0, 0x1a1a1a, 0.75));
  const key = new THREE.DirectionalLight(0xfff8f2, 1.25);
  key.position.copy(cam.position);
  scene.add(key);
  fill(scene, items);
  const camera = new THREE.PerspectiveCamera(32, canvas.clientWidth / canvas.clientHeight, 0.2, 8000);
  camera.up.set(0, 1, 0);
  camera.position.copy(cam.position);
  camera.lookAt(cam.target);
  renderer.render(scene, camera);
}
function look(box, direction, scale) {
  const target = box.getCenter(new THREE.Vector3());
  const distance = Math.max(box.getSize(new THREE.Vector3()).length(), 4) * scale;
  return { target, position: target.clone().add(direction.clone().normalize().multiplyScalar(distance)) };
}
const carveBox = fill(new THREE.Scene(), [
  { data: source, color: 0xd4cfc6, opacity: 1 },
  { data: cutter, color: 0xc77e5f, opacity: 1 },
  { data: carved, color: 0xd4cfc6, opacity: 1 },
]);
const carveCamera = look(carveBox, new THREE.Vector3(0.75, 0.38, 0.9), 0.85);
const glazeBox = fill(new THREE.Scene(), [
  { data: left, color: 0xd4cfc6, opacity: 1 },
  { data: right, color: 0xd4cfc6, opacity: 1 },
  { data: ribbon, color: 0x49d7de, opacity: 1 },
]);
const exterior = look(glazeBox, glazeDirection, 0.72);
const interior = look(glazeBox, glazeDirection.clone().multiplyScalar(-1), 0.72);
shot(document.querySelector("#carve-source"), [{ data: source, color: 0xd4cfc6, opacity: 1 }], carveCamera);
shot(document.querySelector("#carve-cutter"), [{ data: source, color: 0xd4cfc6, opacity: 0.28 }, { data: cutter, color: 0xc77e5f, opacity: 0.72 }], carveCamera);
shot(document.querySelector("#carve-result"), [{ data: carved, color: 0xd4cfc6, opacity: 1 }], carveCamera);
shot(document.querySelector("#carve-compare"), [{ data: source, color: 0xd4cfc6, opacity: 0.28 }, { data: carved, color: 0xd4cfc6, opacity: 1 }, { data: cutter, color: 0xc77e5f, opacity: 0.35, wireframe: true }], carveCamera);
const solids = [{ data: left, color: 0xd4cfc6, opacity: 0.4 }, { data: right, color: 0xd4cfc6, opacity: 0.4 }];
shot(document.querySelector("#glaze-opening"), [...solids, { data: facing, color: 0xd4cfc6, opacity: 0.9 }], exterior);
shot(document.querySelector("#glaze-boundary"), [...solids, { lines: outline, color: 0x49d7de }], exterior);
shot(document.querySelector("#glaze-sheet"), [{ data: ribbon, color: 0x49d7de, opacity: 0.72 }], exterior);
shot(document.querySelector("#glaze-exterior"), [...solids, { data: ribbon, color: 0x49d7de, opacity: 0.8 }], exterior);
shot(document.querySelector("#glaze-interior"), [...solids, { data: ribbon, color: 0x49d7de, opacity: 0.8 }], interior);
</script></body></html>`;
  writeFileSync(out, html);
  console.log(JSON.stringify(summary, null, 2));
  console.log(out);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
