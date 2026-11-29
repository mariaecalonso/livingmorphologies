import {
  Color,
  DoubleSide,
  MeshBasicMaterial,
  MeshLambertMaterial,
  NoToneMapping,
  OrthographicCamera,
  Plane,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from "three";

const CLAY_LIT = 0xe4d6c4;
const CLAY_SHADE = 0x4a3f36;
const SLAB_LIT = 0x5a5855;
const SLAB_SHADE = 0x242322;
const ACCENT_LIT = 0xc77e5f;
const ACCENT_SHADE = 0x5c3428;
const CAP = 0xf7f4ee;

export type ArchitecturalClay = {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: OrthographicCamera;
  clay: MeshLambertMaterial;
  slab: MeshLambertMaterial;
  accent: MeshLambertMaterial;
  cap: MeshBasicMaterial;
  resize: (width: number, height: number) => void;
  render: () => void;
  setClip: (planes: Plane[]) => void;
  setGround: (y: number) => void;
  placeLights: (target: Vector3, span: number) => void;
  dispose: () => void;
};

/**
 * Orthographic clay. Form comes from a fixed grade on the existing normals,
 * not from a shadow map or a screen-space pass.
 */
export function createArchitecturalClay(canvas: HTMLCanvasElement): ArchitecturalClay {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.localClippingEnabled = true;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  renderer.shadowMap.enabled = false;
  renderer.setClearColor(new Color(0x000000), 1);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1));

  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 10, 20000);
  camera.up.set(0, 1, 0);

  const clay = grade(CLAY_LIT, CLAY_SHADE, true);
  const slab = grade(SLAB_LIT, SLAB_SHADE, false);
  const accent = grade(ACCENT_LIT, ACCENT_SHADE, true);
  const cap = new MeshBasicMaterial({
    color: CAP,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });

  const setClip = (planes: Plane[]) => {
    clay.clippingPlanes = planes;
    slab.clippingPlanes = planes;
    accent.clippingPlanes = planes;
  };

  return {
    renderer,
    scene,
    camera,
    clay,
    slab,
    accent,
    cap,
    resize(width, height) {
      renderer.setSize(width, height, false);
    },
    render() {
      renderer.render(scene, camera);
    },
    setClip,
    setGround(y: number) {
      for (const material of [clay, accent]) {
        const ground = material.userData.ground as { value: number } | undefined;
        if (ground) ground.value = y;
        else material.userData.pendingGround = y;
      }
    },
    placeLights() {
      camera.near = 10;
      camera.far = 20000;
    },
    dispose() {
      clay.dispose();
      slab.dispose();
      accent.dispose();
      cap.dispose();
      renderer.dispose();
    },
  };
}

function grade(lit: number, shade: number, contact: boolean) {
  const material = new MeshLambertMaterial({ color: 0xffffff, side: DoubleSide });
  material.userData.lit = new Color(lit);
  material.userData.shade = new Color(shade);
  material.onBeforeCompile = (shader) => {
    const ground = { value: typeof material.userData.pendingGround === "number" ? material.userData.pendingGround : 0 };
    material.userData.ground = ground;
    shader.uniforms.clayLit = { value: material.userData.lit };
    shader.uniforms.clayShade = { value: material.userData.shade };
    shader.uniforms.clayGround = ground;
    shader.uniforms.clayContact = { value: contact ? 1 : 0 };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "varying vec3 vClayWorld;\nvarying vec3 vClayNormal;\n#include <common>")
      .replace(
        "#include <project_vertex>",
        "vClayWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvClayNormal = normalize(mat3(modelMatrix) * objectNormal);\n#include <project_vertex>",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "uniform vec3 clayLit;\nuniform vec3 clayShade;\nuniform float clayGround;\nuniform float clayContact;\nvarying vec3 vClayWorld;\nvarying vec3 vClayNormal;\n#include <common>",
      )
      .replace(
        "vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;",
        [
          "vec3 nrm = normalize(vClayNormal);",
          "vec3 keyDir = normalize(vec3(0.42, 0.86, 0.26));",
          "vec3 fillDir = normalize(vec3(-0.48, 0.22, -0.36));",
          "float key = dot(nrm, keyDir) * 0.5 + 0.5;",
          "float fill = dot(nrm, fillDir) * 0.5 + 0.5;",
          "float sky = nrm.y * 0.5 + 0.5;",
          "float grade = clamp(key * 0.66 + fill * 0.2 + sky * 0.14, 0.0, 1.0);",
          "grade = smoothstep(0.06, 0.9, grade);",
          "float crease = clamp(length(fwidth(normalize(normal))) * 5.0, 0.0, 1.0);",
          "grade = mix(grade, grade * 0.62, crease);",
          "float seat = 1.0 - smoothstep(0.0, 26.0, vClayWorld.y - clayGround);",
          "grade = mix(grade, grade * 0.7, seat * clayContact);",
          "vec3 outgoingLight = mix(clayShade, clayLit, grade);",
        ].join("\n"),
      );
  };
  return material;
}
