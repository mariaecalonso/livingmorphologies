import * as THREE from "three";
import { attachSiteContext } from "@/components/enclosure/site-context-layer";
import { PRESENTATION_AIMS, type BuildingView } from "@/lib/presentation/building-orientation";
import { createArchitecturalClay, type ArchitecturalClay } from "@/lib/render/architectural-clay";
import type { Bounds, SliceScope, Vec3 } from "@/lib/slicing/types";

export type ViewMesh = { id: string; positions: Float32Array; indices: Uint32Array };

export type ViewContour = {
  role: "subject" | "context";
  hole: boolean;
  closed: boolean;
  points: { x: number; y: number; z: number }[];
};

export type CutFrame = { origin: Vec3; normal: Vec3; u: Vec3; v: Vec3 };

const TOP_YAW = Math.PI / 4;
const TOP_PITCH = 0.56;

function referenceMaterial(opacity: number, color = 0xc8c6c0) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      color: { value: new THREE.Color(color) },
      opacity: { value: opacity },
    },
    vertexShader: `
      attribute float fade;
      varying float vFade;
      varying vec2 vNdc;
      void main() {
        vFade = fade;
        vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vNdc = clip.xy / clip.w;
        gl_Position = clip;
      }
    `,
    fragmentShader: `
      uniform vec3 color;
      uniform float opacity;
      varying float vFade;
      varying vec2 vNdc;
      void main() {
        float edge = max(abs(vNdc.x), abs(vNdc.y));
        float falloff = edge < 0.78 ? 1.0 : max(0.0, (1.0 - edge) / 0.22);
        float alpha = opacity * vFade * falloff;
        if (alpha < 0.012) discard;
        gl_FragColor = vec4(color, alpha);
      }
    `,
  });
}

