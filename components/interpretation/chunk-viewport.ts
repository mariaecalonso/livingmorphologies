"use client";

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export type ViewPart = { id: string; positions: Float32Array; indices: Uint32Array; slab?: boolean };

/** Cool near-white. Every chunk part shares this albedo; the mesh has no separate floor and wall colors. */
const CLAY = 0xe8e9eb;
const PREVIEW = 0xf4f4f2;
/** Original-cluster overlay. Warm neutral, same low opacity as before. */
const GHOST = 0xe6e1d8;
const STUB = 0xc77e5f;
const SKIN_SHELL = 0xf4f1ea;
const SKIN_GHOST = 0xf3efe8;
const GRID_MINOR = new THREE.Color(0.55, 0.55, 0.56);
const GRID_MAJOR = new THREE.Color(0.78, 0.78, 0.79);
const GLASS = 0x7db8b8;
const GLASS_OPACITY = 0.25;
const SHELL_OPACITY = 0.28;
const GHOST_SKIN_OPACITY = 0.09;
const MINOR_FT = 10;
const MAJOR_FT = 50;
/** Upper left of the axonometric view, slightly in front of the model. World direction, not the camera. */
const KEY_DIR = new THREE.Vector3(-0.42, 1.34, 0.88).normalize();
/** Behind the model, opposite the axonometric camera, so the silhouette lifts off the ground. */
const RIM_DIR = new THREE.Vector3(-0.62, 0.42, -0.7).normalize();
const ORANGE_RIM = new THREE.Color(0xc77e5f);
const CYAN_RIM = new THREE.Color(0x49d7de);

function signature(parts: readonly ViewPart[] | null) {
  if (!parts) return "";
  return parts.map((part) => `${part.id}:${part.positions.length}:${part.indices.length}`).join("|");
}

function boundsOf(parts: readonly ViewPart[]) {
  const box = new THREE.Box3();
  for (const part of parts) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
    geometry.computeBoundingBox();
    if (geometry.boundingBox) box.union(geometry.boundingBox);
    geometry.dispose();
  }
  return box;
}

function previewMaterial(opacity: number, color: number) {
  return new THREE.MeshLambertMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: opacity > 0.9,
    polygonOffset: opacity < 1,
    polygonOffsetFactor: opacity < 1 ? -1 : 0,
    polygonOffsetUnits: opacity < 1 ? -1 : 0,
  });
}

