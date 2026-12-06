import type { IsoMesh } from "../scan/isomesh";
import { MODULE_SIZE, groundPlaneY, type Vec3 } from "./contract";
import { IDENTITY_BASIS, rotateByBasis, type Mat3 } from "./tile-basis";

export type PlacedMesh = {
  id: string;
  mesh: IsoMesh;
  translate: Vec3;
  selected: boolean;
  spin?: number;
  mirror?: 0 | 1 | 2 | 3;
  /** Full local-to-world rotation. Applied before the optional yaw and mirror. */
  basis?: Mat3;
  kind?: 0 | 1;
  color?: [number, number, number];
  /** Development overlap debug. Production meshes leave this unset and stay opaque. */
  opacity?: number;
  /** World X of a clipping plane. Unset meshes are not clipped. */
  clipX?: number;
  /** Translucent volume that keeps its own color. Used by the habitable void. */
  volume?: boolean;
  /** Faint solid with a thin edge. Used while inspecting the habitable void. */
  quiet?: boolean;
  /** Opaque shaded solid, without the assembly wireframe. */
  plain?: boolean;
  /**
   * Style B void. Soft emissive gradient, terracotta below and teal above.
   * Style A leaves this unset and uses the plain shell.
   */
  glow?: boolean;
  /** Aggregation-canvas hybrid only. Teal at one end, orange at the other. */
  palette?: boolean;
  /** Placed-space 0–1 ramp. Palette uses this instead of the mesh bounds. */
  ramp?: { origin: Vec3; dir: Vec3 };
  /** Included in the frame, not drawn. Keeps a building stack from changing scale. */
  hold?: boolean;
};

/** Camera pull-back used by the placed-mesh view. Previews stay at this distance. */
export const CANVAS_EYE = 3.4;
/** Catalog and other placed views. The Aggregation Canvas uses MIN_CAMERA_DISTANCE. */
export const CANVAS_EYE_MIN = 2.05;
export const CANVAS_EYE_MAX = 8.4;
/** Closest Aggregation Canvas pull-back. About 35% of the previous 2.05 limit. */
export const MIN_CAMERA_DISTANCE = 0.72;
const NEAR_PLANE = 0.35;
const FAR_PLANE = 36;

const VERT = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
uniform float uYaw;
uniform float uPitch;
uniform float uAspect;
uniform float uFit;
uniform float uDistance;
uniform vec3 uTranslate;
uniform vec3 uCenter;
uniform mat3 uBasis;
uniform float uSpin;
uniform float uMirror;
uniform vec3 uRampOrigin;
uniform vec3 uRampDir;
out vec3 vNormal;
out vec3 vObjectN;
out vec3 vLocal;
out vec3 vBary;
out float vDepth;
out float vRamp;
void main() {
  int corner = gl_VertexID - (gl_VertexID / 3) * 3;
  vBary = corner == 0 ? vec3(1.0, 0.0, 0.0) : corner == 1 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
  float cy = cos(uYaw);
  float sy = sin(uYaw);
  float cp = cos(uPitch);
  float sp = sin(uPitch);
  vec3 spun = uBasis * aPos;
  if (uMirror > 0.5 && uMirror < 1.5) spun.x = -spun.x;
  if (uMirror > 1.5 && uMirror < 2.5) spun.y = -spun.y;
  if (uMirror > 2.5) spun.z = -spun.z;
  float cs = cos(uSpin);
  float sn = sin(uSpin);
  float rx = spun.x * cs + spun.z * sn;
  float rz = -spun.x * sn + spun.z * cs;
  vec3 p = vec3(rx, spun.y, rz) + uTranslate - uCenter;
  float x1 = p.x * cy + p.z * sy;
  float z1 = -p.x * sy + p.z * cy;
  float y2 = p.y * cp - z1 * sp;
  float z2 = p.y * sp + z1 * cp;
  vec3 n = uBasis * aNormal;
  if (uMirror > 0.5 && uMirror < 1.5) n.x = -n.x;
  if (uMirror > 1.5 && uMirror < 2.5) n.y = -n.y;
  if (uMirror > 2.5) n.z = -n.z;
  float nrx = n.x * cs + n.z * sn;
  float nrz = -n.x * sn + n.z * cs;
  n = vec3(nrx, n.y, nrz);
  vObjectN = n;
  vLocal = vec3(rx, spun.y, rz);
  vec3 placed = vec3(rx, spun.y, rz) + uTranslate;
  vRamp = dot(placed - uRampOrigin, uRampDir);
  float nx1 = n.x * cy + n.z * sy;
  float nz1 = -n.x * sy + n.z * cy;
  float ny2 = n.y * cp - nz1 * sp;
  float nz2 = n.y * sp + nz1 * cp;
  vNormal = vec3(nx1, ny2, nz2);
  vec3 view = vec3(x1 * uFit, y2 * uFit * uAspect, -z2 * uFit - uDistance);
  vDepth = -view.z;
  float near = uDistance < ${CANVAS_EYE_MIN} ? uDistance * ${(NEAR_PLANE / CANVAS_EYE_MIN).toFixed(8)} : ${NEAR_PLANE};
  float far = ${FAR_PLANE.toFixed(1)};
  float f = 1.55;
  gl_Position = vec4(
    view.x * f,
    view.y * f,
    (view.z * (far + near) + 2.0 * far * near) / (near - far),
    -view.z
  );
}`;

const FRAG = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vObjectN;
in vec3 vLocal;
in vec3 vBary;
in float vDepth;
in float vRamp;
uniform vec3 uColor;
uniform float uAlpha;
uniform float uPalette;
uniform float uStyle;
uniform float uTone;
uniform float uClip;
layout(location = 0) out vec4 oColor;
layout(location = 1) out vec4 oDepth;
void main() {
  if (vLocal.x > uClip) discard;
  vec3 n = normalize(vNormal);
  vec3 viewDir = vec3(0.0, 0.0, 1.0);
  float facing = dot(n, viewDir);
  if (facing < 0.0) n = -n;
  vec3 key = normalize(vec3(0.42, 0.74, 0.52));
  float lambert = clamp(dot(n, key), 0.0, 1.0);
  float shade = 0.46 + lambert * 0.62;
  float grazing = pow(1.0 - abs(facing), 1.7);
  vec3 green = vec3(0.058824, 0.450980, 0.466667);
  vec3 orange = vec3(0.780392, 0.494118, 0.372549);
  vec3 tint = mix(green, orange, clamp(vRamp, 0.0, 1.0));
  vec3 col = uPalette > 0.5 ? tint : uColor * shade * (1.0 - grazing * 0.35);
  if (uStyle > 5.5) {
    float height = clamp(vRamp, 0.0, 1.0);
    vec3 teal = vec3(0.058824, 0.450980, 0.466667);
    vec3 clay = vec3(0.780392, 0.494118, 0.372549);
    float warm = 1.0 - smoothstep(0.08, 0.82, height);
    vec3 hue = mix(teal, clay, warm);
    float alpha = mix(0.78, 0.9, warm) * uAlpha;
    vec3 emit = hue * 0.42;
    oColor = vec4(emit, clamp(alpha, 0.0, 0.92));
    oDepth = vec4(vDepth, 0.0, 0.0, 1.0);
    return;
  }
  if (uStyle > 4.5) {
    float shadeLit = 0.38 + lambert * 0.24;
    vec3 body = uColor * shadeLit;
    float crease = uTone > 0.5 ? 0.0 : (uAlpha > 0.999 ? smoothstep(0.5, 0.95, length(fwidth(n))) * 0.22 : 0.0);
    oColor = vec4(mix(body, vec3(0.96), crease), uAlpha);
    oDepth = vec4(vDepth, 0.0, 0.0, 1.0);
    return;
  }
  if (uStyle > 3.5) {
    float crease = smoothstep(0.12, 0.42, length(fwidth(n)));
    vec3 fill = vec3(0.62, 0.64, 0.66);
    vec3 line = vec3(0.84, 0.86, 0.88);
    oColor = vec4(mix(fill, line, crease), uAlpha);
    oDepth = vec4(vDepth, 0.0, 0.0, 1.0);
    return;
  }
  if (uStyle > 2.5) {
    float grazing = 1.0 - abs(facing);
    float glow = pow(grazing, 1.8);
    float along = clamp(vRamp, 0.0, 1.0);
    vec3 teal = vec3(0.058824, 0.450980, 0.466667);
    vec3 clay = vec3(0.780392, 0.494118, 0.372549);
    vec3 hue = mix(teal, clay, along);
    vec3 fill = hue * (0.82 + lambert * 0.28);
    float edgeAlpha = clamp(uAlpha * (0.9 + glow * 0.15), 0.0, 0.42);
    /** Soft fade toward the midspan; ends that meet the archetypes keep edgeAlpha. */
    float heart = 1.0 - abs(along * 2.0 - 1.0);
    float fade = smoothstep(0.0, 1.0, heart);
    fade = fade * fade * (3.0 - 2.0 * fade);
    float alpha = mix(edgeAlpha, edgeAlpha * 0.3, fade);
    oColor = vec4(fill + vec3(0.85, 0.98, 1.0) * glow * 0.18, alpha);
    oDepth = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  if (uStyle > 0.5) {
    float rim = pow(1.0 - abs(facing), 2.6);
    float bend = length(fwidth(n));
    float crease = uTone > 0.5 ? 0.0 : smoothstep(0.2, 0.46, bend) * (1.0 - smoothstep(0.46, 1.2, bend));
    float edgeDist = min(vBary.x, min(vBary.y, vBary.z));
    float fw = fwidth(edgeDist);
    float meshEdge = uTone > 0.5 ? 0.0 : (fw > 0.003 && fw < 0.055 ? (1.0 - smoothstep(fw * 0.15, fw * 0.7, edgeDist)) : 0.0);
    vec3 body;
    vec3 line;
    if (uStyle > 1.5) {
      float heart = 1.0 - abs(clamp(vRamp, 0.0, 1.0) * 2.0 - 1.0);
      vec3 hue = mix(vec3(0.55, 0.96, 0.98), vec3(0.98, 0.7, 0.54), clamp(vRamp, 0.0, 1.0));
      hue = mix(hue, vec3(1.0), heart * 0.84);
      body = hue;
      line = mix(hue, vec3(1.0), 0.4);
    } else {
      body = mix(uColor, vec3(1.0), 0.88);
      line = vec3(1.0);
    }
    float shell = facing < 0.0 ? 0.66 : 1.0;
    float alpha = (uTone > 0.5 ? 0.62 : 0.22) * shell * uAlpha;
    float rimGain = uTone > 0.5 ? 0.12 : 0.55;
    vec3 glow = line * (rim * rimGain + crease * 0.28 + meshEdge * 0.22);
    oColor = vec4(body * alpha + glow, alpha);
    oDepth = vec4(vDepth, 0.0, 0.0, 1.0);
    return;
  }
  oColor = vec4(col, uAlpha);
  oDepth = vec4(vDepth, 0.0, 0.0, 1.0);
}`;

