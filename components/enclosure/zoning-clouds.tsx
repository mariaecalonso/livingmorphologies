"use client";

import { useEffect, useMemo } from "react";
import {
  Color,
  DoubleSide,
  ShaderMaterial,
} from "three";
import { terracottaCoverageColor } from "@/lib/enclosure/program-assignment";
import type { DegreeVolume } from "@/lib/enclosure/void-degree-field";

const CLOUD_VERT = `
  varying vec3 vLocal;
  varying vec3 vWorld;
  varying vec3 vView;
  void main() {
    vLocal = position;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vView = view.xyz;
    gl_Position = projectionMatrix * view;
  }
`;

/**
 * Soft volumetric cloud — dense center, fuzzy edge.
 * Looks like a heatmap plume, not a mesh shell or the teal void.
 */
const CLOUD_FRAG = `
  precision highp float;
  varying vec3 vLocal;
  varying vec3 vWorld;
  varying vec3 vView;
  uniform vec3 uColor;
  uniform float uAlpha;
  uniform float uSeed;
  uniform float uCoverage;

  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float valueNoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash13(i);
    float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
  }

  float fbm(vec3 p) {
    float a = 0.0;
    float w = 0.55;
    for (int i = 0; i < 5; i++) {
      a += w * valueNoise(p);
      p = p * 2.11 + vec3(17.1, 9.3, 3.7);
      w *= 0.5;
    }
    return a;
  }

  void main() {
    float r = length(vLocal);
    if (r > 1.0) discard;

    float falloff = 1.0 - smoothstep(0.05, 1.0, r);
    falloff = pow(falloff, mix(1.35, 0.85, uCoverage));

    float noise = fbm(vWorld * 0.055 + vec3(uSeed));
    float wisps = fbm(vWorld * 0.13 + vec3(uSeed * 2.1, 4.2, 1.1));
    float grain = hash13(vWorld * 8.0 + vec3(uSeed));

    float density = falloff * (0.55 + 0.55 * noise) * (0.65 + 0.5 * wisps);
    density *= mix(0.85, 1.15, grain);
    /** Higher coverage = denser hotspot core. */
    density *= mix(0.7, 1.25, uCoverage);

    float alpha = density * uAlpha;
    if (alpha < 0.018) discard;

    vec3 hue = uColor * (0.75 + 0.45 * noise + 0.2 * falloff);
    /** Soft rim so the plume reads against the teal void. */
    float rim = pow(1.0 - abs(normalize(vView).z), 2.0);
    hue += uColor * rim * 0.18;

    gl_FragColor = vec4(hue, clamp(alpha, 0.0, 0.85));
  }
`;

type CloudBlob = {
  key: string;
  coverage: number;
  color: Color;
  position: [number, number, number];
  scale: [number, number, number];
  seed: number;
};

function blobsFromVolumes(volumes: readonly DegreeVolume[]): CloudBlob[] {
  const out: CloudBlob[] = [];
  volumes.forEach((volume, index) => {
    const dx = Math.max(8, volume.max[0] - volume.min[0]);
    const dy = Math.max(7, volume.max[1] - volume.min[1]);
    const dz = Math.max(8, volume.max[2] - volume.min[2]);
    const cx = (volume.min[0] + volume.max[0]) * 0.5;
    const cy = (volume.min[1] + volume.max[1]) * 0.5;
    const cz = (volume.min[2] + volume.max[2]) * 0.5;
    const [r, g, b] = terracottaCoverageColor(volume.coverage);
    const color = new Color(r, g, b);

    /** Nested soft plumes — outer haze + denser core (heatmap volume, not a hard shell). */
    const layers: Array<[number, number, number, number]> = [
      [0, 0, 0, 0.92],
      [0.12, 0.08, -0.1, 0.62],
      [-0.1, -0.05, 0.12, 0.55],
    ];
    layers.forEach(([ox, oy, oz, size], blobIndex) => {
      out.push({
        key: `${volume.key}:${index}:${blobIndex}`,
        coverage: volume.coverage,
        color: color.clone(),
        position: [cx + ox * dx, cy + oy * dy, cz + oz * dz],
        scale: [dx * size * 0.58, dy * size * 0.52, dz * size * 0.58],
        seed: index * 19.1 + blobIndex * 5.3 + volume.coverage * 11.0,
      });
    });
  });
  return out;
}

function SoftCloud({
  blob,
  alpha,
}: {
  blob: CloudBlob;
  alpha: number;
}) {
  const material = useMemo(() => new ShaderMaterial({
    vertexShader: CLOUD_VERT,
    fragmentShader: CLOUD_FRAG,
    uniforms: {
      uColor: { value: blob.color.clone() },
      uAlpha: { value: alpha },
      uSeed: { value: blob.seed },
      uCoverage: { value: blob.coverage },
    },
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: DoubleSide,
    toneMapped: false,
  }), [blob.seed]);

  useEffect(() => {
    material.uniforms.uAlpha.value = alpha;
    material.uniforms.uColor.value.copy(blob.color);
    material.uniforms.uCoverage.value = blob.coverage;
  }, [alpha, blob.color, blob.coverage, material]);

  useEffect(() => () => {
    material.dispose();
  }, [material]);

  return (
    <mesh
      position={blob.position}
      scale={blob.scale}
      material={material}
      frustumCulled={false}
      renderOrder={16}
      raycast={() => undefined}
    >
      <sphereGeometry args={[1, 24, 16]} />
    </mesh>
  );
}

/** Soft terracotta enclosure-degree heatmap clouds — separate from the teal void. */
export function ZoningClouds({
  volumes,
  alpha = 0.55,
}: {
  volumes: readonly DegreeVolume[];
  alpha?: number;
}) {
  const blobs = useMemo(() => blobsFromVolumes(volumes), [volumes]);
  if (!blobs.length) return null;
  return (
    <group>
      {blobs.map((blob) => (
        <SoftCloud key={blob.key} blob={blob} alpha={alpha} />
      ))}
    </group>
  );
}
