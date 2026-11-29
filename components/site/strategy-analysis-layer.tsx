"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useFrame } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, CanvasTexture, LineBasicMaterial, OrthographicCamera, PerspectiveCamera, PointsMaterial, ShaderMaterial, SRGBColorSpace, type Group, type Material, type Object3D, type Sprite } from "three";
import type { StrategySiteMeasurements } from "@/lib/skill5/strategy-layouts";

/** Same muted drawing colors as the Site Analysis diagram. */
const PAPER = "#f2f2ee";
const TEAL = "#7db8b8";
const COPPER = "#c77e5f";

export type StrategyAnalysisVisibility = {
  measured: boolean;
  proposed: boolean;
  sight: boolean;
  road: boolean;
};

function mix(hex: string, other: string, t: number) {
  const read = (value: string) => [1, 3, 5].map((index) => Number.parseInt(value.slice(index, index + 2), 16));
  const a = read(hex);
  const b = read(other);
  const channel = (index: number) => Math.round(a[index] + (b[index] - a[index]) * t).toString(16).padStart(2, "0");
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

function Lines({ positions, color, opacity }: { positions: Float32Array; color: string; opacity: number }) {
  const geometry = useMemo(() => {
    const next = new BufferGeometry();
    next.setAttribute("position", new BufferAttribute(positions, 3));
    return next;
  }, [positions]);
  const material = useMemo(() => new LineBasicMaterial({ color, transparent: true, opacity, depthTest: false }), [color, opacity]);
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);
  if (positions.length < 6) return null;
  return <lineSegments geometry={geometry} material={material} raycast={() => undefined} />;
}

function FieldPoints({ positions, colors, size }: { positions: Float32Array; colors: Float32Array; size: number }) {
  const geometry = useMemo(() => {
    const next = new BufferGeometry();
    next.setAttribute("position", new BufferAttribute(positions, 3));
    next.setAttribute("color", new BufferAttribute(colors, 3));
    return next;
  }, [positions, colors]);
  const material = useMemo(() => new PointsMaterial({
    size,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    depthTest: false,
  }), [size]);
  useEffect(() => () => {
    geometry.dispose();
    material.dispose();
  }, [geometry, material]);
  if (positions.length < 3) return null;
  return <points geometry={geometry} material={material} raycast={() => undefined} />;
}

function MarkLabel({ text, at, color }: { text: string; at: [number, number]; color: string }) {
  const texture = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 768;
    canvas.height = 96;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = color;
    context.font = "300 40px Helvetica, Arial, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text.toUpperCase(), canvas.width / 2, canvas.height / 2);
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    return map;
  }, [text, color]);
  const sprite = useRef<Sprite>(null);
  useEffect(() => () => texture?.dispose(), [texture]);
  useFrame(({ camera, size }) => {
    const object = sprite.current;
    if (!object) return;
    const width = camera instanceof OrthographicCamera
      ? Math.abs(camera.right - camera.left) / camera.zoom
      : camera instanceof PerspectiveCamera
        ? 2 * Math.tan((camera.fov * Math.PI) / 360) * camera.position.distanceTo(object.getWorldPosition(object.position.clone()))
        : size.width;
    const feet = width / Math.max(1, size.width);
    object.scale.set(feet * Math.max(86, text.length * 7.2), feet * 13, 1);
  });
  if (!texture) return null;
  return (
    <sprite ref={sprite} position={[at[0], 6, at[1]]} raycast={() => undefined}>
      <spriteMaterial map={texture} transparent depthTest={false} toneMapped={false} />
    </sprite>
  );
}

function ring(x: number, z: number, radius: number, y: number, into: number[]) {
  const steps = 10;
  for (let index = 0; index < steps; index += 1) {
    const a = (index / steps) * Math.PI * 2;
    const b = ((index + 1) / steps) * Math.PI * 2;
    into.push(x + Math.cos(a) * radius, y, z + Math.sin(a) * radius, x + Math.cos(b) * radius, y, z + Math.sin(b) * radius);
  }
}

type FadeBase = { kind: "opacity"; material: Material & { opacity: number }; value: number } | { kind: "alpha"; uniform: { value: number }; value: number };

