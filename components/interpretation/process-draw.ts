import {
  ACESFilmicToneMapping,
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from "three";

export type MeshData = { positions: Float32Array; indices: Uint32Array };

export type DrawPart = {
  id: string;
  positions: Float32Array;
  indices: Uint32Array;
  color: string;
  opacity: number;
  slot?: "input" | "operation" | "result";
};

export type DrawLine = {
  id: string;
  points: [number, number][];
  y: number;
  color: string;
};

export type DrawMode = "sequence" | "orbit" | "plan" | "section";

export function unpackMesh(positions: string, indices: string): MeshData {
  const positionBytes = Uint8Array.from(atob(positions), (char) => char.charCodeAt(0));
  const indexBytes = Uint8Array.from(atob(indices), (char) => char.charCodeAt(0));
  return {
    positions: new Float32Array(positionBytes.buffer),
    indices: new Uint32Array(indexBytes.buffer),
  };
}

export function meshBox(parts: readonly DrawPart[]) {
  const box = new Box3();
  const point = new Vector3();
  for (const part of parts) {
    for (let index = 0; index < part.positions.length; index += 3) {
      point.set(part.positions[index], part.positions[index + 1], part.positions[index + 2]);
      box.expandByPoint(point);
    }
  }
  return box;
}

const SEQUENCE_SLOT = 1.55;

function sequencePoint(x: number, y: number, z: number, frame: Box3, slot: number) {
  const center = frame.getCenter(new Vector3());
  const size = frame.getSize(new Vector3());
  const span = Math.max(size.x, size.y, size.z, 1);
  return [
    (x - center.x) / span,
    (y - center.y) / span,
    (z - center.z) / span + slot,
  ];
}

function addPart(scene: Scene, part: DrawPart, frame: Box3, sequence: boolean) {
  const geometry = new BufferGeometry();
  const source = part.positions;
  const slot = part.slot === "input" ? -SEQUENCE_SLOT : part.slot === "result" ? SEQUENCE_SLOT : 0;
  if (!sequence) {
    geometry.setAttribute("position", new BufferAttribute(source, 3));
  } else {
    const moved = new Float32Array(source.length);
    for (let index = 0; index < source.length; index += 3) {
      const point = sequencePoint(source[index], source[index + 1], source[index + 2], frame, slot);
      moved[index] = point[0];
      moved[index + 1] = point[1];
      moved[index + 2] = point[2];
    }
    geometry.setAttribute("position", new BufferAttribute(moved, 3));
  }
  geometry.setIndex(new BufferAttribute(part.indices, 1));
  geometry.computeVertexNormals();
  const material = new MeshStandardMaterial({
    color: new Color(part.color),
    roughness: 0.86,
    metalness: 0,
    transparent: part.opacity < 0.98,
    opacity: part.opacity,
    depthWrite: part.opacity >= 0.9,
    side: DoubleSide,
  });
  scene.add(new Mesh(geometry, material));
}

function addLines(scene: Scene, lines: readonly DrawLine[], frame: Box3, sequence: boolean) {
  for (const line of lines) {
    if (line.points.length < 2) continue;
    const positions: number[] = [];
    for (let index = 0; index < line.points.length; index += 1) {
      const next = line.points[(index + 1) % line.points.length];
      const current = line.points[index];
      if (sequence) {
        const a = sequencePoint(current[0], line.y, current[1], frame, 0);
        const b = sequencePoint(next[0], line.y, next[1], frame, 0);
        positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
      } else {
        positions.push(current[0], line.y, current[1], next[0], line.y, next[1]);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
    scene.add(new LineSegments(geometry, new LineBasicMaterial({ color: new Color(line.color) })));
  }
}

function light(scene: Scene) {
  scene.add(new HemisphereLight(0xf4f1ea, 0x121212, 0.62));
  scene.add(new AmbientLight(0xfff8f2, 0.18));
  const key = new DirectionalLight(0xfff6ee, 0.95);
  key.position.set(30, 48, 18);
  scene.add(key);
  const fill = new DirectionalLight(0xe7e2d8, 0.38);
  fill.position.set(-24, 10, 8);
  scene.add(fill);
  const rim = new DirectionalLight(0xffffff, 0.28);
  rim.position.set(-8, 16, -28);
  scene.add(rim);
}

function tune(renderer: WebGLRenderer) {
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.outputColorSpace = SRGBColorSpace;
}

function placeCamera(
  mode: DrawMode,
  frame: Box3,
  width: number,
  height: number,
  yaw: number,
  pitch: number,
  distanceScale: number,
) {
  const center = frame.getCenter(new Vector3());
  const size = frame.getSize(new Vector3());
  const radius = Math.max(size.length() * 0.55, 8);
  if (mode === "sequence") {
    const camera = new PerspectiveCamera(28, width / Math.max(height, 1), 0.02, 40);
    camera.up.set(0, 1, 0);
    const aspect = width / Math.max(height, 1);
    const tan = Math.tan((28 * Math.PI) / 360);
    const halfX = SEQUENCE_SLOT + 0.58;
    const halfY = 0.46;
    const distance = Math.max(halfY / tan, halfX / (tan * aspect)) * 1.12 * distanceScale;
    const yaw = Math.PI / 2;
    const pitch = 0.48;
    camera.position.set(
      Math.sin(yaw) * distance * Math.cos(pitch),
      Math.sin(pitch) * distance * 0.92,
      Math.cos(yaw) * distance * Math.cos(pitch),
    );
    camera.lookAt(0, 0, 0);
    return camera;
  }
  if (mode === "plan" || mode === "section") {
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 8000);
    const span = mode === "plan" ? Math.max(size.x, size.z) : Math.max(size.z, size.y);
    const aspect = width / Math.max(height, 1);
    const half = span * 0.4;
    if (aspect >= 1) {
      camera.top = half;
      camera.bottom = -half;
      camera.left = -half * aspect;
      camera.right = half * aspect;
    } else {
      camera.left = -half;
      camera.right = half;
      camera.top = half / aspect;
      camera.bottom = -half / aspect;
    }
    if (mode === "plan") {
      camera.up.set(0, 0, -1);
      camera.position.set(center.x, center.y + radius + 40, center.z);
      camera.lookAt(center.x, center.y, center.z);
    } else {
      camera.up.set(0, 1, 0);
      camera.position.set(center.x + radius + 40, center.y, center.z);
      camera.lookAt(center.x, center.y, center.z);
    }
    camera.updateProjectionMatrix();
    return camera;
  }
  const camera = new PerspectiveCamera(32, width / Math.max(height, 1), 0.2, 8000);
  camera.up.set(0, 1, 0);
  const look = center.clone();
  if (mode === "sequence") {
    look.x = center.x;
  }
  const distance = radius * 2.55 * distanceScale;
  const cos = Math.cos(pitch);
  camera.position.set(
    look.x + Math.sin(yaw) * distance * cos,
    look.y + Math.sin(pitch) * distance,
    look.z + Math.cos(yaw) * distance * cos,
  );
  camera.lookAt(look);
  return camera;
}

export function renderDraw(
  renderer: WebGLRenderer,
  parts: readonly DrawPart[],
  lines: readonly DrawLine[],
  mode: DrawMode,
  width: number,
  height: number,
  yaw: number,
  pitch: number,
  distanceScale: number,
  frameParts: readonly DrawPart[],
) {
  const frameSource = frameParts.length > 0 ? frameParts : parts.filter((part) => part.slot !== "operation");
  const local = meshBox(frameSource.length > 0 ? frameSource : parts);
  if (local.isEmpty()) return null;
  const frame = local.clone();
  const sequence = mode === "sequence";
  const scene = new Scene();
  scene.background = new Color(0x000000);
  light(scene);
  tune(renderer);
  const placed = sequence ? parts : parts.map((part) => ({ ...part, slot: undefined }));
  const slotFrame = (slot: DrawPart["slot"]) => {
    const group = placed.filter((part) => part.slot === slot);
    const box = meshBox(group);
    return box.isEmpty() ? frame : box;
  };
  const frames = {
    input: slotFrame("input"),
    operation: slotFrame("operation"),
    result: slotFrame("result"),
  };
  for (const part of placed) addPart(scene, part, sequence ? frames[part.slot ?? "operation"] : frame, sequence);
  addLines(scene, lines, sequence ? frames.operation : frame, sequence);
  const camera = placeCamera(mode, frame, width, height, yaw, pitch, distanceScale);
  renderer.setSize(width, height, false);
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 1);
  renderer.render(scene, camera);
  scene.traverse((object) => {
    const mesh = object as Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach((item) => item.dispose());
    else material?.dispose();
  });
  return { shift: 0 };
}

let stillRenderer: WebGLRenderer | null = null;
let stillTarget: WebGLRenderTarget | null = null;

export function paintStill(
  canvas: HTMLCanvasElement,
  parts: readonly DrawPart[],
  lines: readonly DrawLine[],
  mode: DrawMode,
  yaw = 0.7,
  pitch = 0.42,
) {
  const width = Math.max(2, Math.floor(canvas.clientWidth * Math.min(window.devicePixelRatio || 1, 2)));
  const height = Math.max(2, Math.floor(canvas.clientHeight * Math.min(window.devicePixelRatio || 1, 2)));
  if (canvas.clientWidth < 2 || canvas.clientHeight < 2 || parts.length === 0) return false;
  if (!stillRenderer) {
    try {
      stillRenderer = new WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
      stillRenderer.setClearColor(0x000000, 1);
    } catch {
      return false;
    }
  }
  if (!stillTarget || stillTarget.width !== width || stillTarget.height !== height) {
    stillTarget?.dispose();
    stillTarget = new WebGLRenderTarget(width, height);
  }
  stillRenderer.setRenderTarget(stillTarget);
  stillRenderer.setSize(width, height, false);
  renderDraw(stillRenderer, parts, lines, mode, width, height, yaw, pitch, mode === "orbit" ? 0.86 : 1, parts);
  const pixels = new Uint8Array(width * height * 4);
  stillRenderer.readRenderTargetPixels(stillTarget, 0, 0, width, height, pixels);
  stillRenderer.setRenderTarget(null);
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return false;
  const image = context.createImageData(width, height);
  for (let y = 0; y < height; y += 1) {
    const source = (height - 1 - y) * width * 4;
    image.data.set(pixels.subarray(source, source + width * 4), y * width * 4);
  }
  context.putImageData(image, 0, 0);
  return true;
}
