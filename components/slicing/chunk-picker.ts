import * as THREE from "three";
import { PRESENTATION_AIMS } from "@/lib/presentation/building-orientation";
import type { Bounds } from "@/lib/slicing/types";
import type { ViewMesh } from "./slicing-viewport";

const SELECTED = 0xc77e5f;
const QUIET = 0x3c3a38;
const AIM = PRESENTATION_AIMS.perspective;

export type ChunkHover = { id: string; program: string } | null;

export class ChunkPicker {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.5, 8000);
  private readonly root = new THREE.Group();
  private readonly meshes = new Map<string, THREE.Mesh>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly look = new THREE.Vector3();
  private yaw = AIM.yaw;
  private pitch = AIM.pitch;
  private distance = 400;
  private dragging = false;
  private moved = false;
  private startX = 0;
  private startY = 0;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    parts: ViewMesh[],
    bounds: Bounds,
    private readonly programs: ReadonlyMap<string, string>,
    private readonly onToggle: (id: string) => void,
    private readonly onHover: (hover: ChunkHover) => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.setPixelRatio(1);
    this.camera.up.set(0, 1, 0);
    this.root.scale.z = -1;
    this.scene.add(this.root);
    for (const part of parts) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(part.positions, 3));
      geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
      geometry.computeBoundingSphere();
      const material = new THREE.MeshBasicMaterial({ color: QUIET, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.id = part.id;
      this.root.add(mesh);
      this.meshes.set(part.id, mesh);
    }
    const center = new THREE.Vector3(
      (bounds.minX + bounds.maxX) / 2,
      (bounds.minY + bounds.maxY) / 2,
      (bounds.minZ + bounds.maxZ) / 2,
    );
    const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, bounds.maxZ - bounds.minZ, 40);
    this.look.copy(center);
    this.distance = span * 1.45;
    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointerleave", this.onLeave);
    this.canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.canvas.addEventListener("contextmenu", this.onContext);
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  setSelected(selected: ReadonlySet<string>) {
    for (const [id, mesh] of this.meshes) {
      const material = mesh.material as THREE.MeshBasicMaterial;
      const on = selected.has(id);
      material.color.setHex(on ? SELECTED : QUIET);
      material.opacity = on ? 1 : 0.28;
      material.depthWrite = on;
    }
    this.paint();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointerleave", this.onLeave);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("contextmenu", this.onContext);
    for (const mesh of this.meshes.values()) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.renderer.dispose();
  }

  private resize() {
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
    this.paint();
  }

  private paint() {
    if (this.disposed) return;
    const target = new THREE.Vector3(this.look.x, this.look.y, -this.look.z);
    const cos = Math.cos(this.pitch);
    this.camera.position.set(
      target.x + this.distance * cos * Math.sin(this.yaw),
      target.y + this.distance * Math.sin(this.pitch),
      target.z + this.distance * cos * Math.cos(this.yaw),
    );
    this.camera.lookAt(target);
    this.renderer.render(this.scene, this.camera);
  }

  private hit(event: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.raycaster.intersectObjects([...this.meshes.values()], false)[0];
  }

  private readonly onContext = (event: Event) => {
    event.preventDefault();
  };

  private readonly onPointerDown = (event: PointerEvent) => {
    this.dragging = true;
    this.moved = false;
    this.startX = event.clientX;
    this.startY = event.clientY;
    this.canvas.setPointerCapture(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    if (this.dragging) {
      const dx = event.clientX - this.startX;
      const dy = event.clientY - this.startY;
      if (Math.hypot(dx, dy) > 3) this.moved = true;
      this.startX = event.clientX;
      this.startY = event.clientY;
      if (this.moved) {
        this.yaw -= dx * 0.005;
        this.pitch = Math.max(-0.2, Math.min(1.25, this.pitch + dy * 0.004));
        this.paint();
      }
      return;
    }
    const id = this.hit(event)?.object.userData.id;
    if (typeof id !== "string") {
      this.onHover(null);
      return;
    }
    this.onHover({ id, program: this.programs.get(id) ?? id });
  };

  private readonly onPointerUp = (event: PointerEvent) => {
    const wasDrag = this.moved;
    this.dragging = false;
    if (wasDrag || event.button !== 0) return;
    const id = this.hit(event)?.object.userData.id;
    if (typeof id === "string") this.onToggle(id);
  };

  private readonly onLeave = () => {
    this.onHover(null);
  };

  private readonly onWheel = (event: WheelEvent) => {
    event.preventDefault();
    this.distance = Math.max(20, Math.min(4000, this.distance * (event.deltaY > 0 ? 1.08 : 0.92)));
    this.paint();
  };
}