/** Fades a drawn group. Restores the original material strength when fully shown, so a resting network is unchanged. */
export function GraphicPresence({ shown, strength = 1, children }: { shown: boolean; strength?: number; children: ReactNode }) {
  const group = useRef<Group>(null);
  const fade = useRef(shown ? strength : 0);
  const bases = useRef(new WeakMap<Material, FadeBase>());
  const moving = useRef(false);
  const reduce = useRef(false);
  useLayoutEffect(() => {
    reduce.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (group.current && fade.current === 0) group.current.visible = false;
  }, []);
  useFrame((_, delta) => {
    const root = group.current;
    if (!root) return;
    const target = shown ? strength : 0;
    if (!moving.current && Math.abs(fade.current - target) < 0.001) return;
    const next = reduce.current ? target : fade.current + (target - fade.current) * (1 - Math.exp(-delta * 7));
    fade.current = Math.abs(next - target) < 0.012 ? target : next;
    const amount = fade.current;
    root.visible = amount > 0.01;
    if (Math.abs(amount - target) < 0.001) {
      if (target >= 0.999) root.traverse((object) => restoreFade(object, bases.current));
      else root.traverse((object) => applyFade(object, bases.current, target));
      moving.current = false;
      return;
    }
    moving.current = true;
    root.traverse((object) => applyFade(object, bases.current, amount));
  });
  return <group ref={group}>{children}</group>;
}

function fadeBase(material: Material, bases: WeakMap<Material, FadeBase>) {
  const stored = bases.get(material);
  if (stored) return stored;
  if (material instanceof ShaderMaterial && material.uniforms.uAlpha) {
    const next: FadeBase = { kind: "alpha", uniform: material.uniforms.uAlpha, value: material.uniforms.uAlpha.value };
    bases.set(material, next);
    return next;
  }
  if ("opacity" in material && typeof material.opacity === "number") {
    const next: FadeBase = { kind: "opacity", material: material as Material & { opacity: number }, value: material.opacity };
    bases.set(material, next);
    return next;
  }
  return null;
}

function applyFade(object: Object3D, bases: WeakMap<Material, FadeBase>, amount: number) {
  const material = (object as Object3D & { material?: Material | Material[] }).material;
  if (!material) return;
  for (const item of Array.isArray(material) ? material : [material]) {
    const base = fadeBase(item, bases);
    if (!base) continue;
    if (base.kind === "alpha") base.uniform.value = base.value * amount;
    else base.material.opacity = base.value * amount;
  }
}

function restoreFade(object: Object3D, bases: WeakMap<Material, FadeBase>) {
  const material = (object as Object3D & { material?: Material | Material[] }).material;
  if (!material) return;
  for (const item of Array.isArray(material) ? material : [material]) {
    const base = bases.get(item);
    if (!base) continue;
    if (base.kind === "alpha") base.uniform.value = base.value;
    else base.material.opacity = base.value;
  }
}

function hexToRgb(hex: string) {
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
}