const AO_VERT = `#version 300 es
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const AO_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uColor;
uniform sampler2D uDepth;
uniform vec2 uTexel;
uniform float uBloom;
in vec2 vUv;
out vec4 oColor;
void main() {
  vec3 col = texture(uColor, vUv).rgb;
  float z = texture(uDepth, vUv).r;
  float contour = 0.0;
  float support = 0.0;
  vec2 axes[4];
  axes[0] = vec2(1.0, 0.0);
  axes[1] = vec2(0.0, 1.0);
  axes[2] = vec2(0.7071, 0.7071);
  axes[3] = vec2(-0.7071, 0.7071);
  for (int i = 0; i < 4; i++) {
    vec2 stepUv = axes[i] * uTexel * 1.75;
    float left = texture(uDepth, vUv - stepUv).r;
    float right = texture(uDepth, vUv + stepUv).r;
    support += step(0.002, left) + step(0.002, right);
    float jump = abs(z - (left + right) * 0.5);
    float breakEdge = max(abs(step(0.002, z) - step(0.002, left)), abs(step(0.002, z) - step(0.002, right)));
    contour = max(contour, max(smoothstep(0.012, 0.045, jump), breakEdge));
  }
  contour *= step(3.0, support);
  vec3 bloom = vec3(0.0);
  for (int i = 0; i < 10; i++) {
    float a = float(i) * 0.62831853;
    bloom += texture(uColor, vUv + vec2(cos(a), sin(a)) * (9.0 + float(i) * 1.8) * uTexel).rgb;
  }
  float inside = step(0.002, z);
  float strength = max(col.r, max(col.g, col.b));
  vec3 hue = strength > 0.05 ? col / strength : vec3(0.95, 0.96, 0.95);
  vec3 lit = col + bloom * mix(0.16, 0.04, inside) * uBloom + hue * contour * 0.55 * uBloom;
  oColor = vec4(min(lit, vec3(1.0)), texture(uColor, vUv).a);
}`;

const SHADER_VERSION = 51;

const MESH_PRESENT_MARK = "hybrid-mesh-present";
const MESH_SOURCE_MARK = "hybrid-mesh-source";

const expandedMeshes = new WeakMap<IsoMesh, { positions: Float32Array; normals: Float32Array }>();

type KeptMesh = { position: WebGLBuffer; normal: WebGLBuffer; index: WebGLBuffer; ready: boolean };
const keptMeshes = new WeakMap<WebGL2RenderingContext, WeakMap<IsoMesh, KeptMesh>>();

function keptMesh(gl: WebGL2RenderingContext, mesh: IsoMesh): KeptMesh | null {
  let table = keptMeshes.get(gl);
  if (!table) {
    table = new WeakMap();
    keptMeshes.set(gl, table);
  }
  const existing = table.get(mesh);
  if (existing) return existing;
  const position = gl.createBuffer();
  const normal = gl.createBuffer();
  const index = gl.createBuffer();
  if (!position || !normal || !index) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, position);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, normal);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.normals, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
  const kept = { position, normal, index, ready: false };
  table.set(mesh, kept);
  return kept;
}

function expandMesh(mesh: IsoMesh) {
  const cached = expandedMeshes.get(mesh);
  if (cached) return cached;
  const count = mesh.indices.length;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    const source = mesh.indices[index] * 3;
    const target = index * 3;
    positions[target] = mesh.positions[source] ?? 0;
    positions[target + 1] = mesh.positions[source + 1] ?? 0;
    positions[target + 2] = mesh.positions[source + 2] ?? 0;
    normals[target] = mesh.normals[source] ?? 0;
    normals[target + 1] = mesh.normals[source + 1] ?? 1;
    normals[target + 2] = mesh.normals[source + 2] ?? 0;
  }
  const flat = { positions, normals };
  expandedMeshes.set(mesh, flat);
  return flat;
}