function referenceLines(sizeU: number, sizeV: number, step: number, map: (u: number, v: number) => [number, number, number], spacing?: { u: number; v: number; countU: number; countV: number }) {
  const positions: number[] = [];
  const fades: number[] = [];
  const countU = spacing?.countU ?? Math.max(2, Math.round(sizeU / step));
  const countV = spacing?.countV ?? Math.max(2, Math.round(sizeV / step));
  const spanU = spacing ? spacing.u * countU : sizeU;
  const spanV = spacing ? spacing.v * countV : sizeV;
  const halfU = spanU / 2;
  const halfV = spanV / 2;
  const parts = 12;
  const fadeAt = (_u: number, _v: number, major: boolean) => (major ? 1 : 0.64);
  const push = (u1: number, v1: number, u2: number, v2: number, major: boolean) => {
    const a = map(u1, v1);
    const b = map(u2, v2);
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    fades.push(fadeAt(u1, v1, major), fadeAt(u2, v2, major));
  };
  for (let index = 0; index <= countU; index += 1) {
    const u = -halfU + (spanU * index) / countU;
    for (let part = 0; part < parts; part += 1) {
      const v1 = -halfV + (spanV * part) / parts;
      const v2 = -halfV + (spanV * (part + 1)) / parts;
      push(u, v1, u, v2, index % 5 === 0);
    }
  }
  for (let index = 0; index <= countV; index += 1) {
    const v = -halfV + (spanV * index) / countV;
    for (let part = 0; part < parts; part += 1) {
      const u1 = -halfU + (spanU * part) / parts;
      const u2 = -halfU + (spanU * (part + 1)) / parts;
      push(u1, v, u2, v, index % 5 === 0);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("fade", new THREE.BufferAttribute(new Float32Array(fades), 1));
  return geometry;
}

export class SlicingViewport {
  private readonly stage: ArchitecturalClay;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.OrthographicCamera;
  private readonly root = new THREE.Group();
  private readonly meshes = new Map<string, THREE.Mesh>();
  private readonly plane: THREE.LineLoop;
  private readonly planeFill: THREE.Mesh;
  private readonly planeGlow: THREE.Mesh;
  private readonly planeEdge: THREE.Mesh;
  private readonly lines: THREE.LineSegments;
  private readonly seams: THREE.Mesh;
  private readonly caps = new THREE.Group();
  private readonly capMaterial: THREE.Material;
  private readonly contextCapMaterial: THREE.Material;
  private readonly reference = new THREE.Group();
  private readonly floorGrid: THREE.LineSegments;
  private readonly backGrid: THREE.LineSegments;
  private floorSpacingU = 42;
  private floorSpacingV = 42;
  private floorBaseCountU = 2;
  private floorBaseCountV = 2;
  private floorHalfU = 0;
  private floorHalfV = 0;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  private readonly clay: THREE.Material;
  private readonly slab: THREE.Material;
  private readonly picked: THREE.Material;
  private readonly focus = new THREE.Box3();
  private holding = false;
  private cut: { frame: CutFrame; span: number; keepNormalSide: boolean } | null = null;
  private building: Bounds | null = null;
  private selectionSpan: number | null = null;
  private look = new THREE.Vector3();
  private home = { look: new THREE.Vector3(), yaw: TOP_YAW, pitch: TOP_PITCH, distance: 400 };
  private presentation: BuildingView = "perspective";
  private followCut = true;
  private cutAimKey = "";
  private holdKey = "";
  private manual = false;
  private yaw = TOP_YAW;
  private pitch = TOP_PITCH;
  private distance = 400;
  private glide: { fromLook: THREE.Vector3; toLook: THREE.Vector3; fromDistance: number; toDistance: number; start: number } | null = null;
  private glideFrame = 0;
  private frameRequest: { center: THREE.Vector3; fromLook: THREE.Vector3; fromDistance: number } | null = null;
  private dragging = false;
  private moved = false;
  private readonly releaseSite: () => void;
  private button = 0;
  private startX = 0;
  private startY = 0;
  private disposed = false;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly onSelect: (id: string) => void) {
    this.stage = createArchitecturalClay(canvas);
    this.scene = this.stage.scene;
    this.camera = this.stage.camera;
    this.clay = this.stage.clay;
    this.slab = this.stage.slab;
    this.picked = this.stage.accent;
    this.stage.setClip([this.clipPlane]);
    this.root.scale.z = -1;
    this.scene.add(this.root);
    this.releaseSite = attachSiteContext(this.root, () => this.paint());
    this.floorGrid = new THREE.LineSegments(new THREE.BufferGeometry(), referenceMaterial(0.5, 0xb4b0a8));
    this.backGrid = new THREE.LineSegments(new THREE.BufferGeometry(), referenceMaterial(0.12, 0x6e6c68));
    this.backGrid.visible = false;
    this.floorGrid.frustumCulled = false;
    this.backGrid.frustumCulled = false;
    this.reference.add(this.floorGrid, this.backGrid);
    this.root.add(this.reference);
    const planeGeometry = new THREE.BufferGeometry();
    planeGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
    const fillGeometry = new THREE.BufferGeometry();
    fillGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
    fillGeometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    fillGeometry.setIndex([0, 1, 2, 0, 2, 3]);
    this.planeFill = new THREE.Mesh(fillGeometry, new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        teal: { value: new THREE.Color(0x0f7377) },
        paper: { value: new THREE.Color(0xf2f2ee) },
        copper: { value: new THREE.Color(0xc77e5f) },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 teal;
        uniform vec3 paper;
        uniform vec3 copper;
        varying vec2 vUv;
        void main() {
          float along = clamp(vUv.x, 0.0, 1.0);
          vec3 field = mix(teal, paper, 0.16);
          vec3 tint = mix(field, copper, smoothstep(0.55, 1.0, along) * 0.28);
          float radial = length((vUv - 0.5) * vec2(1.05, 1.05));
          float center = 1.0 - smoothstep(0.0, 0.92, radial);
          float alpha = mix(0.14, 0.34, center);
          float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
          float bloom = smoothstep(0.07, 0.0, edge);
          vec3 glow = mix(paper, teal, 0.35);
          tint = mix(tint, glow, bloom * 0.8);
          alpha += bloom * 0.08;
          gl_FragColor = vec4(tint, clamp(alpha, 0.0, 0.4));
        }
      `,
    }));
    this.planeFill.renderOrder = 1;
    this.root.add(this.planeFill);
    const frameMaterial = (color: number, opacity: number) => new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.planeGlow = new THREE.Mesh(new THREE.BufferGeometry(), frameMaterial(0x9fc9c4, 0.34));
    this.planeEdge = new THREE.Mesh(new THREE.BufferGeometry(), frameMaterial(0xd7ebe6, 0.96));
    this.planeGlow.renderOrder = 2;
    this.planeEdge.renderOrder = 2;
    this.root.add(this.planeGlow, this.planeEdge);
    this.plane = new THREE.LineLoop(planeGeometry, new THREE.LineBasicMaterial({ color: 0xc5ddd8, transparent: true, opacity: 0 }));
    this.plane.visible = false;
    this.plane.renderOrder = 4;
    this.root.add(this.plane);
    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
    this.lines = new THREE.Mesh(lineGeometry, new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -8,
      polygonOffsetUnits: -8,
    }));
    this.lines.renderOrder = 6;
    this.root.add(this.lines);
    this.seams = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    }));
    this.seams.renderOrder = 5;
    this.root.add(this.seams);
    this.capMaterial = this.stage.cap;
    this.contextCapMaterial = this.stage.cap;
    this.caps.renderOrder = 3;
    this.root.add(this.caps);
    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerUp);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.canvas.addEventListener("contextmenu", this.onContext);
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  setAssembly(parts: ViewMesh[], bounds: Bounds) {
    for (const mesh of this.meshes.values()) {
      mesh.geometry.dispose();
      this.root.remove(mesh);
    }
    this.meshes.clear();
    for (const part of parts) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
      geometry.computeBoundingBox();
      geometry.computeVertexNormals();
      const base = part.id.startsWith("ground-slab:") ? this.slab : this.clay;
      const mesh = new THREE.Mesh(geometry, base);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.userData.id = part.id;
      mesh.userData.base = base;
      this.root.add(mesh);
      this.meshes.set(part.id, mesh);
    }
    const center = new THREE.Vector3(
      (bounds.minX + bounds.maxX) / 2,
      (bounds.minY + bounds.maxY) / 2,
      (bounds.minZ + bounds.maxZ) / 2,
    );
    const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, bounds.maxZ - bounds.minZ, 40);
    this.building = bounds;
    this.focus.set(
      new THREE.Vector3(bounds.minX, bounds.minY, bounds.minZ),
      new THREE.Vector3(bounds.maxX, bounds.maxY, bounds.maxZ),
    );
    this.stopGlide();
    this.look.copy(center);
    this.fitView(this.focus);
    this.distance *= 1.42;
    this.home.look.copy(center);
    this.home.distance = this.distance;
    this.home.yaw = this.yaw;
    this.home.pitch = this.pitch;
    this.placeReference(bounds, center);
    const world = new THREE.Vector3(center.x, center.y, -center.z);
    this.stage.setGround(bounds.minY);
    this.stage.placeLights(world, span);
    if (this.cut) this.applyCut();
    this.paint();
  }

  setMembership(roles: Map<string, "subject" | "context">, selected: ReadonlySet<string>, scope: SliceScope, showContext: boolean, frameSelection: boolean, showSubject = true) {
    const box = new THREE.Box3();
    const size = new THREE.Vector3();
    let subjects = 0;
    let framed = 0;
    for (const [id, mesh] of this.meshes) {
      const role = roles.get(id) ?? "context";
      const subject = role === "subject";
      const picked = selected.has(id);
      const full = scope === "whole-building" || (scope === "selected-chunks" ? picked : subject);
      mesh.visible = (full && showSubject) || (!full && showContext);
      if (subject) subjects += 1;
      const focus = scope === "selected-chunks" ? picked : subject;
      if (!focus) continue;
      const bounds = this.visibleBounds(mesh);
      if (!bounds) continue;
      framed += 1;
      box.union(bounds);
    }
    if (framed === 0) {
      this.selectionSpan = null;
      this.applyCut();
    }
    const shown = [...this.meshes.values()].filter((mesh) => mesh.visible).length;
    this.canvas.dataset.subjects = String(subjects);
    this.canvas.dataset.shown = String(shown);
    if (framed > 0 && !box.isEmpty()) {
      box.getSize(size);
      this.selectionSpan = Math.max(size.x, size.y, size.z, 20);
      this.focus.copy(box);
      if (frameSelection) this.frameBox(box);
      this.applyCut();
      if (frameSelection) this.commitFrame();
    }
    this.paint();
  }

  fit() {
    this.stopGlide();
    this.look.copy(this.home.look);
    this.distance = this.home.distance;
    this.paint();
  }

  setPresentation(view: BuildingView) {
    const aim = PRESENTATION_AIMS[view];
    this.presentation = view;
    this.followCut = false;
    this.manual = false;
    this.yaw = aim.yaw;
    this.pitch = aim.pitch;
    this.home.yaw = aim.yaw;
    this.home.pitch = aim.pitch;
    this.canvas.dataset.orientation = view;
    this.stopGlide();
    if (!this.focus.isEmpty()) {
      this.fitView(this.focus);
      this.home.distance = this.distance;
    }
    this.paint();
  }

  alignToCut() {
    this.stopGlide();
    this.followCut = true;
    this.manual = false;
    this.cutAimKey = "";
    if (this.cut) this.applyCut();
    else this.paint();
  }

  resetOrientation() {
    this.setPresentation(this.presentation);
  }

  setCut(frame: CutFrame, span: number, keepNormalSide: boolean) {
    this.cut = { frame, span, keepNormalSide };
    this.applyCut();
  }

  private writePlaneFrame(mesh: THREE.Mesh, corners: number[], normal: THREE.Vector3, half: number) {
    const n = normal.clone();
    if (n.lengthSq() < 1e-8) n.set(0, 1, 0);
    n.normalize();
    const positions: number[] = [];
    const indices: number[] = [];
    const points = [0, 1, 2, 3].map((index) => new THREE.Vector3(corners[index * 3], corners[index * 3 + 1], corners[index * 3 + 2]));
    const side = new THREE.Vector3();
    const along = new THREE.Vector3();
    for (let index = 0; index < 4; index += 1) {
      const a = points[index];
      const b = points[(index + 1) % 4];
      along.subVectors(b, a);
      if (along.lengthSq() < 1e-8) continue;
      along.normalize();
      side.crossVectors(along, n);
      if (side.lengthSq() < 1e-8) continue;
      side.normalize().multiplyScalar(half);
      along.multiplyScalar(half);
      const ax = a.x - along.x;
      const ay = a.y - along.y;
      const az = a.z - along.z;
      const bx = b.x + along.x;
      const by = b.y + along.y;
      const bz = b.z + along.z;
      const lift = 0.45;
      const base = positions.length / 3;
      positions.push(
        ax - side.x + n.x * lift, ay - side.y + n.y * lift, az - side.z + n.z * lift,
        ax + side.x + n.x * lift, ay + side.y + n.y * lift, az + side.z + n.z * lift,
        bx + side.x + n.x * lift, by + side.y + n.y * lift, bz + side.z + n.z * lift,
        bx - side.x + n.x * lift, by - side.y + n.y * lift, bz - side.z + n.z * lift,
      );
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    mesh.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    mesh.geometry = geometry;
  }

  private applyCut() {
    if (!this.cut) return;
    const { frame, keepNormalSide } = this.cut;
    const span = this.selectionSpan ?? this.cut.span;
    const normal = new THREE.Vector3(frame.normal.x, frame.normal.y, frame.normal.z);
    if (normal.lengthSq() < 1e-8) normal.set(0, 1, 0);
    normal.normalize();
    if (!keepNormalSide) normal.negate();
    const stored = new THREE.Vector3(frame.origin.x, frame.origin.y, frame.origin.z);
    this.clipPlane.setFromNormalAndCoplanarPoint(
      new THREE.Vector3(normal.x, normal.y, -normal.z),
      new THREE.Vector3(stored.x, stored.y, -stored.z),
    );
    const axisU = new THREE.Vector3(frame.u.x, frame.u.y, frame.u.z);
    const axisV = new THREE.Vector3(frame.v.x, frame.v.y, frame.v.z);
    if (axisU.lengthSq() > 1e-8) axisU.normalize();
    if (axisV.lengthSq() > 1e-8) axisV.normalize();
    let halfU = Math.max(span * 0.42, 24);
    let halfV = halfU;
    if (!this.focus.isEmpty()) {
      const origin = new THREE.Vector3(frame.origin.x, frame.origin.y, frame.origin.z);
      const probe = new THREE.Vector3();
      halfU = 12;
      halfV = 12;
      for (const x of [this.focus.min.x, this.focus.max.x]) {
        for (const y of [this.focus.min.y, this.focus.max.y]) {
          for (const z of [this.focus.min.z, this.focus.max.z]) {
            probe.set(x, y, z).sub(origin);
            halfU = Math.max(halfU, Math.abs(probe.dot(axisU)));
            halfV = Math.max(halfV, Math.abs(probe.dot(axisV)));
          }
        }
      }
      halfU *= 1.04;
      halfV *= 1.04;
    }
    const origin = frame.origin;
    const signs: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const corners = signs.flatMap(([su, sv]) => [
      origin.x + axisU.x * halfU * su + axisV.x * halfV * sv,
      origin.y + axisU.y * halfU * su + axisV.y * halfV * sv,
      origin.z + axisU.z * halfU * su + axisV.z * halfV * sv,
    ]);
    const fillPosition = this.planeFill.geometry.getAttribute("position") as THREE.BufferAttribute;
    fillPosition.set(corners);
    fillPosition.needsUpdate = true;
    this.planeFill.geometry.computeBoundingSphere();
    const frameNormal = new THREE.Vector3(frame.normal.x, frame.normal.y, frame.normal.z);
    this.writePlaneFrame(this.planeGlow, corners, frameNormal, 1.8);
    this.writePlaneFrame(this.planeEdge, corners, frameNormal, 0.42);
    if (!this.holding) this.aimAtCut();
    this.plane.visible = false;
    this.planeGlow.visible = !this.holding;
    this.planeEdge.visible = !this.holding;
    this.planeFill.visible = !this.holding;
    this.stage.setClip(this.holding ? [] : [this.clipPlane]);
    this.paint();
  }

  private placeReference(bounds: Bounds, center: THREE.Vector3) {
    const width = Math.max(bounds.maxX - bounds.minX, 40);
    const depth = Math.max(bounds.maxZ - bounds.minZ, 40);
    const height = Math.max(bounds.maxY - bounds.minY, 20);
    const sizeU = width * 1.7;
    const sizeV = depth * 1.55;
    const step = 42;
    this.floorBaseCountU = Math.max(2, Math.round(sizeU / step));
    this.floorBaseCountV = Math.max(2, Math.round(sizeV / step));
    this.floorSpacingU = sizeU / this.floorBaseCountU;
    this.floorSpacingV = sizeV / this.floorBaseCountV;
    this.floorHalfU = sizeU / 2;
    this.floorHalfV = sizeV / 2;
    this.floorGrid.geometry.dispose();
    this.backGrid.geometry.dispose();
    this.floorGrid.geometry = referenceLines(sizeU, sizeV, step, (u, v) => [u, 0, v]);
    const rise = center.y - bounds.minY;
    this.backGrid.geometry = referenceLines(width * 1.2, height * 1.4, 80, (u, v) => [u, rise + v, depth * 0.62]);
    this.reference.position.set(center.x, bounds.minY - 0.8, center.z);
  }

  private extendFloorGrid() {
    if (this.floorHalfU <= 0 || this.floorSpacingU <= 0) return;
    this.camera.updateMatrixWorld(true);
    this.reference.updateWorldMatrix(true, true);
    const groundY = this.reference.getWorldPosition(new THREE.Vector3()).y;
    const near = new THREE.Vector3();
    const far = new THREE.Vector3();
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const nx of [-1, 1]) {
      for (const ny of [-1, 1]) {
        near.set(nx, ny, -1).unproject(this.camera);
        far.set(nx, ny, 1).unproject(this.camera);
        far.sub(near);
        if (Math.abs(far.y) < 1e-5) continue;
        const t = (groundY - near.y) / far.y;
        if (!Number.isFinite(t) || t < 0 || t > 1) continue;
        near.addScaledVector(far, t);
        const local = this.reference.worldToLocal(near);
        minU = Math.min(minU, local.x);
        maxU = Math.max(maxU, local.x);
        minV = Math.min(minV, local.z);
        maxV = Math.max(maxV, local.z);
      }
    }
    if (!Number.isFinite(minU) || !Number.isFinite(minV)) return;
    const needU = Math.max(Math.abs(minU), Math.abs(maxU)) + this.floorSpacingU * 3;
    const needV = Math.max(Math.abs(minV), Math.abs(maxV)) + this.floorSpacingV * 3;
    const capU = this.floorSpacingU * this.floorBaseCountU * 14;
    const capV = this.floorSpacingV * this.floorBaseCountV * 14;
    const halfU = Math.min(needU, Math.max(capU, this.floorHalfU));
    const halfV = Math.min(needV, Math.max(capV, this.floorHalfV));
    if (halfU <= this.floorHalfU + this.floorSpacingU * 0.5 && halfV <= this.floorHalfV + this.floorSpacingV * 0.5) return;
    let countU = Math.max(this.floorBaseCountU, Math.ceil((halfU * 2) / this.floorSpacingU));
    let countV = Math.max(this.floorBaseCountV, Math.ceil((halfV * 2) / this.floorSpacingV));
    const padU = Math.ceil(Math.max(0, countU - this.floorBaseCountU) / 10) * 5;
    const padV = Math.ceil(Math.max(0, countV - this.floorBaseCountV) / 10) * 5;
    countU = this.floorBaseCountU + padU * 2;
    countV = this.floorBaseCountV + padV * 2;
    if (countU * this.floorSpacingU <= this.floorHalfU * 2 + this.floorSpacingU && countV * this.floorSpacingV <= this.floorHalfV * 2 + this.floorSpacingV) return;
    this.floorHalfU = (this.floorSpacingU * countU) / 2;
    this.floorHalfV = (this.floorSpacingV * countV) / 2;
    this.floorGrid.geometry.dispose();
    this.floorGrid.geometry = referenceLines(this.floorHalfU * 2, this.floorHalfV * 2, this.floorSpacingU, (u, v) => [u, 0, v], {
      u: this.floorSpacingU,
      v: this.floorSpacingV,
      countU,
      countV,
    });
  }

  holdCut(holding: boolean, selected: ReadonlySet<string> = new Set(), _showContext = false) {
    const entered = holding && !this.holding;
    this.holding = holding;
    this.canvas.dataset.holding = holding ? "1" : "0";
    this.plane.visible = false;
    this.planeGlow.visible = !holding;
    this.planeEdge.visible = !holding;
    this.planeFill.visible = !holding;
    this.lines.visible = !holding;
    this.seams.visible = !holding;
    this.caps.visible = !holding;
    this.stage.setClip(holding ? [] : [this.clipPlane]);
    const box = new THREE.Box3();
    let pickedCount = 0;
    for (const [id, mesh] of this.meshes) {
      const picked = selected.has(id);
      if (!holding) {
        if (mesh.material === this.picked) mesh.material = mesh.userData.base ?? this.clay;
        continue;
      }
      mesh.visible = true;
      mesh.material = picked ? this.picked : (mesh.userData.base ?? this.clay);
      if (!picked) continue;
      pickedCount += 1;
      if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox);
    }
    const key = [...selected].sort().join("|");
    if (holding && (entered || key !== this.holdKey)) {
      this.holdKey = key;
      if (!box.isEmpty()) this.frameBox(box);
      else if (entered && this.building) {
        const bounds = this.building;
        this.frameBox(new THREE.Box3(
          new THREE.Vector3(bounds.minX, bounds.minY, bounds.minZ),
          new THREE.Vector3(bounds.maxX, bounds.maxY, bounds.maxZ),
        ));
      }
      this.commitFrame();
    }
    if (holding) {
      const shown = [...this.meshes.values()].filter((mesh) => mesh.visible).length;
      this.canvas.dataset.subjects = String(pickedCount);
      this.canvas.dataset.shown = String(shown);
    }
    this.paint();
  }

  private visibleBounds(mesh: THREE.Mesh) {
    const bounds = mesh.geometry.boundingBox;
    if (!bounds || this.holding) return bounds;
    mesh.updateWorldMatrix(true, false);
    const local = this.clipPlane.clone();
    local.applyMatrix4(new THREE.Matrix4().copy(mesh.matrixWorld).invert());
    const min = bounds.min;
    const max = bounds.max;
    const corners = [
      [min.x, min.y, min.z], [max.x, min.y, min.z], [min.x, max.y, min.z], [max.x, max.y, min.z],
      [min.x, min.y, max.z], [max.x, min.y, max.z], [min.x, max.y, max.z], [max.x, max.y, max.z],
    ].map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const kept: THREE.Vector3[] = [];
    const edges: [number, number][] = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    corners.forEach((corner) => {
      if (local.distanceToPoint(corner) >= -0.5) kept.push(corner);
    });
    for (const [a, b] of edges) {
      const da = local.distanceToPoint(corners[a]);
      const db = local.distanceToPoint(corners[b]);
      if ((da >= -0.5) === (db >= -0.5)) continue;
      const t = da / (da - db);
      kept.push(corners[a].clone().lerp(corners[b], t));
    }
    if (kept.length === 0) return null;
    return new THREE.Box3().setFromPoints(kept);
  }

  private frameBox(box: THREE.Box3) {
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    this.focus.copy(box);
    this.selectionSpan = Math.max(size.x, size.y, size.z, 20);
    this.frameRequest = { center, fromLook: this.look.clone(), fromDistance: this.distance };
  }

  private commitFrame() {
    const request = this.frameRequest;
    if (!request) return;
    this.frameRequest = null;
    this.fitView(this.focus);
    const toDistance = this.distance;
    this.home.look.copy(request.center);
    this.home.distance = toDistance;
    const settled = request.fromLook.distanceTo(request.center) < 0.35 && Math.abs(request.fromDistance - toDistance) < 0.35;
    if (settled) {
      this.stopGlide();
      this.look.copy(request.center);
      this.distance = toDistance;
      this.paint();
      return;
    }
    this.stopGlide();
    this.glide = {
      fromLook: request.fromLook,
      toLook: request.center,
      fromDistance: request.fromDistance,
      toDistance,
      start: performance.now(),
    };
    this.look.copy(request.fromLook);
    this.distance = request.fromDistance;
    this.stepGlide();
  }

  private stopGlide() {
    this.glide = null;
    if (this.glideFrame) cancelAnimationFrame(this.glideFrame);
    this.glideFrame = 0;
  }

  private readonly stepGlide = () => {
    this.glideFrame = 0;
    if (!this.glide || this.disposed) return;
    const t = Math.min(1, (performance.now() - this.glide.start) / 420);
    const eased = t * t * (3 - 2 * t);
    this.look.lerpVectors(this.glide.fromLook, this.glide.toLook, eased);
    this.distance = this.glide.fromDistance + (this.glide.toDistance - this.glide.fromDistance) * eased;
    this.paint();
    if (t < 1) this.glideFrame = requestAnimationFrame(this.stepGlide);
    else this.glide = null;
  };

  private viewOffset(up: THREE.Vector3) {
    if (this.presentation === "plan" && !this.manual) {
      up.set(-1, 0, 0);
      return new THREE.Vector3(0, 1, 0);
    }
    up.set(0, 1, 0);
    const cos = Math.cos(this.pitch);
    return new THREE.Vector3(cos * Math.sin(this.yaw), Math.sin(this.pitch), cos * Math.cos(this.yaw));
  }

  private fitView(box: THREE.Box3) {
    const center = box.getCenter(new THREE.Vector3());
    const up = new THREE.Vector3();
    const back = this.viewOffset(up).normalize();
    const right = new THREE.Vector3().crossVectors(up, back);
    if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
    right.normalize();
    const camUp = new THREE.Vector3().crossVectors(back, right).normalize();
    const delta = new THREE.Vector3();
    let halfX = 1;
    let halfY = 1;
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          delta.set(x - center.x, y - center.y, -(z - center.z));
          halfX = Math.max(halfX, Math.abs(delta.dot(right)));
          halfY = Math.max(halfY, Math.abs(delta.dot(camUp)));
        }
      }
    }
    const aspect = (this.canvas.clientWidth || 1) / Math.max(1, this.canvas.clientHeight);
    this.distance = Math.max(halfY, halfX / aspect, 8) * 1.18;
  }

  setContours(contours: ViewContour[]) {
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const colorOf = (contour: ViewContour) => contour.role === "context" ? [0.1, 0.28, 0.28] : [0.24, 0.55, 0.52];
    const lift = this.seamLift();
    const normal = lift.lengthSq() > 1e-8 ? lift.clone().normalize() : new THREE.Vector3(0, 1, 0);
    const side = new THREE.Vector3();
    const half = 0.4;
    for (const contour of contours) {
      const points = contour.points;
      if (points.length < 2) continue;
      const count = contour.closed ? points.length : Math.max(0, points.length - 1);
      const [red, green, blue] = colorOf(contour);
      for (let index = 0; index < count; index += 1) {
        const a = points[index];
        const b = points[(index + 1) % points.length];
        side.set(b.x - a.x, b.y - a.y, b.z - a.z);
        if (side.lengthSq() < 1e-8) continue;
        const along = side.clone().normalize().multiplyScalar(half * 0.22);
        side.cross(normal);
        if (side.lengthSq() < 1e-8) continue;
        side.normalize().multiplyScalar(half);
        const base = positions.length / 3;
        const ax = a.x + lift.x - along.x;
        const ay = a.y + lift.y - along.y;
        const az = a.z + lift.z - along.z;
        const bx = b.x + lift.x + along.x;
        const by = b.y + lift.y + along.y;
        const bz = b.z + lift.z + along.z;
        positions.push(
          ax - side.x, ay - side.y, az - side.z,
          ax + side.x, ay + side.y, az + side.z,
          bx + side.x, by + side.y, bz + side.z,
          bx - side.x, by - side.y, bz - side.z,
        );
        colors.push(red, green, blue, red, green, blue, red, green, blue, red, green, blue);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
    this.lines.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(colors), 3));
    geometry.setIndex(indices);
    this.lines.geometry = geometry;
    this.rebuildCaps(contours);
    this.paint();
  }

  private seamLift() {
    const frame = this.cut?.frame;
    if (!frame) return new THREE.Vector3();
    const normal = new THREE.Vector3(frame.normal.x, frame.normal.y, frame.normal.z);
    if (normal.lengthSq() < 1e-8) normal.set(0, 1, 0);
    normal.normalize();
    if (this.cut?.keepNormalSide) normal.negate();
    return normal.multiplyScalar(0.45);
  }

  private aimAtCut() {
    if (!this.followCut || !this.cut || this.manual) return;
    const normal = this.cut.frame.normal;
    const key = `${normal.x.toFixed(3)}:${normal.y.toFixed(3)}:${normal.z.toFixed(3)}:${this.cut.keepNormalSide}`;
    if (key === this.cutAimKey) return;
    this.cutAimKey = key;
    if (Math.abs(normal.y) > 0.9) {
      this.yaw = TOP_YAW;
      this.pitch = TOP_PITCH;
    } else {
      const openX = this.cut.keepNormalSide ? -normal.x : normal.x;
      const openZ = this.cut.keepNormalSide ? normal.z : -normal.z;
      this.pitch = 0.62;
      this.yaw = Math.atan2(openX, openZ);
    }
    if (!this.focus.isEmpty()) this.fitView(this.focus);
    this.home.distance = this.distance;
    this.home.yaw = this.yaw;
    this.home.pitch = this.pitch;
    this.canvas.dataset.orientation = "cut";
  }

  private rebuildCaps(contours: ViewContour[]) {
    for (const child of this.caps.children) {
      const mesh = child as THREE.Mesh;
      mesh.geometry.dispose();
    }
    this.caps.clear();
    const frame = this.cut?.frame;
    if (!frame) return;
    const u = new THREE.Vector3(frame.u.x, frame.u.y, frame.u.z);
    const v = new THREE.Vector3(frame.v.x, frame.v.y, frame.v.z);
    if (u.lengthSq() < 1e-8 || v.lengthSq() < 1e-8) return;
    u.normalize();
    v.normalize();
    const project = (origin: ViewContour["points"][number], point: ViewContour["points"][number]) => new THREE.Vector2(
      (point.x - origin.x) * u.x + (point.y - origin.y) * u.y + (point.z - origin.z) * u.z,
      (point.x - origin.x) * v.x + (point.y - origin.y) * v.y + (point.z - origin.z) * v.z,
    );
    const loops = contours
      .filter((contour) => contour.closed && contour.points.length >= 3)
      .map((contour) => ({ role: contour.role, hole: contour.hole, points: contour.points }));
    const outers = loops.flatMap((loop) => {
      if (loop.hole) return [];
      const origin = loop.points[0];
      const uv = loop.points.map((point) => project(origin, point));
      const area = Math.abs(ringArea(uv));
      if (area < 1e-4) return [];
      if (ringArea(uv) < 0) uv.reverse();
      return [{ role: loop.role, origin, uv, area, holes: [] as THREE.Vector2[][] }];
    });
    for (const hole of loops) {
      if (!hole.hole) continue;
      let host: (typeof outers)[number] | null = null;
      let hostPath: THREE.Vector2[] | null = null;
      for (const outer of outers) {
        if (outer.role !== hole.role) continue;
        const path = hole.points.map((point) => project(outer.origin, point));
        if (!ringContains(outer.uv, path[0])) continue;
        if (!host || outer.area < host.area) {
          host = outer;
          hostPath = path;
        }
      }
      if (!host || !hostPath) continue;
      if (ringArea(hostPath) > 0) hostPath.reverse();
      host.holes.push(hostPath);
    }
    for (const outer of outers) {
      const { origin } = outer;
      const shape = new THREE.Shape(outer.uv);
      for (const path of outer.holes) shape.holes.push(new THREE.Path(path));
      let geometry: THREE.ShapeGeometry;
      try {
        geometry = new THREE.ShapeGeometry(shape);
      } catch {
        continue;
      }
      if (geometry.getAttribute("position").count < 3) {
        geometry.dispose();
        continue;
      }
      const positions = geometry.getAttribute("position");
      const lift = this.seamLift();
      for (let index = 0; index < positions.count; index += 1) {
        const x = positions.getX(index);
        const y = positions.getY(index);
        positions.setXYZ(
          index,
          origin.x + u.x * x + v.x * y + lift.x,
          origin.y + u.y * x + v.y * y + lift.y,
          origin.z + u.z * x + v.z * y + lift.z,
        );
      }
      positions.needsUpdate = true;
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry, outer.role === "context" ? this.contextCapMaterial : this.capMaterial);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      this.caps.add(mesh);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopGlide();
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerUp);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("contextmenu", this.onContext);
    this.releaseSite();
    (this.floorGrid.material as THREE.Material).dispose();
    (this.backGrid.material as THREE.Material).dispose();
    this.floorGrid.geometry.dispose();
    this.backGrid.geometry.dispose();
    this.stage.dispose();
  }

  private resize() {
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    this.stage.resize(width, height);
    this.paint();
  }

  private paint = () => {
    if (this.disposed) return;
    const target = new THREE.Vector3(this.look.x, this.look.y, -this.look.z);
    const up = new THREE.Vector3();
    const offset = this.viewOffset(up).normalize();
    this.camera.up.copy(up);
    this.camera.position.copy(target).addScaledVector(offset, 5000);
    this.camera.lookAt(target);
    const aspect = (this.canvas.clientWidth || 1) / Math.max(1, this.canvas.clientHeight);
    const halfY = Math.max(this.distance, 1);
    const halfX = halfY * aspect;
    this.camera.left = -halfX;
    this.camera.right = halfX;
    this.camera.top = halfY;
    this.camera.bottom = -halfY;
    this.camera.near = 10;
    this.camera.far = 20000;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);
    this.extendFloorGrid();
    this.canvas.dataset.orientation = this.manual ? "moved" : this.followCut ? "cut" : this.presentation;
    this.canvas.dataset.pitch = this.pitch.toFixed(2);
    this.canvas.dataset.yaw = this.yaw.toFixed(3);
    this.canvas.dataset.distance = this.distance.toFixed(1);
    this.canvas.dataset.caps = String(this.caps.children.length);
    this.stage.render();
  };

  private readonly onContext = (event: Event) => {
    event.preventDefault();
  };

  private readonly onPointerDown = (event: PointerEvent) => {
    this.stopGlide();
    this.dragging = true;
    this.moved = false;
    this.button = event.button;
    this.startX = event.clientX;
    this.startY = event.clientY;
    this.canvas.setPointerCapture(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    if (!this.dragging) return;
    const dx = event.clientX - this.startX;
    const dy = event.clientY - this.startY;
    if (Math.hypot(dx, dy) > 3) this.moved = true;
    this.startX = event.clientX;
    this.startY = event.clientY;
    if (this.presentation === "plan" && !this.manual) this.pitch = 1.05;
    this.manual = true;
    if (this.button === 2 || event.shiftKey) {
      const cos = Math.cos(this.pitch);
      const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      const forward = new THREE.Vector3(-Math.sin(this.yaw) * cos, 0, -Math.cos(this.yaw) * cos);
      const scale = (this.distance * 2) / Math.max(this.canvas.clientHeight, 1);
      const target = new THREE.Vector3(this.look.x, this.look.y, -this.look.z);
      target.addScaledVector(right, -dx * scale);
      target.addScaledVector(forward, dy * scale);
      this.look.set(target.x, target.y, -target.z);
    } else {
      this.yaw -= dx * 0.005;
      this.pitch = Math.max(-0.2, Math.min(1.25, this.pitch + dy * 0.004));
    }
    this.paint();
  };

  private readonly onPointerUp = (event: PointerEvent) => {
    const wasDrag = this.moved;
    this.dragging = false;
    if (wasDrag || event.button !== 0) return;
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = this.raycaster.intersectObjects([...this.meshes.values()], false).find((candidate) => this.holding || this.clipPlane.distanceToPoint(candidate.point) >= -0.2);
    const id = hit?.object.userData.id;
    if (typeof id === "string") this.onSelect(id);
  };

  private readonly onWheel = (event: WheelEvent) => {
    event.preventDefault();
    this.stopGlide();
    this.distance = Math.max(20, Math.min(4000, this.distance * (event.deltaY > 0 ? 1.08 : 0.92)));
    this.paint();
  };
}

function ringArea(points: THREE.Vector2[]) {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum;
}

function ringContains(ring: THREE.Vector2[], point: THREE.Vector2) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[index];
    const b = ring[previous];
    const crosses = (a.y > point.y) !== (b.y > point.y);
    if (crosses && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
