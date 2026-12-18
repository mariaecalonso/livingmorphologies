import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

const LEVELS = ["enclosure", "clusters", "smooth", "floor", "fit", "openings", "complete"];
const TITLES = { enclosure: "ENCLOSURE", clusters: "CLUSTERS", smooth: "SMOOTH", floor: "FLOOR", fit: "FIT TO SKIN", openings: "OPENINGS", complete: "COMPLETE" };
const SKIN = { enclosure: "shell", clusters: "ghost", smooth: "ghost", floor: "ghost", fit: "shell", openings: "shell", complete: "shell" };

function meshFrom(raw) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(raw.positions, 3));
  geo.setIndex(new THREE.BufferAttribute(raw.indices, 1));
  geo.computeVertexNormals();
  return geo;
}

function bootChunk(pack) {
  const geos = {};
  for (const level of LEVELS) geos[level] = meshFrom(pack.display[level]);
  const bounds = new THREE.Box3().setFromBufferAttribute(geos.smooth.attributes.position);
  const center = new THREE.Vector3();
  bounds.getCenter(center);
  const size = new THREE.Vector3();
  bounds.getSize(size);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.setClearColor(0x0c0c0c);
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xf4f1ea, 0x1c2428, 0.55));
  scene.add(new THREE.AmbientLight(0xffffff, 0.18));
  const sun = new THREE.DirectionalLight(0xfff6ea, 1.15);
  sun.position.set(40, 80, 30);
  scene.add(sun);
  const ground = new THREE.GridHelper(Math.max(size.x, size.z) * 1.4, 40, 0x3a4448, 0x2a3236);
  ground.position.set(center.x, 0, center.z);
  scene.add(ground);

  const clay = new THREE.MeshStandardMaterial({ color: 0xd6d2ca, roughness: 0.62 });
  const ghostMat = new THREE.MeshStandardMaterial({ color: 0x49d7de, transparent: true, opacity: 0.22, roughness: 1, depthWrite: false });
  const shellMat = new THREE.MeshStandardMaterial({ color: 0x49d7de, transparent: true, opacity: 0.28, roughness: 1, depthWrite: false, side: THREE.DoubleSide });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x49d7de, transparent: true, opacity: 0.1 });
  const meshes = {};
  for (const level of LEVELS) {
    meshes[level] = new THREE.Mesh(geos[level], level === "enclosure" ? shellMat : clay);
    scene.add(meshes[level]);
  }
  const ghost = new THREE.Mesh(geos.clusters, ghostMat);
  ghost.visible = false;
  scene.add(ghost);
  const skinGeo = meshFrom(pack.display.skin);
  const skinShell = new THREE.Mesh(skinGeo, shellMat);
  skinShell.renderOrder = 2;
  scene.add(skinShell);
  const skinEdge = new THREE.LineSegments(new THREE.EdgesGeometry(skinGeo, 12), edgeMat);
  skinEdge.renderOrder = 3;
  scene.add(skinEdge);

  const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.2, 4000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxDistance = 1400;
  controls.maxPolarAngle = Math.PI * 0.96;

  let level = "enclosure";
  let ghostOn = false;
  let skinOverride = null;
  const readout = document.getElementById("readout");
  const levelSel = document.getElementById("level");
  const skinButton = document.getElementById("skin");

  function apply() {
    for (const key of LEVELS) meshes[key].visible = key === level;
    ghost.visible = ghostOn && level !== "clusters" && level !== "enclosure";
    clay.wireframe = document.getElementById("wire").checked;
    const mode = skinOverride || SKIN[level];
    const stageIsSkin = level === "enclosure";
    skinShell.visible = !stageIsSkin && mode === "shell";
    skinEdge.visible = !stageIsSkin && mode === "ghost";
    const row = pack.metrics[level] || {};
    readout.textContent = `${TITLES[level]}  ·  skin ${mode}  ·  ${pack.boundary}  ·  ${row.entrances || "no openings yet"}  ·  closed ${row.closedSolid || ""}`;
    levelSel.value = level;
    skinButton.textContent = `skin ${mode}`;
  }

  function frame(mode) {
    const radius = Math.max(size.length() * 0.55, 12);
    const c = center.clone();
    camera.up.set(0, 1, 0);
    if (mode === "plan") {
      camera.up.set(-1, 0, 0);
      camera.position.set(c.x, c.y + radius * 2.2, c.z);
    } else if (mode === "walk") {
      camera.position.set(bounds.min.x + size.x * 0.35, 5.5, bounds.min.z + size.z * 0.45);
      c.set(center.x, 5.5, center.z);
    } else {
      camera.position.set(c.x + radius * 0.85, c.y + radius * 0.5, c.z + radius * 1.05);
    }
    controls.target.copy(c);
    controls.update();
  }

  levelSel.onchange = () => { level = levelSel.value; skinOverride = null; apply(); };
  skinButton.onclick = () => {
    const order = ["off", "ghost", "shell"];
    const mode = skinOverride || SKIN[level];
    skinOverride = order[(order.indexOf(mode) + 1) % order.length];
    apply();
  };
  document.getElementById("ghost").onchange = (event) => { ghostOn = event.target.checked; apply(); };
  document.getElementById("wire").onchange = () => apply();
  document.getElementById("perspective").onclick = () => frame("perspective");
  document.getElementById("plan").onclick = () => frame("plan");
  document.getElementById("walk").onclick = () => frame("walk");
  addEventListener("keydown", (event) => {
    if (event.key >= "1" && event.key <= "7") { level = LEVELS[Number(event.key) - 1]; skinOverride = null; apply(); return; }
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const step = event.key === "ArrowRight" ? 1 : -1;
      level = LEVELS[(LEVELS.indexOf(level) + step + LEVELS.length) % LEVELS.length];
      apply();
      event.preventDefault();
    }
  });
  addEventListener("resize", () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });
  apply();
  frame("perspective");
  renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
}

globalThis.bootChunk = bootChunk;