type Gpu = {
  gl: WebGL2RenderingContext;
  shaderVersion: number;
  transparent: boolean;
  program: WebGLProgram;
  aoProgram: WebGLProgram;
  position: WebGLBuffer;
  normal: WebGLBuffer;
  index: WebGLBuffer;
  quad: WebGLBuffer;
  fbo: WebGLFramebuffer;
  colorTex: WebGLTexture;
  depthTex: WebGLTexture;
  linearTex: WebGLTexture;
  uYaw: WebGLUniformLocation;
  uPitch: WebGLUniformLocation;
  uAspect: WebGLUniformLocation;
  uFit: WebGLUniformLocation;
  uDistance: WebGLUniformLocation;
  uTranslate: WebGLUniformLocation;
  uCenter: WebGLUniformLocation;
  uBasis: WebGLUniformLocation;
  uSpin: WebGLUniformLocation;
  uMirror: WebGLUniformLocation;
  uColor: WebGLUniformLocation;
  uAlpha: WebGLUniformLocation;
  uPalette: WebGLUniformLocation;
  uStyle: WebGLUniformLocation;
  uTone: WebGLUniformLocation;
  uRampOrigin: WebGLUniformLocation;
  uRampDir: WebGLUniformLocation;
  uClip: WebGLUniformLocation;
  uTexel: WebGLUniformLocation;
  uBloom: WebGLUniformLocation;
  width: number;
  height: number;
};

const cache = new WeakMap<HTMLCanvasElement, Gpu>();

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function link(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string) {
  const vert = compile(gl, gl.VERTEX_SHADER, vertSrc);
  const frag = compile(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vert || !frag) return null;
  const shader = gl.createProgram();
  if (!shader) return null;
  gl.attachShader(shader, vert);
  gl.attachShader(shader, frag);
  gl.linkProgram(shader);
  if (!gl.getProgramParameter(shader, gl.LINK_STATUS)) return null;
  return shader;
}

function tex(gl: WebGL2RenderingContext, internal: number, format: number, type: number) {
  const texture = gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, 4, 4, 0, format, type, null);
  return texture;
}

function setup(canvas: HTMLCanvasElement, transparent = false): Gpu | null {
  const existing = cache.get(canvas);
  if (existing && existing.shaderVersion === SHADER_VERSION && existing.transparent === transparent && !existing.gl.isContextLost()) return existing;
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: transparent, premultipliedAlpha: !transparent, depth: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  gl.getExtension("EXT_color_buffer_float");
  const meshProgram = link(gl, VERT, FRAG);
  const aoProgram = link(gl, AO_VERT, AO_FRAG);
  if (!meshProgram || !aoProgram) return null;
  const position = gl.createBuffer();
  const normal = gl.createBuffer();
  const index = gl.createBuffer();
  const quad = gl.createBuffer();
  const fbo = gl.createFramebuffer();
  const colorTex = tex(gl, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  const linearTex = tex(gl, gl.R32F, gl.RED, gl.FLOAT);
  const depthTex = tex(gl, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT);
  const uYaw = gl.getUniformLocation(meshProgram, "uYaw");
  const uPitch = gl.getUniformLocation(meshProgram, "uPitch");
  const uAspect = gl.getUniformLocation(meshProgram, "uAspect");
  const uFit = gl.getUniformLocation(meshProgram, "uFit");
  const uDistance = gl.getUniformLocation(meshProgram, "uDistance");
  const uTranslate = gl.getUniformLocation(meshProgram, "uTranslate");
  const uCenter = gl.getUniformLocation(meshProgram, "uCenter");
  const uBasis = gl.getUniformLocation(meshProgram, "uBasis");
  const uSpin = gl.getUniformLocation(meshProgram, "uSpin");
  const uMirror = gl.getUniformLocation(meshProgram, "uMirror");
  const uColor = gl.getUniformLocation(meshProgram, "uColor");
  const uAlpha = gl.getUniformLocation(meshProgram, "uAlpha");
  const uPalette = gl.getUniformLocation(meshProgram, "uPalette");
  const uStyle = gl.getUniformLocation(meshProgram, "uStyle");
  const uTone = gl.getUniformLocation(meshProgram, "uTone");
  const uRampOrigin = gl.getUniformLocation(meshProgram, "uRampOrigin");
  const uRampDir = gl.getUniformLocation(meshProgram, "uRampDir");
  const uClip = gl.getUniformLocation(meshProgram, "uClip");
  const uTexel = gl.getUniformLocation(aoProgram, "uTexel");
  const uBloom = gl.getUniformLocation(aoProgram, "uBloom");
  if (!position || !normal || !index || !quad || !fbo || !colorTex || !linearTex || !depthTex) return null;
  if (!uYaw || !uPitch || !uAspect || !uFit || !uDistance || !uTranslate || !uCenter || !uBasis || !uSpin || !uMirror || !uColor || !uAlpha || !uPalette || !uStyle || !uTone || !uRampOrigin || !uRampDir || !uClip || !uTexel || !uBloom) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, linearTex, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const gpu: Gpu = {
    gl,
    shaderVersion: SHADER_VERSION,
    transparent,
    program: meshProgram,
    aoProgram,
    position,
    normal,
    index,
    quad,
    fbo,
    colorTex,
    depthTex,
    linearTex,
    uYaw,
    uPitch,
    uAspect,
    uFit,
    uDistance,
    uTranslate,
    uCenter,
    uBasis,
    uSpin,
    uMirror,
    uColor,
    uAlpha,
    uPalette,
    uStyle,
    uTone,
    uRampOrigin,
    uRampDir,
    uClip,
    uTexel,
    uBloom,
    width: 0,
    height: 0,
  };
  cache.set(canvas, gpu);
  return gpu;
}

function resize(gpu: Gpu, width: number, height: number) {
  if (gpu.width === width && gpu.height === height) return;
  const { gl } = gpu;
  gl.bindTexture(gl.TEXTURE_2D, gpu.colorTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindTexture(gl.TEXTURE_2D, gpu.linearTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, width, height, 0, gl.RED, gl.FLOAT, null);
  gl.bindTexture(gl.TEXTURE_2D, gpu.depthTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, width, height, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
  gpu.width = width;
  gpu.height = height;
}

const GRID_CELL = MODULE_SIZE / 4;
const GRID_COLOR: [number, number, number] = [0.3, 0.3, 0.28];
const AXIS_COLOR: [number, number, number] = [0.46, 0.45, 0.42];

export function placementFit(span: number, aspect: number) {
  const compensated = Math.max(1, aspect * 0.35);
  // The projection multiplies vertical world units by the full aspect. A wide classroom
  // canvas was clipping the assembly down to a couple of cell-shaped slices.
  const vertical = aspect > 2 ? aspect / compensated : 1;
  return Math.min(1.05, 1.35 / Math.max(1, span * 0.42 * compensated * vertical));
}

/** Fit one preview mesh inside the frame. The scene fit used by the aggregation canvas is unchanged. */
function containedFit(instances: readonly PlacedMesh[], aspect: number) {
  let radius = 0;
  for (const instance of instances) {
    const positions = instance.mesh.positions;
    for (let index = 0; index < positions.length; index += 3) {
      const extent = Math.hypot(positions[index], positions[index + 1], positions[index + 2]);
      if (extent > radius) radius = extent;
    }
  }
  if (radius < 1e-4) radius = 0.5;
  const focal = 1.55;
  const depth = 3.4;
  const limit = 0.82;
  const fitX = (limit * depth) / (radius * (focal + limit));
  return Math.min(fitX, fitX / Math.max(0.2, aspect));
}

/** World bounds of placed meshes. The camera uses this. The meshes are not resized. */
export function placedAssemblyBounds(instances: readonly PlacedMesh[]) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let found = false;
  for (const instance of instances) {
    if (instance.id.startsWith("guide:") || instance.mesh.triangles < 1) continue;
    const positions = instance.mesh.positions;
    for (let index = 0; index < positions.length; index += 3) {
      const point = placeVertex(instance, positions[index], positions[index + 1], positions[index + 2]);
      found = true;
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.z < minZ) minZ = point.z;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
      if (point.z > maxZ) maxZ = point.z;
    }
  }
  if (!found) return { center: { x: 0, y: 0, z: 0 }, span: 1, height: 1, min: null, max: null };
  return {
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    span: Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1),
    height: Math.max(maxY - minY, 1),
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
  };
}

