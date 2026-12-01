import { fetchOccupancyMesh } from "@/components/site/occupancy-solids";
import { poseFinishedMesh, type ClusterSitePose } from "@/lib/skill5/placed-cluster";
import { RENDER_GROUP_SCALE, storedToWorld, worldToStored } from "@/lib/skill5/render-frame";
import {
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
  Scene,
  Shape,
  Vector2,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from "three";

const COLUMN = 1;
const SUPPORT = 2;
const WALL = 3;
const OVERHEAD = 4;
const RIM = 5;
const FACING = 6;

const ROLE_BYTE: Record<string, number> = {
  column: COLUMN,
  support: SUPPORT,
  seat: SUPPORT,
  wall: WALL,
  overhead: OVERHEAD,
  rim: RIM,
  facing: FACING,
  "facing-overhead": FACING,
};

export type AtlasSolid = {
  occupancyId: string;
  zoneId: string;
  programId: string;
  finishedClusterId: string;
  transform: ClusterSitePose;
};

export type AtlasZone = {
  id: string;
  ring: [number, number][];
  kind?: "lobby" | "gathering" | "workspace";
  baseFt?: number;
  heightFt?: number;
};

export type InheritedInput = "morphology" | "void" | "zoning" | "enclosure";

/** Same inks as ZONE_COLOR in the site zoning layer. */
const ZONE_HEX: Record<"lobby" | "gathering" | "workspace", number> = {
  lobby: 0xe0926c,
  gathering: 0x5ee3ea,
  workspace: 0xffffff,
};

export type RoleToggles = {
  column: boolean;
  support: boolean;
  wall: boolean;
  overhead: boolean;
  facing: boolean;
  void: boolean;
};

export type InterventionMark = {
  category: string;
  regions: { occupancyId: string; regionId: string | null }[];
  zoneIds: string[];
  towardOccupancyIds: string[];
} | null;

type SolidMesh = {
  id: string;
  zoneId: string;
  refined: Mesh | null;
  original: Mesh | null;
  roles: Uint8Array | null;
  center: Vector3 | null;
};

const MORPHOLOGY_CLAY = 0xd4cfc6;
/** A step lighter than the inherited clay, so additions stay in the same material family. */
const ADDITION_CLAY = 0xe6e1d8;
const LOBBY_CLUSTERS = ["occ-z15--1", "occ-z15--1h", "occ-z15--3", "occ-z15--5"];

const solidMaterial = () => new MeshStandardMaterial({
  color: MORPHOLOGY_CLAY,
  roughness: 0.62,
  metalness: 0.02,
});

const additionMaterial = () => new MeshStandardMaterial({
  color: ADDITION_CLAY,
  roughness: 0.58,
  metalness: 0.02,
});

const roleMaterial = (color: number, opacity: number) => new MeshBasicMaterial({
  color,
  transparent: true,
  opacity,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: -1,
  polygonOffsetUnits: -1,
});

function unpack(value: string, bytes: 2 | 4) {
  const binary = atob(value);
  const raw = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) raw[index] = binary.charCodeAt(index);
  return bytes === 4 ? new Float32Array(raw.buffer) : new Uint32Array(raw.buffer);
}

export function classifyMorphologyRoles(verts: Float32Array, indices: Uint32Array) {
  const roles = new Uint8Array(indices.length / 3);
  const buckets = new Map<string, { faces: number[]; minY: number; maxY: number; xs: number[]; zs: number[] }>();
  let minY = Infinity;
  let maxY = -Infinity;
  for (let index = 1; index < verts.length; index += 3) {
    minY = Math.min(minY, verts[index]);
    maxY = Math.max(maxY, verts[index]);
  }
  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face] * 3;
    const b = indices[face + 1] * 3;
    const c = indices[face + 2] * 3;
    const abx = verts[b] - verts[a];
    const aby = verts[b + 1] - verts[a + 1];
    const abz = verts[b + 2] - verts[a + 2];
    const acx = verts[c] - verts[a];
    const acy = verts[c + 1] - verts[a + 1];
    const acz = verts[c + 2] - verts[a + 2];
    let ny = abz * acx - abx * acz;
    const length = Math.hypot(aby * acz - abz * acy, ny, abx * acy - aby * acx) || 1;
    ny /= length;
    const y = (verts[a + 1] + verts[b + 1] + verts[c + 1]) / 3;
    const index = face / 3;
    if (ny < -0.5 && y >= 8) roles[index] = OVERHEAD;
    else if (Math.abs(ny) < 0.38 && y > minY + 3 && y < maxY - 2) roles[index] = WALL;
    else if (ny > 0.45 && y < minY + 4) roles[index] = SUPPORT;
    if (roles[index] === WALL || roles[index] === SUPPORT || roles[index] === 0) {
      const x = (verts[a] + verts[b] + verts[c]) / 3;
      const z = (verts[a + 2] + verts[b + 2] + verts[c + 2]) / 3;
      const key = `${Math.round(x / 6)}:${Math.round(z / 6)}`;
      const bucket = buckets.get(key) ?? { faces: [], minY: Infinity, maxY: -Infinity, xs: [], zs: [] };
      bucket.faces.push(index);
      bucket.minY = Math.min(bucket.minY, y);
      bucket.maxY = Math.max(bucket.maxY, y);
      bucket.xs.push(x);
      bucket.zs.push(z);
      buckets.set(key, bucket);
    }
  }
  for (const bucket of buckets.values()) {
    const height = bucket.maxY - bucket.minY;
    const mx = bucket.xs.reduce((sum, value) => sum + value, 0) / bucket.xs.length;
    const mz = bucket.zs.reduce((sum, value) => sum + value, 0) / bucket.zs.length;
    let radius = 0;
    for (let index = 0; index < bucket.xs.length; index += 1) radius = Math.max(radius, Math.hypot(bucket.xs[index] - mx, bucket.zs[index] - mz));
    if (bucket.minY < minY + 2 && height >= 6 && radius <= 8 && radius > 0.8) {
      for (const face of bucket.faces) if (roles[face] !== OVERHEAD) roles[face] = COLUMN;
    }
  }
  return roles;
}

function markFacing(verts: Float32Array, indices: Uint32Array, roles: Uint8Array, from: Vector3, toward: Vector3) {
  const dx = toward.x - from.x;
  const dz = toward.z - from.z;
  const span = Math.hypot(dx, dz) || 1;
  if (span > 80) return;
  const tx = dx / span;
  const tz = dz / span;
  for (let face = 0; face < indices.length; face += 3) {
    const index = face / 3;
    const a = indices[face] * 3;
    const b = indices[face + 1] * 3;
    const c = indices[face + 2] * 3;
    const y = (verts[a + 1] + verts[b + 1] + verts[c + 1]) / 3;
    if (y < 8) continue;
    const abx = verts[b] - verts[a];
    const aby = verts[b + 1] - verts[a + 1];
    const abz = verts[b + 2] - verts[a + 2];
    const acx = verts[c] - verts[a];
    const acy = verts[c + 1] - verts[a + 1];
    const acz = verts[c + 2] - verts[a + 2];
    const nx = aby * acz - abz * acy;
    const nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, nz) || 1;
    if ((nx / length) * tx + (nz / length) * tz < 0.45) continue;
    if (roles[index] === OVERHEAD) roles[index] = FACING;
    else if (roles[index] === 0 || roles[index] === WALL) roles[index] = RIM;
  }
}