function clayMaterial(opacity: number, color: number, slab = false) {
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.9,
    metalness: 0,
    vertexColors: false,
    transparent: opacity < 1,
    opacity,
    side: THREE.DoubleSide,
    shadowSide: THREE.FrontSide,
    depthWrite: opacity > 0.9,
    polygonOffset: slab || opacity < 1,
    polygonOffsetFactor: slab ? 1 : opacity < 1 ? -1 : 0,
    polygonOffsetUnits: slab ? 1 : opacity < 1 ? -1 : 0,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uOrangeRim = { value: ORANGE_RIM };
    shader.uniforms.uCyanRim = { value: CYAN_RIM };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vChunkWorldNormal;")
      .replace(
        "#include <beginnormal_vertex>",
        `#include <beginnormal_vertex>
        vChunkWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vChunkWorldNormal;\nuniform vec3 uOrangeRim;\nuniform vec3 uCyanRim;")
      .replace(
        "vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;",
        `vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;
      {
        float facing = clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
        float edge = pow(1.0 - facing, 1.55);
        outgoingLight *= mix(1.0, 0.72, edge);
        float left = smoothstep(0.15, -0.35, vChunkWorldNormal.x);
        float right = smoothstep(0.15, -0.35, vChunkWorldNormal.z);
        float silhouette = pow(1.0 - facing, 5.0);
        outgoingLight += (uOrangeRim * left + uCyanRim * right) * silhouette * 0.05;
      }`,
      );
  };
  return material;
}

function buildGroup(parts: readonly ViewPart[], opacity: number, color: number, dashed: boolean, preview = false) {
  const group = new THREE.Group();
  const materials: THREE.Material[] = [];
  for (const part of parts) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
    geometry.computeVertexNormals();
    const material = preview ? previewMaterial(opacity, color) : clayMaterial(opacity, color, part.slab === true);
    materials.push(material);
    const mesh = new THREE.Mesh(geometry, material);
    const physical = !preview && opacity > 0.9 && color !== GHOST;
    mesh.castShadow = physical;
    mesh.receiveShadow = false;
    group.add(mesh);
    if (dashed && part.positions.length < 5000) {
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry),
        new THREE.LineDashedMaterial({ color, dashSize: 1.4, gapSize: 0.7, transparent: true, opacity: 0.9 }),
      );
      edges.computeLineDistances();
      materials.push(edges.material);
      group.add(edges);
    }
  }
  return { group, materials };
}

function disposeGroup(group: THREE.Group) {
  group.traverse((node) => {
    if (node instanceof THREE.Mesh || node instanceof THREE.LineSegments) {
      node.geometry.dispose();
      const material = node.material;
      if (Array.isArray(material)) material.forEach((item) => item.dispose());
      else material.dispose();
    }
  });
}

type Slot = { group: THREE.Group; materials: THREE.Material[]; opacity: number; target: number; base: number };

function buildGlass(parts: readonly ViewPart[]) {
  const group = new THREE.Group();
  const materials: THREE.Material[] = [];
  for (const part of parts) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
    const material = new THREE.MeshBasicMaterial({
      color: GLASS,
      transparent: true,
      opacity: GLASS_OPACITY,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    materials.push(material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 2;
    group.add(mesh);
  }
  group.renderOrder = 2;
  return { group, materials };
}

function buildSkin(parts: readonly ViewPart[], mode: "shell" | "ghost", edges = false) {
  const group = new THREE.Group();
  const materials: THREE.Material[] = [];
  const opacity = mode === "shell" ? SHELL_OPACITY : GHOST_SKIN_OPACITY;
  for (const part of parts) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
    const material = new THREE.MeshBasicMaterial({
      color: mode === "ghost" ? SKIN_GHOST : SKIN_SHELL,
      transparent: true,
      opacity,
      wireframe: mode === "ghost",
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    materials.push(material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 3;
    group.add(mesh);
    if (mode === "shell" && edges) {
      const lines = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry, 18),
        new THREE.LineBasicMaterial({ color: 0xf2f2ee, transparent: true, opacity: 0.72, depthWrite: false }),
      );
      lines.material.userData.shellEdge = true;
      lines.renderOrder = 4;
      materials.push(lines.material);
      group.add(lines);
    }
  }
  group.renderOrder = 3;
  return { group, materials, base: opacity };
}

function shadowCatcher() {
  const material = new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.42, transparent: true, depthWrite: false });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `varying vec3 vGround;\n${shader.vertexShader.replace(
      "#include <project_vertex>",
      `#include <project_vertex>
      vGround = position;`,
    )}`;
    shader.fragmentShader = `varying vec3 vGround;\n${shader.fragmentShader.replace(
      "gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );",
      `float radial = clamp(length(vGround.xz) * 2.0, 0.0, 1.0);
      float fade = 1.0 - smoothstep(0.42, 1.0, radial);
      gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) * fade );`,
    )}`;
  };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  return mesh;
}

function groundGrid() {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uMinor: { value: GRID_MINOR.clone() },
      uMajor: { value: GRID_MAJOR.clone() },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uCam: { value: new THREE.Vector2() },
      uFar: { value: 1 },
    },
    vertexShader: `
      varying vec2 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      uniform vec3 uMinor;
      uniform vec3 uMajor;
      uniform vec2 uResolution;
      uniform vec2 uCam;
      uniform float uFar;
      varying vec2 vWorld;
      float distTo(float coord, float spacing) {
        float wrapped = abs(mod(coord + spacing * 0.5, spacing) - spacing * 0.5);
        return wrapped;
      }
      float stroke(float coord, float spacing, float width) {
        return 1.0 - smoothstep(width, width * 2.0, distTo(coord, spacing));
      }
      void main() {
        float px = max(fwidth(vWorld.x), fwidth(vWorld.y)) * 0.9;
        float minor = max(stroke(vWorld.x, ${MINOR_FT}.0, px), stroke(vWorld.y, ${MINOR_FT}.0, px));
        float major = max(stroke(vWorld.x, ${MAJOR_FT}.0, px * 1.35), stroke(vWorld.y, ${MAJOR_FT}.0, px * 1.35));
        float alpha = max(minor * 0.12, major * 0.18);
        vec2 q = abs(gl_FragCoord.xy / uResolution - 0.5) * 2.0;
        float edge = (1.0 - smoothstep(0.22, 1.0, q.x)) * (1.0 - smoothstep(0.22, 1.0, q.y));
        float reach = length(vWorld - uCam) / max(uFar, 1.0);
        float farFade = 1.0 - smoothstep(0.62, 0.96, reach);
        alpha *= edge * farFade;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(mix(uMinor, uMajor, major), alpha);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.002;
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.renderOrder = 1;
  return { mesh, material };
}

export class ChunkViewport {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls | null;
  private readonly clock = new THREE.Clock();
  private readonly margin: number;
  private readonly heightFill: number | null;
  private readonly widthFill: number | null;
  private frameId = 0;
  private framed = false;
  private userMoved = false;
  private solid: Slot | null = null;
  private outgoing: Slot | null = null;
  private ghost: THREE.Group | null = null;
  private glass: THREE.Group | null = null;
  private skin: Slot | null = null;
  private skinOut: Slot | null = null;
  private solidKey = "";
  private ghostKey = "";
  private glassKey = "";
  private skinKey = "";
  private frameKey = "";
  private heldBox: THREE.Box3 | null = null;
  /** 1 is the fitted frame. Above 1 eases the camera back after the fit. */
  private frameSlack = 1;
  private slackTarget = 1;
  private gaze: "axo" | "top" = "axo";
  /** Shared with Top: stored +Z (north) is reflected so AXO is not a mirror of the plan. */
  private readonly plan = new THREE.Group();
  private viewWidth = 0;
  private viewHeight = 0;
  private readonly stageView: boolean;
  private readonly key: THREE.DirectionalLight;
  private readonly rim: THREE.DirectionalLight;
  private readonly ground: THREE.Group;
  private readonly gridMesh: THREE.Mesh | null;
  private readonly gridMat: THREE.ShaderMaterial | null;
  private gridOn = true;
  private readonly scaleA = new THREE.Vector3();
  private readonly scaleB = new THREE.Vector3();
  private readonly gridCorner = new THREE.Vector3();
  private readonly gridResolution = new THREE.Vector2(1, 1);
  private lastScalePx = -1;

  constructor(canvas: HTMLCanvasElement, options?: { interactive?: boolean; margin?: number; heightFill?: number; widthFill?: number; clearAlpha?: number }) {
    this.margin = options?.margin ?? 1.2;
    this.heightFill = options?.heightFill ?? null;
    this.widthFill = options?.widthFill ?? null;
    const clearAlpha = options?.clearAlpha ?? 1;
    this.stageView = options?.interactive !== false;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: clearAlpha < 1 || this.stageView });
    this.renderer.setClearColor(0x000000, this.stageView ? 0 : clearAlpha);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = this.stageView ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    this.renderer.toneMappingExposure = this.stageView ? 1.05 : 1;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.shadowMap.enabled = this.stageView;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.5, 8000);
    this.camera.up.set(0, 1, 0);
    this.camera.position.set(80, 50, 80);
    this.scene.add(this.plan);
    if (this.stageView) {
      this.scene.add(new THREE.HemisphereLight(0xd2d3d6, 0x8e9094, 0.36));
      this.key = new THREE.DirectionalLight(0xfff6ea, 4.4);
      this.key.position.copy(KEY_DIR).multiplyScalar(120);
      this.key.castShadow = true;
      this.key.shadow.mapSize.set(2048, 2048);
      this.key.shadow.bias = -0.00025;
      this.key.shadow.normalBias = 0.35;
      this.key.shadow.radius = 2.5;
      this.rim = new THREE.DirectionalLight(0xe4e6e8, 0.42);
      this.rim.position.copy(RIM_DIR).multiplyScalar(120);
    } else {
      this.scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d8d6, 0.9));
      this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
      this.key = new THREE.DirectionalLight(0xffffff, 0.55);
      this.key.position.set(40, 80, 20);
      this.rim = new THREE.DirectionalLight(0xffffff, 0);
    }
    this.scene.add(this.key);
    this.scene.add(this.key.target);
    this.scene.add(this.rim);
    this.scene.add(this.rim.target);
    if (this.stageView) {
      const grid = groundGrid();
      this.gridMat = grid.material;
      this.gridMesh = grid.mesh;
      this.ground = new THREE.Group();
      this.ground.add(shadowCatcher());
      this.ground.visible = false;
      this.scene.add(this.ground);
      grid.mesh.frustumCulled = false;
      this.scene.add(grid.mesh);
    } else {
      this.gridMat = null;
      this.gridMesh = null;
      this.ground = new THREE.Group();
    }
    if (options?.interactive === false) {
      this.controls = null;
    } else {
      this.controls = new OrbitControls(this.camera, canvas);
      this.controls.enableDamping = true;
      this.controls.target.set(0, 0, 0);
      this.controls.addEventListener("start", () => {
        if (this.framed) this.userMoved = true;
      });
    }
    this.resize();
    const loop = () => {
      this.frameId = window.requestAnimationFrame(loop);
      this.tick();
    };
    loop();
  }

  setSolid(parts: readonly ViewPart[] | null, dashed = false) {
    const key = `${signature(parts)}:${dashed ? "dash" : "solid"}`;
    if (key === this.solidKey) return;
    this.solidKey = key;
    if (this.outgoing) {
      disposeGroup(this.outgoing.group);
      this.plan.remove(this.outgoing.group);
      this.outgoing = null;
    }
    if (this.solid) {
      this.outgoing = this.solid;
      this.outgoing.target = 0;
    }
    if (!parts || parts.length === 0) {
      this.solid = null;
      return;
    }
    const built = buildGroup(parts, 1, dashed ? STUB : this.stageView ? CLAY : PREVIEW, dashed, !this.stageView);
    this.solid = { ...built, opacity: this.outgoing ? 0 : 1, target: 1, base: 1 };
    this.applyOpacity(this.solid);
    this.plan.add(built.group);
    if (this.stageView) this.renderer.shadowMap.needsUpdate = true;
  }

  /** Ground grid only. The shadow catcher stays. Default on. */
  setGrid(on: boolean) {
    this.gridOn = on;
    if (this.gridMesh) this.gridMesh.visible = on;
    this.lastScalePx = -1;
  }

  /** Top looks straight down. Axo is the three-quarter view. Both refit the same chunk bounds. */
  setGaze(gaze: "axo" | "top") {
    if (this.gaze === gaze) return;
    this.gaze = gaze;
    this.userMoved = false;
    if (this.heldBox) this.fit();
  }

  /** Fit the chunk's own cube. A new mesh recenters even after an orbit. The same mesh keeps a dragged camera. slack > 1 eases a pull-back. */
  holdFrame(parts: readonly ViewPart[] | null, slack = 1) {
    const key = signature(parts);
    if (!key || !parts) return;
    this.slackTarget = slack;
    if (key !== this.frameKey) {
      const box = boundsOf(parts);
      if (box.isEmpty()) return;
      this.heldBox = box.clone();
      this.frameKey = key;
      this.userMoved = false;
      this.frameSlack = 1;
    } else if (this.userMoved) {
      return;
    }
    this.fit();
  }

  setGhost(parts: readonly ViewPart[] | null, visible: boolean) {
    const key = visible ? signature(parts) : "";
    if (key === this.ghostKey) return;
    this.ghostKey = key;
    if (this.ghost) {
      disposeGroup(this.ghost);
      this.plan.remove(this.ghost);
      this.ghost = null;
    }
    if (!visible || !parts || parts.length === 0) return;
    const built = buildGroup(parts, 0.16, GHOST, false);
    this.ghost = built.group;
    this.plan.add(built.group);
  }

  /** Pale teal glass, drawn after the opaque mass. Depth is not written, so the solid stays visible. */
  setGlass(parts: readonly ViewPart[] | null) {
    const key = !parts || parts.length === 0 ? "" : signature(parts);
    if (key === this.glassKey) return;
    this.glassKey = key;
    if (this.glass) {
      disposeGroup(this.glass);
      this.plan.remove(this.glass);
      this.glass = null;
    }
    if (!parts || parts.length === 0) return;
    const built = buildGlass(parts);
    this.glass = built.group;
    this.plan.add(built.group);
  }

  /** Shell is a translucent veil. Ghost is the lightweight skin drawn as edges only. Off removes it. */
  setSkin(parts: readonly ViewPart[] | null, mode: "shell" | "ghost" | "off", edges = false) {
    const key = mode === "off" || !parts || parts.length === 0 ? "off" : `${mode}:${edges ? "edge" : "fill"}:${signature(parts)}`;
    if (key === this.skinKey) return;
    this.skinKey = key;
    if (this.skinOut) {
      disposeGroup(this.skinOut.group);
      this.skinOut.group.removeFromParent();
      this.skinOut = null;
    }
    if (this.skin) {
      this.skinOut = this.skin;
      this.skinOut.target = 0;
    }
    if (key === "off" || !parts || mode === "off") {
      this.skin = null;
      return;
    }
    const built = buildSkin(parts, mode, edges && mode === "shell");
    this.skin = { group: built.group, materials: built.materials, opacity: this.skinOut ? 0 : 1, target: 1, base: built.base };
    this.applyOpacity(this.skin);
    this.plan.add(built.group);
  }

  resize() {
    const canvas = this.renderer.domElement;
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    this.viewWidth = width;
    this.viewHeight = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.heldBox && !this.userMoved) this.fit();
  }

  dispose() {
    window.cancelAnimationFrame(this.frameId);
    this.controls?.dispose();
    if (this.solid) disposeGroup(this.solid.group);
    if (this.outgoing) disposeGroup(this.outgoing.group);
    if (this.ghost) disposeGroup(this.ghost);
    if (this.glass) disposeGroup(this.glass);
    if (this.skin) disposeGroup(this.skin.group);
    if (this.skinOut) disposeGroup(this.skinOut.group);
    this.ground.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        node.geometry.dispose();
        const material = node.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material.dispose();
      }
    });
    if (this.gridMesh) {
      this.gridMesh.geometry.dispose();
      this.gridMat?.dispose();
    }
    this.key.shadow.map?.dispose();
    this.renderer.dispose();
  }

  private fit() {
    const box = this.heldBox;
    if (!box || box.isEmpty() || this.viewWidth < 2 || this.viewHeight < 2) return;
    const top = this.gaze === "top";
    // Stored north is +Z. Reflecting Z makes Top read west-up and north-right, the same plan as Cluster Placement.
    // AXO keeps that reflection so the two views are not mirrors of each other.
    this.plan.scale.set(1, 1, -1);
    const place = (point: THREE.Vector3) => new THREE.Vector3(point.x, point.y, -point.z);
    const stageCenter = place(box.getCenter(new THREE.Vector3()));
    let center = stageCenter.clone();
    const points = [
      new THREE.Vector3(box.min.x, box.min.y, box.min.z),
      new THREE.Vector3(box.min.x, box.min.y, box.max.z),
      new THREE.Vector3(box.min.x, box.max.y, box.min.z),
      new THREE.Vector3(box.min.x, box.max.y, box.max.z),
      new THREE.Vector3(box.max.x, box.min.y, box.min.z),
      new THREE.Vector3(box.max.x, box.min.y, box.max.z),
      new THREE.Vector3(box.max.x, box.max.y, box.min.z),
      new THREE.Vector3(box.max.x, box.max.y, box.max.z),
    ].map(place);
    const direction = top ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0.62, 1).normalize();
    this.camera.up.set(top ? -1 : 0, top ? 0 : 1, 0);
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() * 0.5, 1);
    const ndcLimit = 1 / this.margin;
    const targetX = this.widthFill ?? ndcLimit;
    const targetY = this.heightFill ?? ndcLimit;
    let distance = Math.max(radius * 2.4, 8);
    this.camera.near = Math.max(0.05, radius / 80);
    this.camera.far = Math.max(radius * 40, distance * 8);
    this.camera.aspect = this.viewWidth / this.viewHeight;
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    const forward = new THREE.Vector3();
    for (let step = 0; step < 24; step += 1) {
      this.camera.position.copy(center).addScaledVector(direction, distance);
      this.camera.updateProjectionMatrix();
      this.camera.lookAt(center);
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const point of points) {
        const projected = point.clone().project(this.camera);
        minX = Math.min(minX, projected.x);
        maxX = Math.max(maxX, projected.x);
        minY = Math.min(minY, projected.y);
        maxY = Math.max(maxY, projected.y);
      }
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;
      const spanX = Math.max(0, maxX - minX);
      const spanY = Math.max(0, maxY - minY);
      const scale = Math.max(spanX / (targetX * 2), spanY / (targetY * 2));
      const dist = Math.max(this.camera.position.distanceTo(center), 0.001);
      const halfH = Math.tan((this.camera.fov * Math.PI) / 360) * dist;
      const halfW = halfH * this.camera.aspect;
      forward.copy(center).sub(this.camera.position).normalize();
      right.crossVectors(forward, this.camera.up);
      if (right.lengthSq() < 1e-8) break;
      right.normalize();
      up.crossVectors(right, forward).normalize();
      center = center.addScaledVector(right, midX * halfW).addScaledVector(up, midY * halfH);
      if (!Number.isFinite(scale) || scale < 0.001) break;
      distance *= scale;
      if (Math.abs(midX) < 0.012 && Math.abs(midY) < 0.012 && Math.abs(scale - 1) < 0.02) break;
    }
    distance *= this.frameSlack;
    this.camera.position.copy(center).addScaledVector(direction, distance);
    this.camera.near = Math.max(0.05, distance / 250);
    this.camera.far = distance + radius * 8;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(center);
    if (this.controls) {
      this.controls.target.copy(center);
      this.controls.update();
    }
    this.framed = true;
    this.placeStage(box, stageCenter, top);
  }

  /** Ground and lights follow the chunk. They are not part of the framing bounds. */
  private placeStage(box: THREE.Box3, center: THREE.Vector3, _top: boolean) {
    if (!this.stageView) return;
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() * 0.5, 1);
    const distance = radius * 4.5;
    this.key.position.copy(center).addScaledVector(KEY_DIR, distance);
    this.key.target.position.copy(center);
    this.rim.position.copy(center).addScaledVector(RIM_DIR, distance);
    this.rim.target.position.copy(center);
    const cover = radius * 1.45;
    const shadowCamera = this.key.shadow.camera as THREE.OrthographicCamera;
    shadowCamera.left = -cover;
    shadowCamera.right = cover;
    shadowCamera.top = cover;
    shadowCamera.bottom = -cover;
    shadowCamera.near = Math.max(0.5, radius * 0.12);
    shadowCamera.far = distance + radius * 3;
    shadowCamera.updateProjectionMatrix();
    const spanX = Math.max(size.x, 1);
    const spanZ = Math.max(size.z, 1);
    this.ground.scale.set(spanX * 1.6, 1, spanZ * 1.6);
    this.ground.position.set(center.x, box.min.y - Math.max(0.08, size.y * 0.006), center.z);
    this.ground.visible = true;
    if (this.gridMesh) this.gridMesh.visible = this.gridOn;
    this.fitGrid();
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** The grid fills the visible ground and fades at the viewport edges. It stays out of the framing bounds. */
  private fitGrid() {
    if (!this.gridMesh || !this.gridMat || !this.gridOn || !this.ground.visible) {
      if (this.gridMesh) this.gridMesh.visible = false;
      return;
    }
    const planeY = this.ground.position.y + 0.002;
    this.camera.updateMatrixWorld();
    const origin = this.camera.position;
    const maxDist = Math.max(this.camera.far * 0.82, 20);
    let minX = origin.x;
    let maxX = origin.x;
    let minZ = origin.z;
    let maxZ = origin.z;
    for (const nx of [-1, 1]) {
      for (const ny of [-1, 1]) {
        this.gridCorner.set(nx, ny, 0.5).unproject(this.camera).sub(origin);
        const length = this.gridCorner.length() || 1;
        this.gridCorner.multiplyScalar(1 / length);
        let x: number;
        let z: number;
        if (this.gridCorner.y >= -0.04) {
          const horiz = Math.hypot(this.gridCorner.x, this.gridCorner.z) || 1;
          x = origin.x + (this.gridCorner.x / horiz) * maxDist;
          z = origin.z + (this.gridCorner.z / horiz) * maxDist;
        } else {
          const t = Math.min(maxDist, Math.max(0, (planeY - origin.y) / this.gridCorner.y));
          x = origin.x + this.gridCorner.x * t;
          z = origin.z + this.gridCorner.z * t;
        }
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
    }
    const width = Math.max(maxX - minX, 10) * 1.12;
    const depth = Math.max(maxZ - minZ, 10) * 1.12;
    this.gridMesh.visible = true;
    this.gridMesh.position.set((minX + maxX) / 2, planeY, (minZ + maxZ) / 2);
    this.gridMesh.scale.set(width, depth, 1);
    this.renderer.getDrawingBufferSize(this.gridResolution);
    const resolution = this.gridMat.uniforms.uResolution.value as THREE.Vector2;
    resolution.copy(this.gridResolution);
    const cam = this.gridMat.uniforms.uCam.value as THREE.Vector2;
    cam.set(origin.x, origin.z);
    this.gridMat.uniforms.uFar.value = maxDist;
  }

  private applyOpacity(slot: Slot) {
    slot.opacity = Math.min(1, Math.max(0, slot.opacity));
    for (const material of slot.materials) {
      const veil = material instanceof THREE.MeshStandardMaterial && material.color.getHex() === GHOST ? 0.16 : 1;
      material.opacity = material.userData.shellEdge === true ? slot.opacity * 0.72 : slot.opacity * slot.base * veil;
      material.transparent = material.opacity < 0.99;
      material.depthWrite = material.opacity > 0.9;
    }
  }

  private tick() {
    const canvas = this.renderer.domElement;
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    if (width !== this.viewWidth || height !== this.viewHeight) this.resize();
    const delta = Math.min(0.05, this.clock.getDelta());
    const step = delta / 0.45;
    if (!this.userMoved && Math.abs(this.frameSlack - this.slackTarget) > 0.002) {
      this.frameSlack += (this.slackTarget - this.frameSlack) * Math.min(1, step * 2.2);
      if (Math.abs(this.frameSlack - this.slackTarget) < 0.002) this.frameSlack = this.slackTarget;
      this.fit();
    }
    for (const slot of [this.solid, this.outgoing, this.skin, this.skinOut]) {
      if (!slot) continue;
      if (Math.abs(slot.opacity - slot.target) < 0.02) slot.opacity = slot.target;
      else slot.opacity += (slot.target - slot.opacity) * Math.min(1, step * 3);
      this.applyOpacity(slot);
    }
    if (this.outgoing && this.outgoing.opacity <= 0) {
      disposeGroup(this.outgoing.group);
      this.outgoing.group.removeFromParent();
      this.outgoing = null;
    }
    if (this.skinOut && this.skinOut.opacity <= 0) {
      disposeGroup(this.skinOut.group);
      this.skinOut.group.removeFromParent();
      this.skinOut = null;
    }
    this.controls?.update();
    this.fitGrid();
    this.updateScaleBar();
    this.renderer.render(this.scene, this.camera);
  }

  /** TOP view: projected length of one 50 ft major interval, for the scale bar beside the grid. */
  private updateScaleBar() {
    const host = this.renderer.domElement.parentElement;
    if (!host || !this.stageView) return;
    if (this.gaze !== "top" || !this.gridOn || !this.ground.visible) {
      if (this.lastScalePx !== 0) {
        host.style.removeProperty("--ft50");
        this.lastScalePx = 0;
      }
      return;
    }
    const y = this.ground.position.y;
    this.scaleA.set(this.ground.position.x, y, this.ground.position.z);
    this.scaleB.set(this.ground.position.x + MAJOR_FT, y, this.ground.position.z);
    this.scaleA.project(this.camera);
    this.scaleB.project(this.camera);
    const dx = (this.scaleB.x - this.scaleA.x) * 0.5 * this.viewWidth;
    const dy = (this.scaleB.y - this.scaleA.y) * 0.5 * this.viewHeight;
    const px = Math.hypot(dx, dy);
    if (!Number.isFinite(px) || px < 2) return;
    if (Math.abs(px - this.lastScalePx) < 1) return;
    this.lastScalePx = px;
    host.style.setProperty("--ft50", `${px.toFixed(1)}px`);
  }
}

export function stubBox(anchor: { x: number; y: number; z: number } | null): ViewPart {
  const width = 18;
  const height = 12;
  const depth = 18;
  const x = anchor?.x ?? 0;
  const y = (anchor?.y ?? 0) + height / 2;
  const z = anchor?.z ?? 0;
  const hx = width / 2;
  const hy = height / 2;
  const hz = depth / 2;
  const corners = [
    [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
    [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],
  ];
  const positions = new Float32Array(corners.flatMap(([cx, cy, cz]) => [x + cx, y + cy, z + cz]));
  const faces = [
    [0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6],
    [0, 4, 5], [0, 5, 1], [3, 2, 6], [3, 6, 7],
    [1, 5, 6], [1, 6, 2], [0, 3, 7], [0, 7, 4],
  ];
  return { id: "stub", positions, indices: Uint32Array.from(faces.flat()) };
}