export function placementCenter(instances: readonly PlacedMesh[]): Vec3 {
  if (!instances.length) return { x: 0, y: 0, z: 0 };
  const sum = instances.reduce(
    (acc, item) => ({
      x: acc.x + item.translate.x,
      y: acc.y + item.translate.y,
      z: acc.z + item.translate.z,
    }),
    { x: 0, y: 0, z: 0 },
  );
  return { x: sum.x / instances.length, y: sum.y / instances.length, z: sum.z / instances.length };
}

/** Screen position of an instance origin, in canvas pixels. Matches the placed-mesh shader. */
export function projectPlacement(
  point: Vec3,
  center: Vec3,
  yaw: number,
  pitch: number,
  fit: number,
  width: number,
  height: number,
  eye = CANVAS_EYE,
) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const p = { x: point.x - center.x, y: point.y - center.y, z: point.z - center.z };
  const x1 = p.x * cy + p.z * sy;
  const z1 = -p.x * sy + p.z * cy;
  const y2 = p.y * cp - z1 * sp;
  const z2 = p.y * sp + z1 * cp;
  const aspect = width / Math.max(1, height);
  const viewZ = -z2 * fit - eye;
  const f = 1.55;
  const clipX = x1 * fit * f;
  const clipY = y2 * fit * aspect * f;
  const clipW = -viewZ;
  return {
    x: (clipX / clipW * 0.5 + 0.5) * width,
    y: (-clipY / clipW * 0.5 + 0.5) * height,
  };
}

const VIEW_FOCAL = 1.55;

function rotatedToWorld(x1: number, y2: number, z2: number, yaw: number, pitch: number): Vec3 {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const py = y2 * cp + z2 * sp;
  const z1 = -y2 * sp + z2 * cp;
  return {
    x: x1 * cy - z1 * sy,
    y: py,
    z: x1 * sy + z1 * cy,
  };
}

/** Ray through a canvas pixel. Matches the placed-mesh projection. */
export function placementCameraRay(
  x: number,
  y: number,
  width: number,
  height: number,
  center: Vec3,
  yaw: number,
  pitch: number,
  fit: number,
  eye = CANVAS_EYE,
) {
  const aspect = width / Math.max(1, height);
  const ndcX = (x / Math.max(1, width)) * 2 - 1;
  const ndcY = 1 - (y / Math.max(1, height)) * 2;
  const originOffset = rotatedToWorld(0, 0, -eye / fit, yaw, pitch);
  const direction = rotatedToWorld(ndcX / (fit * VIEW_FOCAL), ndcY / (fit * aspect * VIEW_FOCAL), 1 / fit, yaw, pitch);
  const length = Math.hypot(direction.x, direction.y, direction.z) || 1;
  return {
    origin: { x: center.x + originOffset.x, y: center.y + originOffset.y, z: center.z + originOffset.z },
    direction: { x: direction.x / length, y: direction.y / length, z: direction.z / length },
  };
}

function placeVertex(instance: PlacedMesh, x: number, y: number, z: number): Vec3 {
  let placed = rotateByBasis(instance.basis ?? IDENTITY_BASIS, { x, y, z });
  const mirror = instance.mirror ?? 0;
  if (mirror === 1) placed = { ...placed, x: -placed.x };
  if (mirror === 2) placed = { ...placed, y: -placed.y };
  if (mirror === 3) placed = { ...placed, z: -placed.z };
  const spin = instance.spin ?? 0;
  const cs = Math.cos(spin);
  const sn = Math.sin(spin);
  return {
    x: placed.x * cs + placed.z * sn + instance.translate.x,
    y: placed.y + instance.translate.y,
    z: -placed.x * sn + placed.z * cs + instance.translate.z,
  };
}

function nearestMeshHit(
  instances: readonly PlacedMesh[],
  origin: Vec3,
  direction: Vec3,
) {
  let best = Number.POSITIVE_INFINITY;
  for (const instance of instances) {
    if (instance.id.startsWith("guide:") || instance.mesh.triangles < 1) continue;
    const positions = instance.mesh.positions;
    const world = new Float32Array(positions.length);
    for (let index = 0; index < positions.length; index += 3) {
      const point = placeVertex(instance, positions[index], positions[index + 1], positions[index + 2]);
      world[index] = point.x;
      world[index + 1] = point.y;
      world[index + 2] = point.z;
    }
    const indices = instance.mesh.indices;
    for (let index = 0; index < indices.length; index += 3) {
      const hit = rayTriangle(origin, direction, world, indices[index] * 3, indices[index + 1] * 3, indices[index + 2] * 3);
      if (hit != null && hit < best) best = hit;
    }
  }
  return Number.isFinite(best) ? best : null;
}

function rayTriangle(origin: Vec3, direction: Vec3, positions: Float32Array, a: number, b: number, c: number) {
  const ax = positions[a];
  const ay = positions[a + 1];
  const az = positions[a + 2];
  const abx = positions[b] - ax;
  const aby = positions[b + 1] - ay;
  const abz = positions[b + 2] - az;
  const acx = positions[c] - ax;
  const acy = positions[c + 1] - ay;
  const acz = positions[c + 2] - az;
  const px = direction.y * acz - direction.z * acy;
  const py = direction.z * acx - direction.x * acz;
  const pz = direction.x * acy - direction.y * acx;
  const det = abx * px + aby * py + abz * pz;
  if (Math.abs(det) < 1e-8) return null;
  const inverse = 1 / det;
  const sx = origin.x - ax;
  const sy = origin.y - ay;
  const sz = origin.z - az;
  const u = (sx * px + sy * py + sz * pz) * inverse;
  if (u < 0 || u > 1) return null;
  const qx = sy * abz - sz * aby;
  const qy = sz * abx - sx * abz;
  const qz = sx * aby - sy * abx;
  const v = (direction.x * qx + direction.y * qy + direction.z * qz) * inverse;
  if (v < 0 || u + v > 1) return null;
  const t = (acx * qx + acy * qy + acz * qz) * inverse;
  return t > 1e-4 ? t : null;
}

/**
 * World point under the cursor: nearest visible assembly surface, otherwise the
 * registration ground, otherwise the current orbit target.
 */
/** Nearest triangle under the cursor, in world space. Misses stay empty. */
export function placementSurfaceHit(
  instances: readonly PlacedMesh[],
  x: number,
  y: number,
  width: number,
  height: number,
  center: Vec3,
  yaw: number,
  pitch: number,
  fit: number,
  eye = CANVAS_EYE,
): Vec3 | null {
  const ray = placementCameraRay(x, y, width, height, center, yaw, pitch, fit, eye);
  const meshDistance = nearestMeshHit(instances, ray.origin, ray.direction);
  return meshDistance == null ? null : pointAlong(ray.origin, ray.direction, meshDistance);
}