export class AtlasViewport {
  private readonly renderer: WebGLRenderer;
  private readonly camera = new PerspectiveCamera(32, 1, 0.5, 5000);
  private readonly scene = new Scene();
  private readonly solids = new Map<string, SolidMesh>();
  private readonly positions = new Map<string, Float32Array>();
  private readonly indices = new Map<string, Uint32Array>();
  private readonly overlays: Mesh[] = [];
  private floor: Mesh | null = null;
  private slab: Mesh | null = null;
  private mass: Mesh | null = null;
  private floorPresentation: "original" | "slab" | "combined" = "combined";
  private lobby: "before" | "after" | null = null;
  private lobbyBox: Box3 | null = null;
  private lobbyCameraLocked = false;
  private zones: AtlasZone[] = [];
  private openSky = new Set<string>();
  private focusZones: string[] | null = null;
  private contextOpacity = 0.1;
  private isolate = false;
  private zoneLines: LineSegments[] = [];
  private view: "perspective" | "plan" | "section" = "perspective";
  private geometry: "original" | "refined" | "proposed" | "provisional" | "accepted" = "provisional";
  private simplification: { occupancyId: string; zoneId: string; positions: Float32Array; indices: Uint32Array }[] | null = null;
  private variants: Mesh[] = [];
  private enclosure: Mesh | null = null;
  private voidMesh: Mesh | null = null;
  private zoneFills: Mesh[] = [];
  private inherited: InheritedInput = "morphology";
  /** Staff-lobby working chunk. Diagrams share this group; the main view does not. */
  private diagramIds = new Set<string>();
  private diagramCapture = false;
  private source: "refined" | "original" = "refined";
  private capturing = false;
  private readonly planCamera = new OrthographicCamera(-1, 1, 1, -1, 0.5, 8000);
  private references = new Map<"primary" | "secondary", Mesh>();
  private referenceOpacity = 0.35;
  private roles: RoleToggles = { column: false, support: false, wall: false, overhead: false, facing: false, void: false };
  private mark: InterventionMark = null;
  private generated: Mesh | null = null;
  private cumulative: Mesh[] = [];
  private boundary: Mesh[] = [];
  private frameHandle = 0;
  private stopped = false;
  private loaded = 0;
  /** Stored site point the camera frames. Meshes stay in stored coordinates inside `site`. */
  private readonly look = new Vector3();
  private readonly site: Group;
  private yaw = Math.PI / 4;
  private pitch = 0.62;
  private distance = 180;
  private sectionX = 0;
  private focusKey = "";
  private userAim = false;
  private dragging = false;
  private pointerButton = 0;
  private pointerX = 0;
  private pointerY = 0;
  private homeDistance = 180;
  private readonly onProgress: (loaded: number, total: number) => void;

  constructor(canvas: HTMLCanvasElement, onProgress: (loaded: number, total: number) => void) {
    this.onProgress = onProgress;
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.localClippingEnabled = true;
    this.scene.add(new HemisphereLight(0xf2f2f0, 0x1a1a1a, 0.62));
    this.scene.add(new AmbientLight(0xffffff, 0.38));
    const key = new DirectionalLight(0xfff8f2, 1.45);
    const keyAt = storedToWorld(120, 180, 80);
    key.position.set(keyAt.x, keyAt.y, keyAt.z);
    this.scene.add(key);
    const fill = new DirectionalLight(0xc77e5f, 0.22);
    const fillAt = storedToWorld(-80, 40, -40);
    fill.position.set(fillAt.x, fillAt.y, fillAt.z);
    this.scene.add(fill);
    this.site = new Group();
    this.site.scale.set(RENDER_GROUP_SCALE[0], RENDER_GROUP_SCALE[1], RENDER_GROUP_SCALE[2]);
    this.scene.add(this.site);
    this.camera.up.set(0, 1, 0);
    this.bindPointer(canvas);
    const loop = () => {
      if (this.stopped) return;
      this.frameHandle = requestAnimationFrame(loop);
      if (this.capturing) return;
      this.resize();
      this.renderer.render(this.scene, this.camera);
    };
    this.frameHandle = requestAnimationFrame(loop);
  }

  setOccupancy(records: AtlasSolid[], source: "refined" | "original" = "refined") {
    this.originalRecords = records;
    this.source = source;
    this.loaded = 0;
    for (const record of records) {
      if (!this.solids.has(record.occupancyId)) {
        this.solids.set(record.occupancyId, { id: record.occupancyId, zoneId: record.zoneId, refined: null, original: null, roles: null, center: null });
      }
    }
    if (records.length === 0) this.onProgress(0, 0);
    else void this.stream(records, source);
  }

