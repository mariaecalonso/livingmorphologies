import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

const CLAY = 0xd6d2ca;
const CYAN = 0x49d7de;
const LEVELS = ["original", "L1", "S3", "S6", "S10", "S6L"];
const TITLES = { original: "ORIGINAL", L1: "L1", S3: "SMOOTH-3", S6: "SMOOTH-6", S10: "SMOOTH-10", S6L: "SMOOTH-6-LEAN" };

function meshFrom(raw) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(raw.positions, 3));
  geo.setIndex(new THREE.BufferAttribute(raw.indices, 1));
  geo.computeVertexNormals();
  return geo;
}

function boundsOf(geo) {
  geo.computeBoundingBox();
  const b = geo.boundingBox;
  const center = new THREE.Vector3();
  b.getCenter(center);
  const size = new THREE.Vector3();
  b.getSize(size);
  return { box: b, center, size };
}

function figure() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0xc77e5f, roughness: 0.7 });
  const add = (w, h, d, x, y, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    g.add(m);
  };
  add(0.7, 0.7, 0.7, 0, 5.55, 0);
  add(1.1, 2.2, 0.55, 0, 4.0, 0);
  add(0.35, 2.4, 0.4, -0.28, 1.2, 0);
  add(0.35, 2.4, 0.4, 0.28, 1.2, 0);
  return g;
}

function labelSprite(text) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#e7e2d8";
  ctx.font = "28px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(text, 128, 40);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthTest: false }));
  sprite.scale.set(18, 4.5, 1);
  return sprite;
}