export function cursorZoomPoint(
  instances: readonly PlacedMesh[],
  x: number,
  y: number,
  width: number,
  height: number,
  center: Vec3,
  yaw: number,
  pitch: number,
  fit: number,
  eye = CANVAS_EYE,
): { point: Vec3; source: "mesh" | "ground" | "target" } {
  const ray = placementCameraRay(x, y, width, height, center, yaw, pitch, fit, eye);
  const meshDistance = nearestMeshHit(instances, ray.origin, ray.direction);
  if (meshDistance != null) {
    return { point: pointAlong(ray.origin, ray.direction, meshDistance), source: "mesh" };
  }
  const groundDistance = ray.direction.y < -1e-4 || ray.direction.y > 1e-4
    ? (groundPlaneY() - ray.origin.y) / ray.direction.y
    : null;
  if (groundDistance != null && groundDistance > 1e-4 && groundDistance < 48) {
    return { point: pointAlong(ray.origin, ray.direction, groundDistance), source: "ground" };
  }
  return { point: center, source: "target" };
}

function pointAlong(origin: Vec3, direction: Vec3, distance: number): Vec3 {
  return {
    x: origin.x + direction.x * distance,
    y: origin.y + direction.y * distance,
    z: origin.z + direction.z * distance,
  };
}

function verticalRamp(mesh: IsoMesh, translate: Vec3) {
  let minY = Infinity;
  let maxY = -Infinity;
  const positions = mesh.positions;
  for (let index = 1; index < positions.length; index += 3) {
    minY = Math.min(minY, positions[index]);
    maxY = Math.max(maxY, positions[index]);
  }
  const span = Math.max(maxY - minY, 1e-4);
  return {
    origin: { x: translate.x, y: minY + translate.y, z: translate.z },
    dir: { x: 0, y: 1 / span, z: 0 },
  };
}

function meshRamp(mesh: IsoMesh, translate: Vec3) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const positions = mesh.positions;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  const span = Math.max(spanX, spanY, spanZ, 1e-6);
  return {
    origin: { x: minX + translate.x, y: minY + translate.y, z: minZ + translate.z },
    dir: {
      x: spanX >= spanY && spanX >= spanZ ? 1 / span : 0,
      y: spanY > spanX && spanY >= spanZ ? 1 / span : 0,
      z: spanZ > spanX && spanZ > spanY ? 1 / span : 0,
    },
  };
}

/** Largest view that keeps every vertex inside the frame. */
function frameFit(instances: readonly PlacedMesh[], aspect: number, eye: number, locked?: { yaw: number; pitch: number }) {
  const focal = 1.55;
  const limit = 0.99;
  const points: Vec3[] = [];
  for (const instance of instances) {
    const positions = instance.mesh.positions;
    for (let index = 0; index < positions.length; index += 3) {
      points.push(placeVertex(instance, positions[index], positions[index + 1], positions[index + 2]));
    }
  }
  if (points.length === 0) return { fit: 1, center: { x: 0, y: 0, z: 0 }, yaw: locked?.yaw ?? 0.42, pitch: locked?.pitch ?? 0.14 };
  let best = { fit: 0, center: { x: 0, y: 0, z: 0 }, yaw: locked?.yaw ?? 0.42, pitch: locked?.pitch ?? 0.14, cover: -1 };
  const yawStart = locked ? locked.yaw : 0;
  const yawStop = locked ? locked.yaw : Math.PI - 0.001;
  const pitchStart = locked ? locked.pitch : -0.5;
  const pitchStop = locked ? locked.pitch : 0.7;
  for (let yaw = yawStart; yaw <= yawStop + 1e-6; yaw += locked ? 1 : 0.22) {
    for (let pitch = pitchStart; pitch <= pitchStop + 1e-6; pitch += locked ? 1 : 0.16) {
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      let center = points.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y, z: sum.z + point.z }), { x: 0, y: 0, z: 0 });
      center = { x: center.x / points.length, y: center.y / points.length, z: center.z / points.length };
      let fit = 0.02;
      let cover = 0;
      for (let pass = 0; pass < 6; pass += 1) {
        const samples = points.map((point) => {
          const x = point.x - center.x;
          const y = point.y - center.y;
          const z = point.z - center.z;
          const x1 = x * cy + z * sy;
          const z1 = -x * sy + z * cy;
          return { x1, y2: y * cp - z1 * sp, z2: y * sp + z1 * cp };
        });
        const inside = (scale: number) => samples.every((sample) => {
          const depth = sample.z2 * scale + eye;
          return depth > 0.05
            && Math.abs(sample.x1 * scale * focal) <= limit * depth
            && Math.abs(sample.y2 * scale * aspect * focal) <= limit * depth;
        });
        let low = 0.02;
        let high = 0.02;
        for (let step = 0; step < 24 && inside(high); step += 1) {
          low = high;
          high *= 1.5;
        }
        for (let step = 0; step < 16; step += 1) {
          const mid = (low + high) * 0.5;
          if (inside(mid)) low = mid;
          else high = mid;
        }
        fit = low;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const sample of samples) {
          const depth = sample.z2 * fit + eye;
          minX = Math.min(minX, sample.x1 * fit * focal / depth);
          maxX = Math.max(maxX, sample.x1 * fit * focal / depth);
          minY = Math.min(minY, sample.y2 * fit * aspect * focal / depth);
          maxY = Math.max(maxY, sample.y2 * fit * aspect * focal / depth);
        }
        cover = (maxX - minX) * (maxY - minY);
        const midX = (minX + maxX) / 2;
        const midY = (minY + maxY) / 2;
        if (Math.abs(midX) < 0.015 && Math.abs(midY) < 0.015) break;
        const shift = rotatedToWorld(midX * eye / (fit * focal), midY * eye / (fit * aspect * focal), 0, yaw, pitch);
        center = { x: center.x + shift.x, y: center.y + shift.y, z: center.z + shift.z };
      }
      if (cover > best.cover) best = { fit, center, yaw, pitch, cover };
    }
  }
  return best;
}