  setFloor(positions: Float32Array, indices: Uint32Array) {
    if (this.floor) {
      this.site.remove(this.floor);
      this.floor.geometry.dispose();
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    this.floor = new Mesh(geometry, new MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.84, metalness: 0 }));
    this.site.add(this.floor);
    this.syncIsolateClip();
    if (!this.userAim) {
      if (this.lobby) this.frameLobby(false);
      else this.frameCamera();
    }
  }

  setZones(zones: AtlasZone[], openSky: string[]) {
    this.zones = zones;
    this.openSky = new Set(openSky);
    this.drawZoneFills();
    this.drawZoneLines();
    this.rebuildOverlays();
    this.applyVisibility();
  }

  setDiagramGroup(occupancyIds: readonly string[]) {
    this.diagramIds = new Set(occupancyIds);
  }

  setInherited(mode: InheritedInput) {
    this.inherited = mode;
    this.userAim = false;
    this.view = "perspective";
    this.applyInherited();
    this.frameInherited();
  }

  showVoid(positions: Float32Array, indices: Uint32Array) {
    this.clearVoid();
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    this.voidMesh = new Mesh(geometry, new MeshStandardMaterial({
      color: 0x8ecfcb,
      transparent: true,
      opacity: 0.42,
      roughness: 0.4,
      metalness: 0,
      depthWrite: false,
      side: DoubleSide,
    }));
    this.site.add(this.voidMesh);
    this.applyInherited();
    if (this.inherited === "void" && !this.userAim) this.frameInherited();
  }

  showGhost(positions: Float32Array, indices: Uint32Array) {
    this.clearEnclosure();
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    this.enclosure = new Mesh(geometry, new MeshBasicMaterial({
      color: 0xd5e0de,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: DoubleSide,
    }));
    this.site.add(this.enclosure);
    this.applyInherited();
    if (this.inherited === "enclosure" && !this.userAim) this.frameInherited();
  }

  renderInheritedPlans(slots: Record<InheritedInput, HTMLCanvasElement>) {
    const sample = slots.morphology;
    const width = Math.max(2, Math.floor(sample.clientWidth * Math.min(window.devicePixelRatio || 1, 2)));
    const height = Math.max(2, Math.floor(sample.clientHeight * Math.min(window.devicePixelRatio || 1, 2)));
    if (sample.clientWidth < 2 || sample.clientHeight < 2) return false;
    const box = this.diagramBox();
    if (!box) return false;
    this.placePlan(box, width / height);
    const previous = this.inherited;
    const target = new WebGLRenderTarget(width, height);
    const voidOpacity = this.materialOpacity(this.voidMesh);
    const shellOpacity = this.materialOpacity(this.enclosure);
    this.capturing = true;
    this.diagramCapture = true;
    const pixels = new Uint8Array(width * height * 4);
    try {
      for (const kind of ["morphology", "void", "zoning", "enclosure"] as const) {
        this.inherited = kind;
        this.applyInherited();
        if (kind === "void") this.setMaterialOpacity(this.voidMesh, 0.72);
        if (kind === "enclosure") this.setMaterialOpacity(this.enclosure, 0.7);
        this.renderer.setRenderTarget(target);
        this.renderer.setClearColor(0x000000, 1);
        this.renderer.clear();
        this.renderer.render(this.scene, this.planCamera);
        this.renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        const canvas = slots[kind];
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) continue;
        const image = context.createImageData(width, height);
        for (let y = 0; y < height; y += 1) {
          const source = (height - 1 - y) * width * 4;
          image.data.set(pixels.subarray(source, source + width * 4), y * width * 4);
        }
        context.putImageData(image, 0, 0);
      }
    } finally {
      this.renderer.setRenderTarget(null);
      target.dispose();
      this.diagramCapture = false;
      this.setMaterialOpacity(this.voidMesh, voidOpacity);
      this.setMaterialOpacity(this.enclosure, shellOpacity);
      this.inherited = previous;
      this.applyInherited();
      this.capturing = false;
    }
    return true;
  }

  setFocus(zoneIds: string[] | null, options?: { isolate?: boolean; contextOpacity?: number }) {
    const contextOpacity = options?.contextOpacity ?? 0.1;
    const isolate = options?.isolate ?? false;
    const key = zoneIds ? [...zoneIds].sort().join(",") : "";
    const changed = key !== this.focusKey || contextOpacity !== this.contextOpacity || isolate !== this.isolate;
    this.focusKey = key;
    this.focusZones = zoneIds;
    this.contextOpacity = contextOpacity;
    this.isolate = isolate;
    this.applyVisibility();
    this.drawZoneLines();
    this.syncIsolateClip();
    if (changed) {
      this.userAim = false;
      this.frameCamera();
    }
    this.rebuildOverlays();
  }

  setView(view: "perspective" | "plan" | "section") {
    if (view === this.view) return;
    this.view = view;
    this.userAim = false;
    if (this.lobby) this.frameLobby(true);
    else this.frameCamera();
  }

  setGeometry(mode: "original" | "refined" | "proposed" | "provisional" | "accepted") {
    this.geometry = mode;
    if (mode === "original") void this.stream(this.originalRecords, "original");
    this.applyVisibility();
  }

  setFloorPresentation(mode: "original" | "slab" | "combined") {
    this.floorPresentation = mode;
    this.applyVisibility();
  }

  setLobbyStudy(mode: "before" | "after" | null) {
    const entering = mode !== null && this.lobby === null;
    const leaving = mode === null && this.lobby !== null;
    this.lobby = mode;
    if (!mode) this.lobbyCameraLocked = false;
    this.applyVisibility();
    this.syncLobbyClip();
    if (entering) this.frameLobby(false);
    else if (leaving) this.frameCamera();
  }

  setRoles(roles: RoleToggles) {
    this.roles = roles;
    this.rebuildOverlays();
  }

  setIntervention(mark: InterventionMark) {
    this.mark = mark;
    this.rebuildOverlays();
  }

  async showGenerated(positions: Float32Array, indices: Uint32Array) {
    if (this.generated) {
      this.site.remove(this.generated);
      this.generated.geometry.dispose();
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    this.generated = new Mesh(geometry, additionMaterial());
    this.site.add(this.generated);
    this.applyVisibility();
  }

  clearGenerated() {
    if (!this.generated) return;
    this.site.remove(this.generated);
    this.generated.geometry.dispose();
    this.generated = null;
  }

  showEnclosure(positions: Float32Array, indices: Uint32Array) {
    this.clearEnclosure();
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    this.enclosure = new Mesh(geometry, new MeshBasicMaterial({
      color: 0xd5e0de,
      wireframe: true,
      transparent: true,
      opacity: 0.09,
      depthWrite: false,
    }));
    this.site.add(this.enclosure);
    this.syncLobbyClip();
    this.syncIsolateClip();
  }

  showReference(name: "primary" | "secondary", positions: Float32Array, indices: Uint32Array) {
    this.clearReference(name);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    const mesh = new Mesh(geometry, new MeshBasicMaterial({
      color: name === "primary" ? 0xd5e0de : 0xc77e5f,
      transparent: true,
      opacity: this.referenceOpacity,
      depthWrite: false,
      side: DoubleSide,
    }));
    mesh.userData.reference = name;
    this.references.set(name, mesh);
    this.site.add(mesh);
    this.syncIsolateClip();
    this.syncLobbyClip();
  }

  hasReference(name: "primary" | "secondary") {
    return this.references.has(name);
  }

  setReferenceVisible(name: "primary" | "secondary", visible: boolean) {
    const mesh = this.references.get(name);
    if (mesh) mesh.visible = visible;
  }

  setReferenceOpacity(opacity: number) {
    this.referenceOpacity = opacity;
    for (const mesh of this.references.values()) {
      const material = mesh.material;
      if (Array.isArray(material) || !(material instanceof MeshBasicMaterial)) continue;
      material.opacity = opacity;
      material.transparent = opacity < 1;
      material.depthWrite = opacity >= 1;
      material.needsUpdate = true;
    }
  }

  clearReference(name: "primary" | "secondary") {
    const mesh = this.references.get(name);
    if (!mesh) return;
    this.site.remove(mesh);
    mesh.geometry.dispose();
    const material = mesh.material;
    if (!Array.isArray(material)) material.dispose();
    this.references.delete(name);
  }

  clearEnclosure() {
    if (!this.enclosure) return;
    this.site.remove(this.enclosure);
    this.enclosure.geometry.dispose();
    const material = this.enclosure.material;
    if (!Array.isArray(material)) material.dispose();
    this.enclosure = null;
  }

  showCumulative(elements: {
    id?: string;
    material: string;
    occupancyId: string | null;
    zoneId: string | null;
    geometry: { positions: string; indices: string } | null;
  }[]) {
    this.clearCumulative();
    const growth: { occupancyId: string; zoneId: string | null; positions: Float32Array; indices: Uint32Array }[] = [];
    for (const element of elements) {
      if (!element.geometry?.positions || !element.geometry.indices) continue;
      if (element.material === "shared-floor") {
        if (!this.floor) this.setFloor(unpack(element.geometry.positions, 4) as Float32Array, unpack(element.geometry.indices, 2) as Uint32Array);
        continue;
      }
      if (element.id === "building-floor:slab") {
        if (this.slab) {
          this.site.remove(this.slab);
          this.slab.geometry.dispose();
        }
        const positions = unpack(element.geometry.positions, 4) as Float32Array;
        const indices = unpack(element.geometry.indices, 2) as Uint32Array;
        const geometry = new BufferGeometry();
        geometry.setAttribute("position", new BufferAttribute(positions, 3));
        geometry.setIndex(new BufferAttribute(indices, 1));
        geometry.computeVertexNormals();
        this.slab = new Mesh(geometry, additionMaterial());
        this.site.add(this.slab);
        continue;
      }
      if (element.id?.startsWith("wall-growth:") && element.occupancyId) {
        growth.push({
          occupancyId: element.occupancyId,
          zoneId: element.zoneId,
          positions: unpack(element.geometry.positions, 4) as Float32Array,
          indices: unpack(element.geometry.indices, 2) as Uint32Array,
        });
        continue;
      }
      const positions = unpack(element.geometry.positions, 4) as Float32Array;
      const indices = unpack(element.geometry.indices, 2) as Uint32Array;
      const material = element.material === "glazing"
        ? new MeshStandardMaterial({
          color: 0xd4cfc6,
          roughness: 0.18,
          metalness: 0.04,
          transparent: true,
          opacity: 0.45,
          depthWrite: false,
        })
        : element.id?.startsWith("cluster-union:")
          ? solidMaterial()
          : element.material === "architectural-element"
          ? additionMaterial()
          : solidMaterial();
      const mesh = this.meshFrom(positions, indices, material);
      mesh.userData.zoneId = element.zoneId;
      mesh.userData.occupancyId = element.occupancyId;
      mesh.userData.elementId = element.id ?? "";
      material.userData.baseOpacity = element.material === "glazing" ? 0.45 : 1;
      this.cumulative.push(mesh);
      this.site.add(mesh);
    }
    if (growth.length) this.fuseChunkMass(growth);
    this.rebuildSimplification();
    this.applyVisibility();
    this.syncLobbyClip();
    this.syncIsolateClip();
    if (this.isolate && !this.userAim) this.frameCamera();
    if (this.lobby) this.frameLobby(false);
  }

  setSimplification(parts: { occupancyId: string; zoneId: string; positions: Float32Array; indices: Uint32Array }[] | null) {
    this.simplification = parts;
    this.rebuildSimplification();
    this.applyVisibility();
  }

  private rebuildSimplification() {
    for (const mesh of this.variants) {
      this.site.remove(mesh);
      mesh.geometry.dispose();
      const material = mesh.material;
      if (!Array.isArray(material)) material.dispose();
    }
    this.variants = [];
    for (const mesh of this.cumulative) delete mesh.userData.simplifiedAway;
    if (!this.simplification?.length) return;
    const ids = new Set(this.simplification.map((part) => part.occupancyId));
    for (const mesh of this.cumulative) {
      const occupancyId = typeof mesh.userData.occupancyId === "string" ? mesh.userData.occupancyId : "";
      const elementId = String(mesh.userData.elementId ?? "");
      const unionMember = elementId.startsWith("cluster-union:") && elementId.slice("cluster-union:".length).split("|").some((id) => ids.has(id));
      if ((ids.has(occupancyId) && elementId.startsWith("solid:")) || unionMember) mesh.userData.simplifiedAway = true;
    }
    for (const part of this.simplification) {
      const material = additionMaterial();
      material.userData.baseOpacity = 1;
      const mesh = this.meshFrom(part.positions, part.indices, material);
      mesh.userData.zoneId = part.zoneId;
      mesh.userData.occupancyId = part.occupancyId;
      mesh.userData.elementId = `simplification:${part.occupancyId}`;
      this.variants.push(mesh);
      this.site.add(mesh);
    }
  }

  private fuseChunkMass(growth: { occupancyId: string; zoneId: string | null; positions: Float32Array; indices: Uint32Array }[]) {
    const zones = new Set(growth.map((item) => item.zoneId).filter((zoneId): zoneId is string => Boolean(zoneId)));
    const unions = this.cumulative.filter((mesh) => String(mesh.userData.elementId).startsWith("cluster-union:"));
    const members = new Set<string>();
    for (const mesh of unions) {
      for (const id of String(mesh.userData.elementId).slice("cluster-union:".length).split("|")) {
        if (id) members.add(id);
      }
    }
    const hosts = this.cumulative.filter((mesh) => {
      const zoneId = typeof mesh.userData.zoneId === "string" ? mesh.userData.zoneId : "";
      const occupancyId = typeof mesh.userData.occupancyId === "string" ? mesh.userData.occupancyId : "";
      if (!zones.has(zoneId) || !String(mesh.userData.elementId).startsWith("solid:")) return false;
      if (members.has(occupancyId)) {
        mesh.userData.fused = true;
        return false;
      }
      return true;
    });
    const parts: { positions: Float32Array; indices: Uint32Array }[] = [];
    if (this.slab) {
      const position = this.slab.geometry.getAttribute("position");
      const index = this.slab.geometry.getIndex();
      if (position && index) parts.push({ positions: position.array as Float32Array, indices: index.array as Uint32Array });
    }
    for (const host of hosts) {
      const position = host.geometry.getAttribute("position");
      const index = host.geometry.getIndex();
      if (!position || !index) continue;
      parts.push({ positions: position.array as Float32Array, indices: index.array as Uint32Array });
      host.userData.fused = true;
    }
    for (const union of unions) {
      const position = union.geometry.getAttribute("position");
      const index = union.geometry.getIndex();
      if (!position || !index) continue;
      parts.push({ positions: position.array as Float32Array, indices: index.array as Uint32Array });
      union.userData.fused = true;
    }
    let vertexCount = 0;
    let indexCount = 0;
    for (const part of parts) {
      vertexCount += part.positions.length;
      indexCount += part.indices.length;
    }
    for (const item of growth) {
      vertexCount += item.positions.length;
      indexCount += item.indices.length;
    }
    const positions = new Float32Array(vertexCount);
    const indices = new Uint32Array(indexCount);
    const keyOf = (x: number, y: number, z: number) => `${Math.round(x * 50)}:${Math.round(y * 50)}:${Math.round(z * 50)}`;
    const weld = new Map<string, number>();
    let vertexCursor = 0;
    let indexCursor = 0;
    for (const part of parts) {
      const remap = new Int32Array(part.positions.length / 3);
      for (let vertex = 0; vertex < part.positions.length; vertex += 3) {
        const key = keyOf(part.positions[vertex], part.positions[vertex + 1], part.positions[vertex + 2]);
        const found = weld.get(key);
        if (found !== undefined) {
          remap[vertex / 3] = found;
          continue;
        }
        const index = vertexCursor / 3;
        remap[vertex / 3] = index;
        weld.set(key, index);
        positions[vertexCursor] = part.positions[vertex];
        positions[vertexCursor + 1] = part.positions[vertex + 1];
        positions[vertexCursor + 2] = part.positions[vertex + 2];
        vertexCursor += 3;
      }
      for (let index = 0; index < part.indices.length; index += 1) indices[indexCursor + index] = remap[part.indices[index]];
      indexCursor += part.indices.length;
    }
    for (const item of growth) {
      const remap = new Int32Array(item.positions.length / 3);
      for (let vertex = 0; vertex < item.positions.length; vertex += 3) {
        const key = keyOf(item.positions[vertex], item.positions[vertex + 1], item.positions[vertex + 2]);
        const found = weld.get(key);
        if (found !== undefined) {
          remap[vertex / 3] = found;
          continue;
        }
        const index = vertexCursor / 3;
        remap[vertex / 3] = index;
        weld.set(key, index);
        positions[vertexCursor] = item.positions[vertex];
        positions[vertexCursor + 1] = item.positions[vertex + 1];
        positions[vertexCursor + 2] = item.positions[vertex + 2];
        vertexCursor += 3;
      }
      for (let index = 0; index < item.indices.length; index += 1) indices[indexCursor + index] = remap[item.indices[index]];
      indexCursor += item.indices.length;
    }
    const packedPositions = positions.subarray(0, vertexCursor);
    const packedIndices = indices.subarray(0, indexCursor);
    if (this.mass) {
      this.site.remove(this.mass);
      this.mass.geometry.dispose();
      const material = this.mass.material;
      if (!Array.isArray(material)) material.dispose();
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(packedPositions.slice(), 3));
    geometry.setIndex(new BufferAttribute(packedIndices.slice(), 1));
    geometry.computeVertexNormals();
    this.mass = new Mesh(geometry, solidMaterial());
    this.site.add(this.mass);
  }

  private fuseWallGrowth(occupancyId: string, extraPositions: Float32Array, extraIndices: Uint32Array) {
    const host = this.cumulative.find((mesh) => mesh.userData.occupancyId === occupancyId && String(mesh.userData.elementId).startsWith("solid:"));
    const hostPosition = host?.geometry.getAttribute("position");
    const hostIndex = host?.geometry.getIndex();
    if (!host || !hostPosition || !hostIndex) return;
    const source = hostPosition.array as Float32Array;
    const sourceIndex = hostIndex.array as Uint32Array;
    const keyOf = (x: number, y: number, z: number) => `${Math.round(x * 50)}:${Math.round(y * 50)}:${Math.round(z * 50)}`;
    const weld = new Map<string, number>();
    for (let vertex = 0; vertex < source.length; vertex += 3) {
      weld.set(keyOf(source[vertex], source[vertex + 1], source[vertex + 2]), vertex / 3);
    }
    const remap = new Int32Array(extraPositions.length / 3);
    const added: number[] = [];
    for (let vertex = 0; vertex < extraPositions.length; vertex += 3) {
      const key = keyOf(extraPositions[vertex], extraPositions[vertex + 1], extraPositions[vertex + 2]);
      const found = weld.get(key);
      if (found !== undefined) {
        remap[vertex / 3] = found;
        continue;
      }
      const index = source.length / 3 + added.length / 3;
      remap[vertex / 3] = index;
      weld.set(key, index);
      added.push(extraPositions[vertex], extraPositions[vertex + 1], extraPositions[vertex + 2]);
    }
    const positions = new Float32Array(source.length + added.length);
    positions.set(source);
    positions.set(added, source.length);
    const indices = new Uint32Array(sourceIndex.length + extraIndices.length);
    indices.set(sourceIndex);
    for (let index = 0; index < extraIndices.length; index += 1) indices[sourceIndex.length + index] = remap[extraIndices[index]];
    host.geometry.dispose();
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    host.geometry = geometry;
  }

  clearCumulative() {
    for (const mesh of this.cumulative) {
      this.site.remove(mesh);
      mesh.geometry.dispose();
      const material = mesh.material;
      if (!Array.isArray(material)) material.dispose();
    }
    this.cumulative = [];
    if (this.mass) {
      this.site.remove(this.mass);
      this.mass.geometry.dispose();
      const material = this.mass.material;
      if (!Array.isArray(material)) material.dispose();
      this.mass = null;
    }
    this.applyVisibility();
  }

  showBoundary(layers: { positions: Float32Array; indices: Uint32Array; color: string; opacity: number }[]) {
    this.clearBoundary();
    for (const layer of layers) {
      if (layer.positions.length < 9 || layer.indices.length < 3) continue;
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(layer.positions, 3));
      geometry.setIndex(new BufferAttribute(layer.indices, 1));
      geometry.computeVertexNormals();
      const mesh = new Mesh(geometry, new MeshStandardMaterial({
        color: layer.color,
        roughness: 0.55,
        metalness: 0,
        transparent: true,
        opacity: layer.opacity,
        depthWrite: false,
        side: DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }));
      this.boundary.push(mesh);
      this.site.add(mesh);
    }
  }

  clearBoundary() {
    for (const mesh of this.boundary) {
      this.site.remove(mesh);
      mesh.geometry.dispose();
      const material = mesh.material;
      if (!Array.isArray(material)) material.dispose();
    }
    this.boundary = [];
  }

  dispose() {
    this.stopped = true;
    cancelAnimationFrame(this.frameHandle);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("wheel", this.onWheel);
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointercancel", this.onPointerUp);
    canvas.removeEventListener("contextmenu", this.onContextMenu);
    this.clearCumulative();
    this.clearEnclosure();
    this.clearVoid();
    for (const mesh of this.zoneFills) {
      mesh.geometry.dispose();
      const material = mesh.material;
      if (!Array.isArray(material)) material.dispose();
    }
    for (const line of this.zoneLines) line.geometry.dispose();
    this.renderer.dispose();
  }

  private originalRecords: AtlasSolid[] = [];
  private originalStarted = false;

  private async stream(records: AtlasSolid[], kind: "refined" | "original") {
    if (kind === "original") {
      if (this.originalStarted) return;
      this.originalStarted = true;
      records = this.originalRecords;
    }
    const pending = records.filter((record) => {
      const solid = this.solids.get(record.occupancyId);
      return solid && (kind === "refined" ? !solid.refined : !solid.original);
    });
    let cursor = 0;
    const workers = Array.from({ length: 2 }, async () => {
      while (cursor < pending.length && !this.stopped) {
        const record = pending[cursor];
        cursor += 1;
        try {
          if (kind === "refined") await this.loadRefined(record.occupancyId);
          else await this.loadOriginal(record);
        } catch {
          /* A missing copy stays absent. The caption counts only what arrived. */
        }
      }
    });
    await Promise.all(workers);
  }

  private async loadRefined(id: string) {
    const response = await fetch(`/api/interpretation/smoothed-morphology?part=${encodeURIComponent(id)}`, { cache: "no-store" });
    const body = await response.json() as { positions?: string; indices?: string };
    if (!response.ok || !body.positions || !body.indices) return;
    const positions = unpack(body.positions, 4) as Float32Array;
    const index = unpack(body.indices, 2) as Uint32Array;
    this.positions.set(id, positions);
    this.indices.set(id, index);
    const mesh = this.meshFrom(positions, index, solidMaterial());
    const solid = this.solids.get(id);
    if (!solid) return;
    solid.refined = mesh;
    mesh.geometry.computeBoundingBox();
    solid.center = mesh.geometry.boundingBox?.getCenter(new Vector3()) ?? null;
    this.site.add(mesh);
    this.loaded += 1;
    this.onProgress(this.loaded, this.solids.size);
    this.applyVisibility();
    this.syncIsolateClip();
    this.rebuildOverlays();
    if (!this.userAim && (this.loaded === 1 || this.loaded === this.solids.size)) {
      if (this.lobby) this.frameLobby(false);
      else this.frameCamera();
    }
  }

  private async loadOriginal(record: AtlasSolid) {
    try {
      const fetched = await fetchOccupancyMesh(record.programId, record.finishedClusterId);
      if (!fetched) return;
      const positions = poseFinishedMesh(fetched.positions, record.transform);
      const mesh = this.meshFrom(positions, fetched.indices, solidMaterial());
      const solid = this.solids.get(record.occupancyId);
      if (!solid) return;
      solid.original = mesh;
      this.site.add(mesh);
      this.applyVisibility();
    } finally {
      if (this.source === "original") this.noteOriginal();
    }
  }

  private noteOriginal() {
    this.loaded += 1;
    this.onProgress(this.loaded, this.solids.size);
    if (!this.userAim && this.loaded >= this.solids.size) this.frameInherited();
  }

  private applyInherited() {
    const mode = this.inherited;
    for (const solid of this.solids.values()) {
      if (solid.refined) solid.refined.visible = false;
      if (!solid.original) continue;
      const inDiagram = !this.diagramCapture || this.diagramIds.has(solid.id);
      solid.original.visible = inDiagram && (mode === "morphology" || mode === "zoning");
      const material = solid.original.material as MeshStandardMaterial;
      const zone = this.zones.find((item) => item.id === solid.zoneId);
      material.color.setHex(mode === "zoning" && zone?.kind ? ZONE_HEX[zone.kind] : MORPHOLOGY_CLAY);
      material.transparent = false;
      material.opacity = 1;
      material.depthWrite = true;
    }
    if (this.voidMesh) this.voidMesh.visible = mode === "void";
    if (this.enclosure) this.enclosure.visible = mode === "enclosure";
    for (const mesh of this.zoneFills) mesh.visible = mode === "zoning" && !this.diagramCapture;
    for (const mesh of this.references.values()) mesh.visible = false;
    if (this.floor) this.floor.visible = false;
    if (this.slab) this.slab.visible = false;
    if (this.mass) this.mass.visible = false;
    if (this.generated) this.generated.visible = false;
    for (const mesh of this.cumulative) mesh.visible = false;
    for (const mesh of this.variants) mesh.visible = false;
  }

  private drawZoneFills() {
    for (const mesh of this.zoneFills) {
      this.site.remove(mesh);
      mesh.geometry.dispose();
      const material = mesh.material;
      if (!Array.isArray(material)) material.dispose();
    }
    this.zoneFills = [];
    for (const zone of this.zones) {
      if (zone.ring.length < 3 || !zone.kind) continue;
      const shape = new Shape(zone.ring.map(([x, z]) => new Vector2(x, z)));
      const depth = Math.max(zone.heightFt ?? 0, 1);
      const geometry = new ExtrudeGeometry(shape, { depth, bevelEnabled: false });
      const position = geometry.getAttribute("position");
      const base = zone.baseFt ?? 0;
      for (let index = 0; index < position.count; index += 1) {
        position.setXYZ(index, position.getX(index), base + position.getZ(index), position.getY(index));
      }
      position.needsUpdate = true;
      geometry.computeVertexNormals();
      const mesh = new Mesh(geometry, new MeshBasicMaterial({
        color: ZONE_HEX[zone.kind],
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
        side: DoubleSide,
      }));
      mesh.userData.zoneId = zone.id;
      mesh.visible = this.inherited === "zoning";
      this.site.add(mesh);
      this.zoneFills.push(mesh);
    }
  }

  private clearVoid() {
    if (!this.voidMesh) return;
    this.site.remove(this.voidMesh);
    this.voidMesh.geometry.dispose();
    const material = this.voidMesh.material;
    if (!Array.isArray(material)) material.dispose();
    this.voidMesh = null;
  }

  private diagramBox() {
    if (this.diagramIds.size === 0) return null;
    const box = new Box3();
    let found = 0;
    let pending = 0;
    for (const id of this.diagramIds) {
      const solid = this.solids.get(id);
      if (!solid) continue;
      if (!solid.original) {
        pending += 1;
        continue;
      }
      solid.original.geometry.computeBoundingBox();
      if (!solid.original.geometry.boundingBox) continue;
      box.union(solid.original.geometry.boundingBox);
      found += 1;
    }
    if (pending > 0 || found === 0 || box.isEmpty()) return null;
    return box;
  }

  private materialOpacity(mesh: Mesh | null) {
    if (!mesh || Array.isArray(mesh.material) || !("opacity" in mesh.material)) return 1;
    return mesh.material.opacity;
  }

  private setMaterialOpacity(mesh: Mesh | null, opacity: number) {
    if (!mesh || Array.isArray(mesh.material) || !("opacity" in mesh.material)) return;
    mesh.material.opacity = opacity;
    mesh.material.transparent = opacity < 1;
    mesh.material.depthWrite = opacity >= 0.9;
    mesh.material.needsUpdate = true;
  }

  private contentBox() {
    const box = new Box3();
    const take = (mesh: Mesh | null) => {
      if (!mesh) return;
      mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox);
    };
    for (const solid of this.solids.values()) take(solid.original ?? solid.refined);
    take(this.voidMesh);
    take(this.enclosure);
    for (const mesh of this.zoneFills) take(mesh);
    return box;
  }

  private frameInherited() {
    const box = new Box3();
    const take = (mesh: Mesh | null) => {
      if (!mesh?.visible) return;
      mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox);
    };
    if (this.inherited === "morphology" || this.inherited === "zoning") {
      for (const solid of this.solids.values()) take(solid.original);
    }
    if (this.inherited === "zoning") for (const mesh of this.zoneFills) take(mesh);
    if (this.inherited === "void") take(this.voidMesh);
    if (this.inherited === "enclosure") take(this.enclosure);
    if (box.isEmpty()) return;
    this.aimBox(box);
  }

  private placePlan(box: Box3, aspect: number) {
    const size = box.getSize(new Vector3());
    const center = box.getCenter(new Vector3());
    const pad = 1.08;
    let halfX = Math.max(size.z, 8) * 0.5 * pad;
    let halfY = Math.max(size.x, 8) * 0.5 * pad;
    if (halfX / halfY > aspect) halfY = halfX / aspect;
    else halfX = halfY * aspect;
    this.planCamera.left = -halfX;
    this.planCamera.right = halfX;
    this.planCamera.top = halfY;
    this.planCamera.bottom = -halfY;
    this.planCamera.near = 0.5;
    this.planCamera.far = 8000;
    const eye = storedToWorld(center.x, box.max.y + Math.max(size.y, 40) + 160, center.z);
    const target = storedToWorld(center.x, center.y, center.z);
    this.planCamera.position.set(eye.x, eye.y, eye.z);
    this.planCamera.up.set(-1, 0, 0);
    this.planCamera.lookAt(target.x, target.y, target.z);
    this.planCamera.updateProjectionMatrix();
  }

  private meshFrom(positions: Float32Array, indices: Uint32Array, material: MeshStandardMaterial) {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    return new Mesh(geometry, material);
  }

  private ensureRoles(id: string) {
    const solid = this.solids.get(id);
    const positions = this.positions.get(id);
    const indices = this.indices.get(id);
    if (!solid || !positions || !indices) return null;
    if (!solid.roles) {
      solid.roles = classifyMorphologyRoles(positions, indices);
      const partner = this.nearestCenter(id, solid.center);
      if (solid.center && partner) markFacing(positions, indices, solid.roles, solid.center, partner);
    }
    return solid.roles;
  }

  private nearestCenter(id: string, from: Vector3 | null) {
    if (!from) return null;
    let best: Vector3 | null = null;
    let bestSpan = 80;
    for (const [otherId, solid] of this.solids) {
      if (otherId === id || !solid.center) continue;
      const span = Math.hypot(solid.center.x - from.x, solid.center.z - from.z);
      if (span < bestSpan) {
        bestSpan = span;
        best = solid.center;
      }
    }
    return best;
  }

  private applyVisibility() {
    if (this.inherited) {
      this.applyInherited();
      return;
    }
    const focus = this.focusZones ? new Set(this.focusZones) : null;
    const lobbyIds = new Set(LOBBY_CLUSTERS);
    const lobbyOn = this.lobby !== null;
    const showRefined = this.geometry !== "original" && this.geometry !== "provisional";
    const faded = this.geometry === "accepted" || this.geometry === "proposed";
    for (const solid of this.solids.values()) {
      const inside = !focus || focus.has(solid.zoneId);
      const keep = !lobbyOn || lobbyIds.has(solid.id);
      const opacity = keep && inside ? (faded && !lobbyOn ? 0.28 : 1) : this.contextOpacity;
      for (const mesh of [solid.refined, solid.original]) {
        if (!mesh) continue;
        const layer = mesh === solid.refined ? showRefined : this.geometry === "original";
        mesh.visible = layer && keep && (!this.isolate || inside);
        const material = mesh.material as MeshStandardMaterial;
        material.transparent = opacity < 1;
        material.opacity = opacity;
        material.depthWrite = opacity > 0.5;
      }
    }
    if (this.floor) this.floor.visible = this.geometry !== "provisional" || this.floorPresentation === "original";
    const massOn = Boolean(this.mass?.visible || this.mass) && this.geometry === "provisional" && this.floorPresentation === "combined";
    if (this.mass) this.mass.visible = massOn;
    if (this.slab) this.slab.visible = !massOn && this.geometry === "provisional" && this.floorPresentation !== "original";
    const showModel = this.geometry === "provisional" && this.floorPresentation !== "slab";
    for (const mesh of [...this.cumulative, ...this.variants]) {
      if (massOn && mesh.userData.fused) {
        mesh.visible = false;
        continue;
      }
      const zoneId = typeof mesh.userData.zoneId === "string" ? mesh.userData.zoneId : null;
      const occupancyId = typeof mesh.userData.occupancyId === "string" ? mesh.userData.occupancyId : "";
      const elementId = typeof mesh.userData.elementId === "string" ? mesh.userData.elementId : "";
      const junction = elementId.startsWith("lobby-junction:");
      const inside = Boolean(zoneId && focus?.has(zoneId));
      const shown = !focus || (!this.isolate && !zoneId) || inside;
      const material = mesh.material as MeshStandardMaterial;
      const base = typeof material.userData.baseOpacity === "number" ? material.userData.baseOpacity : 1;
      if (this.isolate && focus) {
        mesh.visible = showModel && (inside || junction);
        material.transparent = base < 1;
        material.opacity = base;
        material.depthWrite = base > 0.5;
        continue;
      }
      if (lobbyOn) {
        mesh.visible = showModel && (junction ? this.lobby === "after" : lobbyIds.has(occupancyId));
        material.transparent = base < 1;
        material.opacity = base;
        material.depthWrite = base > 0.5;
        continue;
      }
      mesh.visible = showModel && shown;
      const member = !focus || !zoneId || focus.has(zoneId);
      const opacity = member ? base : Math.min(base, this.contextOpacity);
      material.transparent = opacity < 1;
      material.opacity = opacity;
      material.depthWrite = opacity > 0.5;
    }
    for (const mesh of this.cumulative) {
      if (!mesh.userData.simplifiedAway || !mesh.visible) continue;
      const material = mesh.material as MeshStandardMaterial;
      material.transparent = true;
      material.opacity = 0.16;
      material.depthWrite = false;
    }
    if (this.generated) this.generated.visible = !this.isolate && !lobbyOn && (this.geometry === "proposed" || this.geometry === "provisional" || this.geometry === "accepted");
  }

  private drawZoneLines() {
    for (const line of this.zoneLines) {
      this.site.remove(line);
      line.geometry.dispose();
      const material = line.material;
      if (!Array.isArray(material)) material.dispose();
    }
    this.zoneLines = [];
    if (!this.focusZones?.length) return;
    const focus = new Set(this.focusZones);
    const add = (match: (id: string) => boolean, opacity: number) => {
      const positions: number[] = [];
      for (const zone of this.zones) {
        if (!match(zone.id) || zone.ring.length < 2) continue;
        for (let index = 0; index < zone.ring.length; index += 1) {
          const [x, z] = zone.ring[index];
          const [nx, nz] = zone.ring[(index + 1) % zone.ring.length];
          positions.push(x, 0.7, z, nx, 0.7, nz);
        }
      }
      if (positions.length === 0) return;
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
      const line = new LineSegments(geometry, new LineBasicMaterial({
        color: 0x49d7de,
        transparent: true,
        opacity,
        depthWrite: false,
      }));
      this.site.add(line);
      this.zoneLines.push(line);
    };
    if (!this.isolate) add((id) => !focus.has(id), 0.2);
    add((id) => focus.has(id), 0.9);
  }

  private frameCamera() {
    if (this.lobby) {
      this.frameLobby(false);
      return;
    }
    const box = new Box3();
    const focus = this.focusZones ? new Set(this.focusZones) : null;
    if (focus) {
      for (const zone of this.zones) {
        if (!focus.has(zone.id)) continue;
        for (const [x, z] of zone.ring) box.expandByPoint(new Vector3(x, 0, z));
      }
      for (const solid of this.solids.values()) {
        if (!focus.has(solid.zoneId)) continue;
        const mesh = solid.refined ?? solid.original;
        if (!mesh) continue;
        mesh.geometry.computeBoundingBox();
        if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox);
      }
      for (const mesh of this.cumulative) {
        const zoneId = typeof mesh.userData.zoneId === "string" ? mesh.userData.zoneId : "";
        if (!focus.has(zoneId)) continue;
        mesh.geometry.computeBoundingBox();
        if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox);
      }
      if (!box.isEmpty()) {
        box.expandByScalar(10);
        this.aimBox(box);
        return;
      }
    }
    let found = false;
    for (const solid of this.solids.values()) {
      if (focus && !focus.has(solid.zoneId)) continue;
      const mesh = this.geometry === "original" ? solid.original ?? solid.refined : solid.refined ?? solid.original;
      if (!mesh) continue;
      mesh.geometry.computeBoundingBox();
      const bounds = mesh.geometry.boundingBox;
      if (!bounds) continue;
      box.expandByPoint(bounds.min);
      box.expandByPoint(bounds.max);
      found = true;
    }
    if ((!found || (this.focusZones === null && this.loaded < this.solids.size)) && this.zones.length > 0) {
      box.makeEmpty();
      found = false;
      for (const zone of this.zones) {
        if (this.focusZones && !this.focusZones.includes(zone.id)) continue;
        for (const [x, z] of zone.ring) box.expandByPoint(new Vector3(x, 0, z));
        found = zone.ring.length > 0 || found;
      }
    }
    if (box.isEmpty()) return;
    this.aimBox(box);
  }

  private frameLobby(force: boolean) {
    if (this.lobbyCameraLocked && !force) return;
    const box = new Box3();
    const seen = new Set<string>();
    const take = (id: string, mesh: Mesh | null) => {
      if (!mesh || seen.has(id)) return;
      mesh.geometry.computeBoundingBox();
      const bounds = mesh.geometry.boundingBox;
      if (!bounds) return;
      box.union(bounds);
      seen.add(id);
    };
    for (const id of LOBBY_CLUSTERS) {
      const solid = this.solids.get(id);
      take(id, solid?.refined ?? null);
    }
    for (const mesh of this.cumulative) {
      const id = typeof mesh.userData.occupancyId === "string" ? mesh.userData.occupancyId : "";
      if (LOBBY_CLUSTERS.includes(id)) take(id, mesh);
    }
    if (box.isEmpty()) return;
    box.min.x -= 16;
    box.min.y -= 4;
    box.min.z -= 16;
    box.max.x += 16;
    box.max.y += 12;
    box.max.z += 16;
    this.lobbyBox = box;
    this.syncLobbyClip();
    if (seen.size === LOBBY_CLUSTERS.length) this.lobbyCameraLocked = true;
    this.aimBox(box);
  }

  private aimBox(box: Box3) {
    const size = box.getSize(new Vector3());
    const center = box.getCenter(new Vector3());
    const span = Math.max(Math.hypot(size.x, size.z), size.y * 2.4, 36);
    const framed = Math.max(42, span * 0.72);
    this.look.copy(center);
    this.yaw = Math.PI / 4;
    this.pitch = 0.62;
    this.distance = framed;
    this.sectionX = center.x;
    if (this.view === "plan") {
      this.look.y = 0;
      const canvas = this.renderer.domElement;
      const aspect = (canvas.clientWidth || 1) / Math.max(1, canvas.clientHeight || 1);
      const halfFov = (this.camera.fov * Math.PI) / 360;
      const across = size.z * 1.12;
      const upright = Math.max(size.x, 36) * 1.12;
      const fitHeight = upright / (2 * Math.tan(halfFov));
      const fitWidth = across / (2 * Math.tan(halfFov) * aspect);
      this.distance = Math.max(42, fitHeight, fitWidth, box.max.y + 24);
    } else if (this.view === "section") {
      this.distance = Math.max(framed * 0.85, box.max.x + framed * 0.85 - center.x);
    }
    this.homeDistance = this.distance;
    this.placeCamera();
  }

  private syncIsolateClip() {
    let planes: Plane[] = [];
    if (this.isolate && this.focusZones?.length) {
      const box = this.focusBox();
      if (!box.isEmpty()) {
        box.expandByScalar(8);
        box.min.y = Math.min(box.min.y, -6);
        box.max.y = Math.max(box.max.y, 64);
        planes = this.worldBoxPlanes(box);
      }
    }
    if (this.lobby) return;
    for (const mesh of [this.slab, this.floor, this.enclosure, this.mass, this.references.get("primary")]) {
      if (!mesh) continue;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        material.clippingPlanes = planes;
        material.needsUpdate = true;
      }
    }
  }

  private focusBox() {
    const box = new Box3();
    const focus = this.focusZones ? new Set(this.focusZones) : null;
    if (!focus) return box;
    for (const zone of this.zones) {
      if (!focus.has(zone.id)) continue;
      for (const [x, z] of zone.ring) box.expandByPoint(new Vector3(x, 0, z));
    }
    for (const solid of this.solids.values()) {
      if (!focus.has(solid.zoneId)) continue;
      const mesh = solid.refined ?? solid.original;
      if (mesh && !mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh?.geometry.boundingBox) box.union(mesh.geometry.boundingBox);
    }
    for (const mesh of this.cumulative) {
      const zoneId = typeof mesh.userData.zoneId === "string" ? mesh.userData.zoneId : "";
      if (!focus.has(zoneId)) continue;
      mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) box.union(mesh.geometry.boundingBox);
    }
    return box;
  }

  private syncLobbyClip() {
    const planes = this.lobby && this.lobbyBox ? this.worldBoxPlanes(this.lobbyBox) : [];
    for (const mesh of [this.slab, this.floor, this.enclosure, ...this.references.values()]) {
      if (!mesh) continue;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        material.clippingPlanes = planes;
        material.needsUpdate = true;
      }
    }
  }

  private worldBoxPlanes(box: Box3) {
    const minX = box.min.x;
    const maxX = box.max.x;
    const minY = box.min.y;
    const maxY = box.max.y;
    const minZ = -box.max.z;
    const maxZ = -box.min.z;
    return [
      new Plane(new Vector3(1, 0, 0), -minX),
      new Plane(new Vector3(-1, 0, 0), maxX),
      new Plane(new Vector3(0, 1, 0), -minY),
      new Plane(new Vector3(0, -1, 0), maxY),
      new Plane(new Vector3(0, 0, 1), -minZ),
      new Plane(new Vector3(0, 0, -1), maxZ),
    ];
  }

  private placeCamera() {
    const aim = (x: number, y: number, z: number) => {
      const eye = storedToWorld(x, y, z);
      const target = storedToWorld(this.look.x, this.look.y, this.look.z);
      this.camera.position.set(eye.x, eye.y, eye.z);
      this.camera.lookAt(target.x, target.y, target.z);
    };
    if (this.view === "plan") {
      this.camera.up.set(-1, 0, 0);
      aim(this.look.x, this.look.y + this.distance, this.look.z);
      this.renderer.clippingPlanes = [];
    } else if (this.view === "section") {
      this.camera.up.set(0, 1, 0);
      aim(this.look.x + this.distance, this.look.y, this.look.z);
      this.renderer.clippingPlanes = [new Plane(new Vector3(-1, 0, 0), this.sectionX)];
    } else {
      this.camera.up.set(0, 1, 0);
      aim(
        this.look.x + Math.cos(this.pitch) * Math.sin(this.yaw) * this.distance,
        this.look.y + Math.sin(this.pitch) * this.distance,
        this.look.z + Math.cos(this.pitch) * Math.cos(this.yaw) * this.distance,
      );
      this.renderer.clippingPlanes = [];
    }
    this.camera.updateMatrixWorld();
  }

  private bindPointer(canvas: HTMLCanvasElement) {
    canvas.style.touchAction = "none";
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("contextmenu", this.onContextMenu);
  }

  private readonly onContextMenu = (event: Event) => {
    event.preventDefault();
  };

  private readonly onWheel = (event: WheelEvent) => {
    event.preventDefault();
    this.userAim = true;
    const next = this.distance * Math.exp(event.deltaY * 0.0011);
    this.distance = Math.min(this.homeDistance * 6, Math.max(Math.min(24, this.homeDistance * 0.08), next));
    this.placeCamera();
  };

  private readonly onPointerDown = (event: PointerEvent) => {
    this.dragging = true;
    this.pointerButton = event.button;
    this.pointerX = event.clientX;
    this.pointerY = event.clientY;
    this.renderer.domElement.setPointerCapture(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    if (!this.dragging) return;
    const stepX = event.clientX - this.pointerX;
    const stepY = event.clientY - this.pointerY;
    this.pointerX = event.clientX;
    this.pointerY = event.clientY;
    if (stepX === 0 && stepY === 0) return;
    this.userAim = true;
    const pan = this.view !== "perspective" || event.shiftKey || this.pointerButton === 1 || this.pointerButton === 2;
    if (pan) this.pan(stepX, stepY);
    else {
      this.yaw -= stepX * 0.005;
      this.pitch = Math.min(1.35, Math.max(0.08, this.pitch + stepY * 0.004));
    }
    this.placeCamera();
  };

  private readonly onPointerUp = () => {
    this.dragging = false;
  };

  private pan(stepX: number, stepY: number) {
    const canvas = this.renderer.domElement;
    const width = canvas.clientWidth || 1;
    const height = canvas.clientHeight || 1;
    const worldHeight = 2 * Math.tan((this.camera.fov * Math.PI) / 360) * this.distance;
    const right = new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    const dx = -(stepX / width) * worldHeight * (width / height);
    const dy = (stepY / height) * worldHeight;
    const world = new Vector3().addScaledVector(right, dx).addScaledVector(up, dy);
    const stored = worldToStored(world.x, world.y, world.z);
    this.look.x += stored.x;
    this.look.y += stored.y;
    this.look.z += stored.z;
  }

  private resize() {
    const canvas = this.renderer.domElement;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 2 || height < 2) return;
    if (canvas.width !== Math.floor(width * this.renderer.getPixelRatio()) || canvas.height !== Math.floor(height * this.renderer.getPixelRatio())) {
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
  }

  private rebuildOverlays() {
    for (const mesh of this.overlays) {
      this.site.remove(mesh);
      mesh.geometry.dispose();
    }
    this.overlays.length = 0;
    const wanted = new Set<number>();
    if (this.roles.column) wanted.add(COLUMN);
    if (this.roles.support) wanted.add(SUPPORT);
    if (this.roles.wall) wanted.add(WALL);
    if (this.roles.overhead) wanted.add(OVERHEAD);
    if (this.roles.facing) {
      wanted.add(FACING);
      wanted.add(RIM);
    }
    if (wanted.size > 0) {
      for (const solid of this.solids.values()) {
        const roles = this.ensureRoles(solid.id);
        const positions = this.positions.get(solid.id);
        const indices = this.indices.get(solid.id);
        if (!roles || !positions || !indices || !solid.refined?.visible) continue;
        this.addRoleMesh(positions, indices, roles, wanted);
      }
    }
    if (this.mark) this.addIntervention(this.mark);
    if (this.roles.void || this.mark?.category === "PROTECT") this.addVoid(this.mark?.category === "PROTECT" ? this.mark.zoneIds : null);
  }

  private addRoleMesh(positions: Float32Array, indices: Uint32Array, roles: Uint8Array, wanted: Set<number>) {
    const kept: number[] = [];
    for (let face = 0; face < roles.length; face += 1) {
      if (!wanted.has(roles[face])) continue;
      kept.push(indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]);
    }
    if (kept.length === 0) return;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(kept);
    const mesh = new Mesh(geometry, roleMaterial(0x49d7de, wanted.has(WALL) && wanted.size === 1 ? 0.14 : 0.32));
    this.site.add(mesh);
    this.overlays.push(mesh);
  }

  private addIntervention(mark: NonNullable<InterventionMark>) {
    if (mark.category === "PROTECT") return;
    for (const region of mark.regions) {
      const positions = this.positions.get(region.occupancyId);
      const indices = this.indices.get(region.occupancyId);
      if (!positions || !indices) continue;
      const roles = region.regionId ? this.ensureRoles(region.occupancyId) : null;
      const byte = region.regionId ? ROLE_BYTE[region.regionId] : null;
      const kept: number[] = [];
      if (!region.regionId || byte == null) {
        for (let index = 0; index < indices.length; index += 1) kept.push(indices[index]);
      } else if (roles) {
        for (let face = 0; face < roles.length; face += 1) {
          if (roles[face] !== byte) continue;
          kept.push(indices[face * 3], indices[face * 3 + 1], indices[face * 3 + 2]);
        }
      }
      if (kept.length === 0) continue;
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(positions, 3));
      geometry.setIndex(kept);
      const mesh = new Mesh(geometry, new MeshStandardMaterial({
        color: region.regionId ? 0xe7c2b0 : 0xd4cfc6,
        roughness: 0.46,
        metalness: 0.02,
        emissive: new Color(region.regionId ? 0x5a3424 : 0x123436),
        emissiveIntensity: 0.55,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }));
      this.site.add(mesh);
      this.overlays.push(mesh);
    }
  }

  private addVoid(only: string[] | null) {
    const allow = new Set(only ?? this.focusZones ?? this.zones.map((zone) => zone.id));
    const positions: number[] = [];
    const indices: number[] = [];
    for (const zone of this.zones) {
      if (!allow.has(zone.id) || this.openSky.has(zone.id) || zone.ring.length < 2) continue;
      for (let index = 0; index < zone.ring.length; index += 1) {
        const [x, z] = zone.ring[index];
        const [nx, nz] = zone.ring[(index + 1) % zone.ring.length];
        const base = positions.length / 3;
        positions.push(x, 0.5, z, nx, 0.5, nz, nx, 8, nz, x, 8, z);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
    if (indices.length === 0) return;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    geometry.setIndex(indices);
    const mesh = new Mesh(geometry, roleMaterial(0x49d7de, 0.16));
    mesh.material.side = DoubleSide;
    this.site.add(mesh);
    this.overlays.push(mesh);
  }
}