export function StrategyAnalysisLayer({
  readings,
  layers,
  presence = 1,
}: {
  readings: StrategySiteMeasurements;
  layers: StrategyAnalysisVisibility;
  presence?: number;
}) {
  const shore = useMemo(() => {
    const positions: number[] = [];
    const colors: number[] = [];
    if (readings.shoreField.length === 0) return { positions: new Float32Array(), colors: new Float32Array() };
    const far = Math.max(...readings.shoreField.map((cell) => cell.waterfrontFeet), 1);
    const nearRgb = hexToRgb("#d7ecec");
    const farRgb = hexToRgb("#355454");
    for (const cell of readings.shoreField) {
      const t = Math.min(1, cell.waterfrontFeet / far);
      positions.push(cell.x, 2.4, cell.z);
      colors.push(
        nearRgb[0] + (farRgb[0] - nearRgb[0]) * t,
        nearRgb[1] + (farRgb[1] - nearRgb[1]) * t,
        nearRgb[2] + (farRgb[2] - nearRgb[2]) * t,
      );
    }
    return { positions: new Float32Array(positions), colors: new Float32Array(colors) };
  }, [readings.shoreField]);
  const road = useMemo(() => {
    const positions: number[] = [];
    const colors: number[] = [];
    if (readings.roadField.length === 0) return { positions: new Float32Array(), colors: new Float32Array() };
    const values = readings.roadField.map((cell) => cell.macarthurFeet);
    const near = Math.min(...values);
    const far = Math.max(...values);
    const span = Math.max(1, far - near);
    const nearRgb = hexToRgb("#4a342c");
    const farRgb = hexToRgb(COPPER);
    for (const cell of readings.roadField) {
      const t = (cell.macarthurFeet - near) / span;
      positions.push(cell.x, 2.5, cell.z);
      colors.push(
        nearRgb[0] + (farRgb[0] - nearRgb[0]) * t,
        nearRgb[1] + (farRgb[1] - nearRgb[1]) * t,
        nearRgb[2] + (farRgb[2] - nearRgb[2]) * t,
      );
    }
    return { positions: new Float32Array(positions), colors: new Float32Array(colors) };
  }, [readings.roadField]);
  const measuredLines = useMemo(() => {
    const positions: number[] = [];
    for (const contact of readings.measuredAccess) {
      positions.push(contact.measuredX, 3.2, contact.measuredZ, contact.x, 3.2, contact.z);
      ring(contact.x, contact.z, 8, 3.3, positions);
    }
    return new Float32Array(positions);
  }, [readings.measuredAccess]);
  const proposedLines = useMemo(() => {
    const positions: number[] = [];
    for (const point of readings.proposedSources) ring(point.x, point.z, 7, 3.3, positions);
    return new Float32Array(positions);
  }, [readings.proposedSources]);
  const sightLines = useMemo(() => {
    const positions: number[] = [];
    for (const pick of readings.sightPicks) {
      ring(pick.x, pick.z, 11, 3.4, positions);
      for (const ray of pick.rays) positions.push(ray.x0, 3.1, ray.z0, ray.x1, 3.1, ray.z1);
    }
    return new Float32Array(positions);
  }, [readings.sightPicks]);
  const roadLines = useMemo(() => {
    const positions: number[] = [];
    for (const pick of readings.roadPicks) {
      ring(pick.x, pick.z, 11, 3.4, positions);
      positions.push(pick.x, 3.2, pick.z, pick.roadX, 3.2, pick.roadZ);
    }
    return new Float32Array(positions);
  }, [readings.roadPicks]);
  const proposedLabel = readings.proposedSources.length === 0
    ? null
    : readings.proposedSources.reduce((sum, point) => ({ x: sum.x + point.x, z: sum.z + point.z }), { x: 0, z: 0 });
  return (
    <group name="strategy-site-analysis">
      <GraphicPresence shown={layers.measured} strength={presence}>
        <Lines positions={measuredLines} color={TEAL} opacity={0.9} />
        {readings.measuredAccess.map((contact) => (
          <MarkLabel key={contact.id} text="Measured access" at={[contact.x, contact.z + 18]} color={PAPER} />
        ))}
      </GraphicPresence>
      <GraphicPresence shown={layers.proposed} strength={presence}>
        <Lines positions={proposedLines} color={COPPER} opacity={0.9} />
        {proposedLabel ? (
          <MarkLabel text="Proposed source" at={[proposedLabel.x / readings.proposedSources.length, proposedLabel.z / readings.proposedSources.length + 22]} color={COPPER} />
        ) : null}
      </GraphicPresence>
      <GraphicPresence shown={layers.sight} strength={presence}>
        <FieldPoints positions={shore.positions} colors={shore.colors} size={3.2} />
        <Lines positions={sightLines} color={TEAL} opacity={0.28} />
        {readings.sightPicks.map((pick) => (
          <MarkLabel
            key={`${pick.place}:${Math.round(pick.x)}:${Math.round(pick.z)}`}
            text={`Shore ${Math.round(pick.waterfrontFeet)} ft · ${pick.openRays ?? 0} open`}
            at={[pick.x, pick.z + 16]}
            color={mix(PAPER, TEAL, 0.35)}
          />
        ))}
      </GraphicPresence>
      <GraphicPresence shown={layers.road} strength={presence}>
        <FieldPoints positions={road.positions} colors={road.colors} size={3.2} />
        <Lines positions={roadLines} color={COPPER} opacity={0.72} />
        {readings.roadPicks.map((pick) => (
          <MarkLabel
            key={`road:${Math.round(pick.x)}:${Math.round(pick.z)}`}
            text={`MacArthur ${Math.round(pick.macarthurFeet)} ft`}
            at={[pick.x, pick.z - 16]}
            color={COPPER}
          />
        ))}
      </GraphicPresence>
    </group>
  );
}