export function drawPlacedMeshes(
  canvas: HTMLCanvasElement,
  instances: readonly PlacedMesh[],
  yaw: number,
  pitch: number,
  span: number,
  contain = false,
  eye = CANVAS_EYE,
  ground = false,
  fitScale = 1,
  lookAt?: Vec3,
  fill = false,
  steer = false,
  fitOverride?: number,
  pixelScale = 1,
  maxPixels = 0,
  clear: readonly [number, number, number, number] = [0, 0, 0, 1],
  tone: "default" | "hybrid" = "default",
) {
  const parent = canvas.parentElement;
  if (!parent) return null;
  const dpr = (window.devicePixelRatio || 1) * Math.max(1, pixelScale);
  const thumbHost = canvas.closest(".final-clusters-thumb");
  const printOrbit = Boolean(canvas.closest(".print-orbit"));
  let width = Math.max(1, Math.floor(parent.clientWidth));
  let height = Math.max(1, Math.floor(parent.clientHeight));
  if (thumbHost) {
    width = Math.min(width, 440);
    height = Math.min(height, 260);
  }
  const rawW = Math.floor(width * dpr);
  const rawH = Math.floor(height * dpr);
  // 4096-wide buffers composite as black inside the scaled classroom wall.
  // Print viewers stay under that even when the window is large; CSS scales the bitmap.
  const limit = printOrbit ? 720 : maxPixels > 0 ? Math.min(2048, maxPixels) : 2048;
  const cap = Math.min(1, limit / Math.max(rawW, rawH, 1));
  const pixelsW = Math.max(1, Math.floor(rawW * cap));
  const pixelsH = Math.max(1, Math.floor(rawH * cap));
  if (canvas.width !== pixelsW || canvas.height !== pixelsH) {
    canvas.width = pixelsW;
    canvas.height = pixelsH;
  }
  const stageCanvas = canvas.classList.contains("hybrid-stage-canvas");
  if (printOrbit) {
    // inset:0 would stretch this canvas to the card, and Chrome then drops the picture.
    canvas.style.position = "absolute";
    canvas.style.inset = "auto";
    canvas.style.top = "0";
    canvas.style.left = "0";
    canvas.style.width = "640px";
    canvas.style.height = "480px";
  } else if (stageCanvas) {
    canvas.style.position = "absolute";
    canvas.style.inset = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
  } else {
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }
  const gpu = setup(canvas, clear[3] < 1);
  if (!gpu) return null;
  const { gl } = gpu;
  resize(gpu, pixelsW, pixelsH);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.fbo);
  gl.viewport(0, 0, pixelsW, pixelsH);
  gl.clearColor(clear[0], clear[1], clear[2], clear[3]);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.depthMask(true);
  gl.disable(gl.CULL_FACE);
  const aspect = width / Math.max(1, height);
  const framed = fill ? frameFit(instances, aspect, eye, steer ? { yaw, pitch } : undefined) : null;
  const center = framed?.center ?? lookAt ?? placementCenter(instances);
  const fit = (fitOverride ?? (framed?.fit ?? (contain ? containedFit(instances, aspect) : placementFit(span, aspect)))) * fitScale * (printOrbit ? 0.62 : 1);
  const viewYaw = framed?.yaw ?? yaw;
  const viewPitch = framed?.pitch ?? pitch;
  gl.useProgram(gpu.program);
  gl.uniform1f(gpu.uClip, 1e9);
  gl.uniform1f(gpu.uYaw, viewYaw);
  gl.uniform1f(gpu.uPitch, viewPitch);
  gl.uniform1f(gpu.uAspect, aspect);
  gl.uniform1f(gpu.uFit, fit);
  gl.uniform1f(gpu.uDistance, eye);
  gl.uniform3f(gpu.uCenter, center.x, center.y, center.z);
  if (ground) drawGroundGrid(gpu, instances);
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  const drawInstance = (instance: PlacedMesh) => {
    if (instance.hold || instance.mesh.triangles < 1) return;
    const opacity = instance.opacity ?? 1;
    if (opacity < 0.012) return;
    if (opacity < 1) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
    } else {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
    gl.uniform1f(gpu.uAlpha, opacity);
    gl.uniform1f(gpu.uClip, instance.clipX ?? 1e9);
    const kept = instance.id.startsWith("guide:") ? null : keptMesh(gl, instance.mesh);
    gl.bindBuffer(gl.ARRAY_BUFFER, kept?.position ?? gpu.position);
    if (!kept) gl.bufferData(gl.ARRAY_BUFFER, instance.mesh.positions, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, kept?.normal ?? gpu.normal);
    if (!kept) gl.bufferData(gl.ARRAY_BUFFER, instance.mesh.normals, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, kept?.index ?? gpu.index);
    if (!kept) gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, instance.mesh.indices, gl.DYNAMIC_DRAW);
    gl.uniform3f(gpu.uTranslate, instance.translate.x, instance.translate.y, instance.translate.z);
    gl.uniformMatrix3fv(gpu.uBasis, false, new Float32Array(instance.basis ?? IDENTITY_BASIS));
    gl.uniform1f(gpu.uSpin, instance.spin ?? 0);
    gl.uniform1f(gpu.uMirror, instance.mirror ?? 0);
    const color = instance.color ?? [1.0, 1.0, 1.0];
    gl.uniform3f(gpu.uColor, color[0], color[1], color[2]);
    gl.uniform1f(gpu.uPalette, instance.palette ? 1 : 0);
    const ghost = !instance.volume && !instance.quiet && !instance.plain && !instance.id.startsWith("guide:");
    gl.uniform1f(gpu.uStyle, instance.glow ? 6 : instance.plain ? 5 : instance.quiet ? 4 : instance.volume ? 3 : instance.palette ? 2 : ghost ? 1 : 0);
    gl.uniform1f(gpu.uTone, tone === "hybrid" ? 1 : 0);
    const ramp = instance.ramp
      ? instance.ramp
      : instance.glow
        ? verticalRamp(instance.mesh, instance.translate)
        : instance.palette || instance.volume
          ? meshRamp(instance.mesh, instance.translate)
          : null;
    gl.uniform3f(gpu.uRampOrigin, ramp?.origin.x ?? 0, ramp?.origin.y ?? 0, ramp?.origin.z ?? 0);
    gl.uniform3f(gpu.uRampDir, ramp?.dir.x ?? 0, ramp?.dir.y ?? 0, ramp?.dir.z ?? 0);
    if (ghost) {
      const flat = expandMesh(instance.mesh);
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.position);
      gl.bufferData(gl.ARRAY_BUFFER, flat.positions, gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.normal);
      gl.bufferData(gl.ARRAY_BUFFER, flat.normals, gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      if (tone === "hybrid") {
        gl.cullFace(gl.FRONT);
        gl.drawArrays(gl.TRIANGLES, 0, flat.positions.length / 3);
        gl.cullFace(gl.BACK);
        gl.drawArrays(gl.TRIANGLES, 0, flat.positions.length / 3);
      } else {
        gl.cullFace(gl.FRONT);
        gl.drawArrays(gl.TRIANGLES, 0, flat.positions.length / 3);
      }
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      return;
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, kept?.index ?? gpu.index);
    if (!kept) gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, instance.mesh.indices, gl.DYNAMIC_DRAW);
    gl.drawElements(gl.TRIANGLES, instance.mesh.indices.length, gl.UNSIGNED_INT, 0);
  };
  gl.depthMask(true);
  gl.depthFunc(gl.LEQUAL);
  for (const instance of instances) {
    if (instance.volume) drawInstance(instance);
  }
  gl.disable(gl.BLEND);
  for (const instance of instances) {
    if ((instance.opacity ?? 1) >= 1 && !instance.volume && !instance.glow) drawInstance(instance);
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.disable(gl.CULL_FACE);
  for (const instance of instances) {
    if (instance.glow) drawInstance(instance);
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  for (const instance of instances) {
    if (!(instance.plain && !instance.volume && (instance.opacity ?? 1) < 1)) continue;
    const shell = instance.id === "habitable-void" || instance.id === "void-pockets";
    if (shell) gl.enable(gl.CULL_FACE);
    else gl.disable(gl.CULL_FACE);
    drawInstance(instance);
  }
  gl.disable(gl.CULL_FACE);
  gl.depthMask(true);
  for (const instance of instances) {
    if ((instance.opacity ?? 1) < 1 && instance.palette) drawInstance(instance);
  }
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.POLYGON_OFFSET_FILL);
  for (const instance of instances) {
    if ((instance.opacity ?? 1) < 1 && !instance.palette && instance.id.startsWith("guide:")) {
      gl.polygonOffset(-1, -1);
      drawInstance(instance);
    }
  }
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.depthMask(true);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.disable(gl.DEPTH_TEST);
  gl.depthMask(false);
  for (const instance of instances) {
    if (instance.quiet) drawInstance(instance);
  }
  gl.disable(gl.DEPTH_TEST);
  for (const instance of instances) {
    if ((instance.opacity ?? 1) < 1 && !instance.palette && !instance.volume && !instance.quiet && !instance.plain && !instance.id.startsWith("guide:")) drawInstance(instance);
  }
  gl.enable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  gl.depthMask(true);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.disable(gl.DEPTH_TEST);
  gl.useProgram(gpu.aoProgram);
  gl.bindBuffer(gl.ARRAY_BUFFER, gpu.quad);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, gpu.colorTex);
  gl.uniform1i(gl.getUniformLocation(gpu.aoProgram, "uColor"), 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, gpu.linearTex);
  gl.uniform1i(gl.getUniformLocation(gpu.aoProgram, "uDepth"), 1);
  gl.uniform2f(gpu.uTexel, 1 / pixelsW, 1 / pixelsH);
  gl.uniform1f(gpu.uBloom, tone === "hybrid" ? 0.22 : 1);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const hasSolid = instances.some(
    (instance) => !instance.hold && !instance.id.startsWith("guide:") && (instance.opacity ?? 1) > 0.05,
  );
  if (meshChromePresentationRequired(canvas) && hasSolid) syncChromeMeshPresenter(canvas);
  else detachLegacyMeshPresenters(canvas);
  return { fit, center, width, height, yaw: viewYaw, pitch: viewPitch };
}