function bootWalls(pack) {
  const names = Object.keys(pack.display);
  const geos = {};
  const info = {};
  for (const name of names) {
    geos[name] = {};
    for (const level of LEVELS) geos[name][level] = meshFrom(pack.display[name][level]);
    info[name] = boundsOf(geos[name].original);
  }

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

  const ground = new THREE.GridHelper(400, 40, 0x3a4448, 0x2a3236);
  ground.position.y = 0;
  scene.add(ground);
  const person = figure();
  scene.add(person);

  const clay = new THREE.MeshStandardMaterial({ color: CLAY, roughness: 0.62, metalness: 0 });
  const ghostMat = new THREE.MeshStandardMaterial({ color: CYAN, transparent: true, opacity: 0.22, roughness: 1, depthWrite: false });
  const groups = {};
  const ghosts = {};
  const tags = {};
  for (const name of names) {
    groups[name] = {};
    ghosts[name] = {};
    tags[name] = {};
    for (const level of LEVELS) {
      const mesh = new THREE.Mesh(geos[name][level], clay);
      scene.add(mesh);
      groups[name][level] = mesh;
      const ghost = new THREE.Mesh(geos[name].original, ghostMat);
      ghost.visible = false;
      scene.add(ghost);
      ghosts[name][level] = ghost;
      const tag = labelSprite(TITLES[level]);
      tag.visible = false;
      scene.add(tag);
      tags[name][level] = tag;
    }
  }

  const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.2, 4000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 3;
  controls.maxDistance = 1400;
  controls.maxPolarAngle = Math.PI * 0.96;
  controls.zoomSpeed = 0.8;
  controls.rotateSpeed = 0.7;
  controls.panSpeed = 0.7;

  let cluster = names[0];
  let level = "original";
  let compare = false;
  let ghostOn = false;
  let wire = false;
  let home = null;

  const readout = document.getElementById("readout");
  const clusterSel = document.getElementById("cluster");
  const levelSel = document.getElementById("level");
  for (const name of names) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    clusterSel.appendChild(opt);
  }

  function span() {
    const s = info[cluster].size;
    return Math.max(s.x, s.z, 20);
  }

  function placePerson(origin) {
    const b = info[cluster].box;
    person.position.set(origin.x + b.min.x - info[cluster].center.x - 8, 0, origin.z + b.min.z - info[cluster].center.z);
  }

  function layout() {
    const gap = span() + 16;
    const origin = info[cluster].center;
    for (const name of names) {
      const showCluster = name === cluster;
      LEVELS.forEach((key, index) => {
        const mesh = groups[name][key];
        const ghost = ghosts[name][key];
        const tag = tags[name][key];
        const on = showCluster && (compare || key === level);
        mesh.visible = on;
        ghost.visible = on && ghostOn && key !== "original";
        tag.visible = on && compare;
        const shift = compare ? (index - 2.5) * gap : 0;
        mesh.position.set(shift, 0, 0);
        ghost.position.set(shift, 0, 0);
        const top = info[cluster].box.max.y + 4;
        tag.position.set(shift + origin.x, top, origin.z);
      });
    }
    ground.position.set(origin.x, 0, origin.z);
    placePerson(origin);
    clay.wireframe = wire;
  }

  function frame(mode) {
    const b = info[cluster].box;
    const c = info[cluster].center.clone();
    let radius = Math.max(b.getSize(new THREE.Vector3()).length() * 0.55, 12);
    camera.up.set(0, 1, 0);
    if (compare && mode === "perspective") radius = Math.max(radius, (span() + 16) * 4.2);
    if (mode === "plan") {
      camera.up.set(-1, 0, 0);
      camera.position.set(c.x, c.y + radius * 2.2, c.z);
    } else if (mode === "elevation") {
      const alongX = b.max.z - b.min.z >= b.max.x - b.min.x;
      camera.position.set(alongX ? b.max.x + radius : c.x, c.y, alongX ? c.z : b.max.z + radius);
    } else if (mode === "walk") {
      const geo = geos[cluster][level];
      const pos = geo.attributes.position;
      const nor = geo.attributes.normal;
      let best = 0, score = -1;
      for (let i = 0; i < pos.count; i += 7) {
        const y = pos.getY(i);
        if (y < 3 || y > 8) continue;
        const ny = Math.abs(nor.getY(i));
        if (ny > 0.45) continue;
        const edge = Math.abs(pos.getX(i) - c.x) + Math.abs(pos.getZ(i) - c.z);
        if (edge > score) { score = edge; best = i; }
      }
      const n = new THREE.Vector3(nor.getX(best), 0, nor.getZ(best)).normalize();
      if (n.lengthSq() < 0.2) n.set(1, 0, 0);
      const p = new THREE.Vector3(pos.getX(best), 5.5, pos.getZ(best));
      const tangent = new THREE.Vector3(-n.z, 0, n.x);
      camera.position.copy(p).addScaledVector(n, 6);
      c.copy(p).addScaledVector(tangent, 16);
      c.y = 5.5;
    } else {
      camera.position.set(c.x + radius * 0.85, c.y + radius * 0.5, c.z + radius * 1.05);
    }
    controls.target.copy(c);
    controls.update();
    home = { pos: camera.position.clone(), target: controls.target.clone(), up: camera.up.clone() };
  }

  function fillReadout() {
    const row = pack.metrics[cluster][level];
    const noise = row ? row[0].toFixed(0) : "—";
    const bumps = row ? row[1].toFixed(1) : "—";
    const thick = row ? row[2].toFixed(2) : "—";
    const lean = row ? row[3].toFixed(0) : "—";
    const upright = row ? row[4].toFixed(0) : "—";
    readout.textContent = `${TITLES[level]}  ·  noise ${noise}% of L1  ·  bumps ${bumps} / 1000 sq ft  ·  thickness ${thick} ft  ·  lean 5–30° ${lean}%  ·  within 5° of vertical ${upright}%`;
  }

  function apply() {
    layout();
    fillReadout();
    clusterSel.value = cluster;
    levelSel.value = level;
  }

  function setLevel(next) {
    level = next;
    apply();
  }

  clusterSel.onchange = () => { cluster = clusterSel.value; apply(); frame("perspective"); };
  levelSel.onchange = () => setLevel(levelSel.value);
  document.getElementById("compare").onchange = (event) => { compare = event.target.checked; apply(); if (compare) frame("perspective"); };
  document.getElementById("ghost").onchange = (event) => { ghostOn = event.target.checked; apply(); };
  document.getElementById("wire").onchange = (event) => { wire = event.target.checked; clay.wireframe = wire; };
  document.getElementById("perspective").onclick = () => frame("perspective");
  document.getElementById("plan").onclick = () => frame("plan");
  document.getElementById("elevation").onclick = () => frame("elevation");
  document.getElementById("walk").onclick = () => frame("walk");

  addEventListener("keydown", (event) => {
    if (event.key >= "1" && event.key <= "6") { setLevel(LEVELS[Number(event.key) - 1]); return; }
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const i = LEVELS.indexOf(level);
      const step = event.key === "ArrowRight" ? 1 : -1;
      setLevel(LEVELS[(i + step + LEVELS.length) % LEVELS.length]);
      event.preventDefault();
    }
  });
  renderer.domElement.addEventListener("dblclick", () => {
    if (!home) return;
    camera.up.copy(home.up);
    camera.position.copy(home.pos);
    controls.target.copy(home.target);
    controls.update();
  });
  addEventListener("resize", () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  apply();
  frame("perspective");
  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });
}

globalThis.bootWalls = bootWalls;