/**
 * Chrome composites live WebGL as black on the scaled classroom sheet.
 * Only Hybrid routes in presentation mode opt in — not Site, Clustering, or Method.
 */
function meshChromePresentationRequired(canvas: HTMLCanvasElement): boolean {
  if (typeof document === "undefined" || typeof location === "undefined") return false;
  // Chrome leaves the live WebGL canvas black. The print page is outside the lab sheet.
  if (canvas.closest(".print-orbit")) return true;
  // The website classroom sheet is CSS-scaled. Chrome composites WebGL inside that scale as black.
  if (canvas.closest("[data-part='hybrid-catalog']")) return true;
  if (!document.querySelector("[data-view-mode='presentation']")) return false;
  if (!location.pathname.includes("/lab/hybrid")) return false;
  const next = canvas.nextElementSibling;
  if (next instanceof HTMLCanvasElement && next.dataset.methodPresent === "1") return false;
  if (canvas.classList.contains("hybrid-stage-canvas")) return true;
  // Catalog grid thumbs freeze to a JPEG in FinalClusterThumb; live presenter skipped.
  // SOM facts + process row previews are hybrid-preview-canvas hosts outside .hybrid-stage.
  if (
    canvas.classList.contains("hybrid-preview-canvas")
    && canvas.closest(".hybrid-stage, .hybrid-preview, .hybrid-som-facts-preview, .hybrid-process-preview, .hybrid-process-evolution, .hybrid-morph-stage, .hybrid-som-isolate-stage, .hybrid-story-view")
  ) {
    return true;
  }
  return false;
}

function frameLuma(pixels: Uint8Array) {
  let luma = 0;
  const stride = Math.max(16, Math.floor(pixels.length / 4 / 4000)) * 4;
  for (let index = 0; index < pixels.length; index += stride) {
    luma = Math.max(luma, pixels[index] + pixels[index + 1] + pixels[index + 2]);
  }
  return luma;
}

/** Read the GL buffer. Chrome's composited WebGL canvas is black once the card is large, and so is toDataURL of that canvas. */
function presentPrintOrbit(canvas: HTMLCanvasElement) {
  const gpu = cache.get(canvas);
  if (!gpu || gpu.width < 2 || gpu.height < 2) return;
  const { gl } = gpu;
  const w = gpu.width;
  const h = gpu.height;
  const fromFbo = new Uint8Array(w * h * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.fbo);
  gl.readBuffer(gl.COLOR_ATTACHMENT0);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, fromFbo);
  const fromScreen = new Uint8Array(w * h * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, fromScreen);
  const fboLuma = frameLuma(fromFbo);
  const screenLuma = frameLuma(fromScreen);
  if (fboLuma < 8 && screenLuma < 8) {
    const blank = canvas.nextElementSibling;
    if (blank instanceof HTMLImageElement && blank.dataset.meshPresent === "1") blank.remove();
    canvas.style.opacity = "0";
    return;
  }
  const pixels = screenLuma > fboLuma ? fromScreen : fromFbo;
  const copy = document.createElement("canvas");
  copy.width = w;
  copy.height = h;
  const context = copy.getContext("2d");
  if (!context) return;
  const imageData = context.createImageData(w, h);
  const row = w * 4;
  for (let y = 0; y < h; y++) {
    imageData.data.set(pixels.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  }
  context.putImageData(imageData, 0, 0);
  const next = canvas.nextElementSibling;
  if (next instanceof HTMLCanvasElement && next.dataset.meshPresent === "1") next.remove();
  let image: HTMLImageElement | null = canvas.nextElementSibling instanceof HTMLImageElement ? canvas.nextElementSibling : null;
  if (!image || image.dataset.meshPresent !== "1") {
    image = document.createElement("img");
    image.dataset.meshPresent = "1";
    image.alt = "";
    canvas.insertAdjacentElement("afterend", image);
  }
  image.src = copy.toDataURL("image/jpeg", 0.85);
  image.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;z-index:1;pointer-events:none;display:block;";
  canvas.style.opacity = "0";
  canvas.style.pointerEvents = "none";
}

/** 1:1 2D copy above the hidden WebGL layer. Aggregation keeps pointer events on the source. */
function syncChromeMeshPresenter(canvas: HTMLCanvasElement) {
  const parent = canvas.parentElement;
  if (!parent || canvas.width < 2 || canvas.height < 2) return;
  if (canvas.closest(".print-orbit") || canvas.closest("[data-part='hybrid-catalog']")) {
    presentPrintOrbit(canvas);
    return;
  }
  let presenter: HTMLCanvasElement | null = canvas.nextElementSibling instanceof HTMLCanvasElement ? canvas.nextElementSibling : null;
  if (!presenter || presenter.dataset.meshPresent !== "1") {
    presenter = document.createElement("canvas");
    presenter.dataset.meshPresent = "1";
    presenter.className = MESH_PRESENT_MARK;
    canvas.insertAdjacentElement("afterend", presenter);
  }
  if (presenter.width !== canvas.width || presenter.height !== canvas.height) {
    presenter.width = canvas.width;
    presenter.height = canvas.height;
  }
  const context = presenter.getContext("2d");
  if (!context) return;
  context.drawImage(canvas, 0, 0);
  const printOrbit = Boolean(canvas.closest(".print-orbit"));
  const interactive = canvas.classList.contains("hybrid-stage-canvas");
  if (printOrbit) {
    // Keep the WebGL element small. Chrome drops the picture once that element is large,
    // and a copy of the dropped picture is black too. The 2D canvas is what fills the card.
    canvas.style.position = "absolute";
    canvas.style.width = "640px";
    canvas.style.height = "480px";
    canvas.style.pointerEvents = "none";
    presenter.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:1;pointer-events:none;display:block;";
  } else if (interactive) {
    presenter.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:1;pointer-events:none;display:block;";
    canvas.style.position = "absolute";
    canvas.style.inset = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.zIndex = "2";
    canvas.style.pointerEvents = "auto";
  } else {
    presenter.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:1;pointer-events:none;display:block;";
    canvas.style.pointerEvents = "none";
  }
  canvas.classList.add(MESH_SOURCE_MARK);
  canvas.style.opacity = "0";
}

/** Remove shared presenter siblings when leaving presentation or non-hybrid routes. */
function detachLegacyMeshPresenters(canvas: HTMLCanvasElement) {
  const next = canvas.nextElementSibling;
  if (next instanceof HTMLCanvasElement && next.dataset.meshPresent === "1") next.remove();
  canvas.classList.remove(MESH_SOURCE_MARK);
  if (canvas.style.opacity === "0") canvas.style.opacity = "";
  if (canvas.classList.contains("hybrid-stage-canvas")) {
    canvas.style.pointerEvents = "";
    if (canvas.style.zIndex === "2") canvas.style.zIndex = "";
  } else if (canvas.style.pointerEvents === "none") {
    canvas.style.pointerEvents = "";
  }
}

/** WebGL snapshot source for offscreen thumbs. */
export function meshSnapshotCanvas(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const next = canvas.nextElementSibling;
  if (next instanceof HTMLCanvasElement && next.classList.contains(MESH_PRESENT_MARK)) return next;
  detachLegacyMeshPresenters(canvas);
  return canvas;
}

/** Designer-facing WebGL probe. Paste in Chrome DevTools on /lab/hybrid. */
export function probeMeshRenderer(canvas?: HTMLCanvasElement | null) {
  const target = canvas ?? document.querySelector<HTMLCanvasElement>(".hybrid-stage-canvas, .hybrid-preview-canvas, .final-clusters-thumb canvas");
  const report: Record<string, unknown> = {
    href: typeof location !== "undefined" ? location.href : "",
    dpr: typeof window !== "undefined" ? window.devicePixelRatio : 1,
    presentation: Boolean(document.querySelector("[data-view-mode='presentation']")),
  };
  if (!target) return { ...report, error: "no mesh canvas found" };
  const parent = target.parentElement;
  const presenter = target.nextElementSibling;
  const visible = presenter instanceof HTMLCanvasElement && presenter.classList.contains(MESH_PRESENT_MARK)
    ? presenter
    : target;
  const gl = target.getContext("webgl2");
  report.canvas = {
    css: parent ? `${parent.clientWidth}×${parent.clientHeight}` : null,
    backing: `${target.width}×${target.height}`,
    presenter: visible !== target,
  };
  if (gl) {
    report.webgl2 = {
      contextLost: gl.isContextLost(),
      maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    };
    const px = new Uint8Array(4);
    gl.readPixels(Math.floor(target.width / 2), Math.floor(target.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    report.centerPixel = [...px];
    report.centerLit = px[0] + px[1] + px[2] > 12;
  }
  const ctx2d = visible.getContext("2d");
  if (ctx2d && visible.width > 0) {
    const sample = ctx2d.getImageData(Math.floor(visible.width / 2), Math.floor(visible.height / 2), 1, 1).data;
    report.presentPixel = [...sample];
    report.presentLit = sample[0] + sample[1] + sample[2] > 12;
  }
  return report;
}

/** Display-only XZ lines on the registration ground. Not a placed instance, so it cannot be picked. */
const groundLines = new WeakMap<WebGL2RenderingContext, { key: string; grid: number[]; axis: number[] }>();

function drawGroundGrid(gpu: Gpu, instances: readonly PlacedMesh[]) {
  const bodies = instances.filter((instance) => !instance.id.startsWith("guide:"));
  const key = bodies.map((instance) => `${instance.mesh.positions.length}:${instance.translate.x.toFixed(2)}:${instance.translate.z.toFixed(2)}:${instance.spin ?? 0}`).join("|");
  const cached = groundLines.get(gpu.gl);
  if (cached?.key === key) {
    paintLines(gpu, cached.grid, GRID_COLOR);
    paintLines(gpu, cached.axis, AXIS_COLOR);
    return;
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  if (!bodies.length) {
    minX = -MODULE_SIZE / 2;
    maxX = MODULE_SIZE / 2;
    minZ = -MODULE_SIZE / 2;
    maxZ = MODULE_SIZE / 2;
  }
  for (const instance of bodies) {
    const positions = instance.mesh.positions;
    for (let index = 0; index < positions.length; index += 3) {
      const point = placeVertex(instance, positions[index], positions[index + 1], positions[index + 2]);
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minZ = Math.min(minZ, point.z);
      maxZ = Math.max(maxZ, point.z);
    }
  }
  const pad = MODULE_SIZE;
  minX = Math.floor((minX - pad) / GRID_CELL) * GRID_CELL;
  maxX = Math.ceil((maxX + pad) / GRID_CELL) * GRID_CELL;
  minZ = Math.floor((minZ - pad) / GRID_CELL) * GRID_CELL;
  maxZ = Math.ceil((maxZ + pad) / GRID_CELL) * GRID_CELL;
  const y = groundPlaneY();
  const grid: number[] = [];
  const axis: number[] = [];
  const push = (bucket: number[], x0: number, z0: number, x1: number, z1: number) => {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const length = Math.hypot(dx, dz) || 1;
    const ox = (-dz / length) * 0.08;
    const oz = (dx / length) * 0.08;
    const ax = x0 + ox;
    const az = z0 + oz;
    const bx = x1 + ox;
    const bz = z1 + oz;
    const cx = x1 - ox;
    const cz = z1 - oz;
    const dx2 = x0 - ox;
    const dz2 = z0 - oz;
    bucket.push(ax, y, az, bx, y, bz, cx, y, cz, ax, y, az, cx, y, cz, dx2, y, dz2);
  };
  const moduleLine = (value: number) => Math.abs(value / MODULE_SIZE - Math.round(value / MODULE_SIZE)) < 0.08;
  for (let x = minX; x <= maxX + GRID_CELL * 0.25; x += GRID_CELL) {
    push(moduleLine(x) ? axis : grid, x, minZ, x, maxZ);
  }
  for (let z = minZ; z <= maxZ + GRID_CELL * 0.25; z += GRID_CELL) {
    push(moduleLine(z) ? axis : grid, minX, z, maxX, z);
  }
  groundLines.set(gpu.gl, { key, grid, axis });
  paintLines(gpu, grid, GRID_COLOR);
  paintLines(gpu, axis, AXIS_COLOR);
}

function paintLines(gpu: Gpu, positions: number[], color: [number, number, number]) {
  if (positions.length < 6) return;
  const { gl } = gpu;
  const normals = new Float32Array(positions.length);
  for (let index = 1; index < normals.length; index += 3) normals[index] = 1;
  gl.bindBuffer(gl.ARRAY_BUFFER, gpu.position);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, gpu.normal);
  gl.bufferData(gl.ARRAY_BUFFER, normals, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
  gl.uniform3f(gpu.uTranslate, 0, 0, 0);
  gl.uniformMatrix3fv(gpu.uBasis, false, new Float32Array(IDENTITY_BASIS));
  gl.uniform1f(gpu.uSpin, 0);
  gl.uniform1f(gpu.uMirror, 0);
  gl.uniform3f(gpu.uColor, color[0], color[1], color[2]);
  gl.uniform1f(gpu.uAlpha, 1);
  gl.uniform1f(gpu.uClip, 1e9);
  gl.uniform1f(gpu.uPalette, 0);
  gl.uniform1f(gpu.uStyle, 0);
  gl.uniform1f(gpu.uTone, 0);
  gl.uniform3f(gpu.uRampOrigin, 0, 0, 0);
  gl.uniform3f(gpu.uRampDir, 0, 0, 0);
  gl.disable(gl.CULL_FACE);
  gl.drawArrays(gl.TRIANGLES, 0, positions.length / 3);
}
