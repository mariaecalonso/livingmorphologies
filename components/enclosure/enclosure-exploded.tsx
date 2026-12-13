"use client";

import { Canvas, useThree, invalidate as r3fInvalidate } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  OrthographicCamera,
  Vector3,
} from "three";
import { VoidVolume } from "@/components/site/cluster-assembly-layer";
import { loadEnclosureDiagramBundle, type DiagramBundle } from "@/components/enclosure/enclosure-diagram-cache";
import { loadEnclosureBodies } from "@/components/enclosure/warm-payloads";
import { degreeVolumesFromAssignment } from "@/lib/enclosure/void-degree-field";
import { DegreeHoverProbe } from "@/components/enclosure/degree-hover-probe";
import type { ProgramAssignment } from "@/lib/enclosure/program-assignment";
import assignmentSeed from "@/data/skill5/enclosure-program-assignment-v1.json";
import { RENDER_GROUP_SCALE, storedToWorld } from "@/lib/skill5/render-frame";

const ASSIGNMENT = assignmentSeed as unknown as ProgramAssignment;

type LayerId = "clusters" | "void" | "primary" | "degree" | "final";

const LAYERS: { id: LayerId; index: number; code: string; label: string }[] = [
  { id: "clusters", index: 0, code: "01", label: "Cluster Assembly" },
  { id: "void", index: 1, code: "02", label: "Habitable Void" },
  { id: "primary", index: 2, code: "03", label: "Primary Enclosure" },
  { id: "degree", index: 3, code: "04", label: "Enclosure Degree Map" },
  { id: "final", index: 4, code: "05", label: "Final Enclosure" },
];

const AXON_ENVELOPE_VERT = `
  attribute float aCover;
  attribute float aAge;
  attribute float aPore;
  attribute float aRim;
  attribute float aSpan;
  attribute float aZoning;
  varying float vCover;
  varying float vAge;
  varying float vPore;
  varying float vRim;
  varying float vSpan;
  varying float vZoning;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    vec3 n = normalize(normal);
    float front = 1.0 - smoothstep(0.22, 0.94, aCover);
    float across = clamp(aSpan, 0.0, 1.0);
    float veil = mix(0.04, 1.15, smoothstep(0.12, 0.78, across));
    vec3 placed = position + n * front * veil;
    vCover = aCover;
    vAge = aAge;
    vPore = aPore;
    vRim = aRim;
    vSpan = aSpan;
    vZoning = aZoning;
    vNormal = normalize(normalMatrix * n);
    vWorld = (modelMatrix * vec4(placed, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(placed, 1.0);
  }
`;

const AXON_ENVELOPE_FRAG = `
  precision highp float;
  varying float vCover;
  varying float vAge;
  varying float vPore;
  varying float vRim;
  varying float vSpan;
  varying float vZoning;
  varying vec3 vNormal;
  varying vec3 vWorld;
  uniform float uCoverage;
  void main() {
    float band = smoothstep(0.08, 0.9, vCover);
    if (band < 0.46) discard;
    float opened = smoothstep(0.42, 1.0, vAge);
    float threshold = mix(1.2, 0.58, opened);
    if (vRim > 0.5 && opened < 0.5) discard;
    if (vRim < 0.5 && vPore > threshold) discard;
    vec3 n = normalize(vNormal);
    if (dot(n, vec3(0.0, 0.0, 1.0)) < 0.0) n = -n;
    float lambert = clamp(dot(n, normalize(vec3(0.42, 0.74, 0.52))), 0.0, 1.0);
    vec3 base = vec3(1.0) * (0.38 + lambert * 0.24);
    float need = clamp(vZoning, 0.0, 1.0);
    vec3 lightTeal = vec3(0.494, 0.812, 0.831);
    vec3 darkTeal = vec3(0.059, 0.451, 0.467);
    vec3 teal = mix(lightTeal, darkTeal, need);
    float lit = 0.55 + lambert * 0.35;
    vec3 field = teal * lit;
    float blend = uCoverage * (0.22 + need * 0.7);
    gl_FragColor = vec4(mix(base, field, blend), 1.0);
  }
`;

const AXON_SECONDARY_VERT = `
  attribute vec3 aInk;
  varying vec3 vNormal;
  varying vec3 vInk;
  void main() {
    vNormal = normalize(normalMatrix * normalize(normal));
    vInk = aInk;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const AXON_SECONDARY_FRAG = `
  precision highp float;
  varying vec3 vNormal;
  varying vec3 vInk;
  void main() {
    vec3 n = normalize(vNormal);
    float lambert = clamp(dot(n, normalize(vec3(0.42, 0.74, 0.52))), 0.0, 1.0);
    vec3 base = mix(vInk, vec3(0.92), 0.35) * (0.45 + lambert * 0.4);
    gl_FragColor = vec4(base, 1.0);
  }
`;

function ease(t: number) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function layerLift(index: number, explode: number, gap: number) {
  const window = 0.18;
  const start = index * 0.16;
  const local = ease((explode - start) / window);
  return index * gap * local;
}

export function EnclosureExploded() {
  const [bundle, setBundle] = useState<DiagramBundle | null>(null);
  const [status, setStatus] = useState("Loading enclosure geometry…");
  const [explode, setExplode] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [gap, setGap] = useState(42);
  const [isolated, setIsolated] = useState<LayerId | null>(null);
  const [yaw, setYaw] = useState(0.7);
  const [hoverTip, setHoverTip] = useState<{
    name: string;
    coverage: number;
    x: number;
    y: number;
  } | null>(null);
  const degreeVolumes = useMemo(
    () => degreeVolumesFromAssignment(ASSIGNMENT.clusters ?? [], ASSIGNMENT.rooms ?? [], {}),
    [],
  );
  const targetExplode = useRef(1);
  const drag = useRef<{ x: number; yaw: number } | null>(null);

  useEffect(() => {
    let live = true;
    setStatus("Building diagram…");
    /** Bodies-only diagram — start once the main viewport has had a moment. */
    const start = window.setTimeout(() => {
      void loadEnclosureDiagramBundle()
        .then((next) => {
          if (!live || !next) return;
          setBundle(next);
          setStatus("");
          setExplode(1);
          targetExplode.current = 1;
        })
        .catch((reason: unknown) => {
          if (!live) return;
          setStatus(reason instanceof Error ? reason.message : "The exploded diagram could not be built.");
        });
    }, 2500);
    return () => {
      live = false;
      window.clearTimeout(start);
    };
  }, []);

  useEffect(() => {
    if (!playing) return undefined;
    let frame = 0;
    const tick = () => {
      setExplode((current) => {
        const goal = targetExplode.current;
        const next = current + (goal > current ? 0.0035 : -0.0045);
        if ((goal >= current && next >= goal) || (goal <= current && next <= goal)) {
          setPlaying(false);
          return goal;
        }
        return Math.max(0, Math.min(1, next));
      });
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [playing]);

  const lifts = useMemo(
    () => LAYERS.map((layer) => layerLift(layer.index, explode, gap)),
    [explode, gap],
  );

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    drag.current = { x: event.clientX, yaw };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    setYaw(drag.current.yaw + (event.clientX - drag.current.x) * 0.005);
  }
  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    drag.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* already released */
    }
  }

  return (
    <div className="site-frame site-enclosure-axon">
      <header className="site-frame-bar site-enclosure-axon-bar">
        <div className="site-frame-name">
          <h2 className="site-subtitle">Exploded Axonometric <span>/// Enclosure system</span></h2>
        </div>
        <div className="site-pages site-enclosure-axon-controls" role="toolbar" aria-label="Exploded diagram">
          <button type="button" className="site-enclosure-chip" data-tone="terra" onClick={() => { targetExplode.current = 0; setPlaying(true); setIsolated(null); }}><i aria-hidden="true" /><span>Assemble</span></button>
          <button type="button" className="site-enclosure-chip" data-tone="terra" onClick={() => { targetExplode.current = 1; setPlaying(true); }}><i aria-hidden="true" /><span>Explode</span></button>
          <label className="site-enclosure-axon-gap">
            <span>Gap</span>
            <input type="range" min={18} max={240} step={1} value={gap} onChange={(event) => setGap(Number(event.target.value))} />
          </label>
        </div>
        <div className="site-enclosure-axon-layers" role="group" aria-label="Isolate layer">
          <em>Isolate</em>
          <button type="button" className="site-enclosure-num" aria-pressed={isolated == null} onClick={() => setIsolated(null)}>All</button>
          {LAYERS.map((layer) => (
            <button
              key={layer.id}
              type="button"
              className="site-enclosure-num"
              data-tone={layer.index % 2 === 0 ? "teal" : "terra"}
              aria-pressed={isolated === layer.id}
              onClick={() => setIsolated((current) => (current === layer.id ? null : layer.id))}
              title={layer.label}
            >
              {layer.code}
            </button>
          ))}
        </div>
      </header>
      <div
        className="site-viewport site-enclosure-axon-view"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {status ? <p className="site-note">{status}</p> : null}
        {bundle ? (
          <Canvas
            orthographic
            frameloop="demand"
            dpr={1}
            gl={{ antialias: false, alpha: false, powerPreference: "high-performance" }}
            style={{ width: "100%", height: "100%" }}
          >
            <color attach="background" args={["#000000"]} />
            <AxonCamera center={bundle.center} radius={bundle.radius} gap={gap} explode={explode} yaw={yaw} />
            <ambientLight intensity={0.7} />
            <directionalLight position={[120, 180, 60]} intensity={0.85} />
            <group scale={RENDER_GROUP_SCALE}>
              <AxonLayers
                bundle={bundle}
                lifts={lifts}
                isolated={isolated}
                explode={explode}
              />
            </group>
            <DegreeHoverProbe
              volumes={degreeVolumes}
              enabled={isolated == null || isolated === "degree"}
              onHover={setHoverTip}
            />
            <DemandRedraw token={`${explode}:${gap}:${yaw}:${isolated ?? "all"}`} />
          </Canvas>
        ) : null}
        <ul className="site-enclosure-axon-labels" aria-hidden="true">
          {LAYERS.map((layer) => {
            const hidden = isolated != null && isolated !== layer.id;
            /** 0 = base layer, 1 = top of the exploded stack — matches 3D lifts. */
            const band = lifts[layer.index] / Math.max(gap * 4, 1);
            /** Stack expands around midheight; titles stay on their bands. */
            const topPct = 48 - (band - explode * 0.5) * 68;
            return (
              <li
                key={layer.id}
                data-hidden={hidden || undefined}
                data-tone={layer.index % 2 === 0 ? "teal" : "terra"}
                style={{ top: `${topPct}%` }}
              >
                <strong>{layer.label}</strong>
              </li>
            );
          })}
        </ul>
        {(isolated == null || isolated === "degree") ? (
          <div className="site-enclosure-coverage-legend" data-tone="terra" aria-hidden="true">
            <span>Enclosure degree</span>
            <i />
            <em>Low</em>
            <em>Medium</em>
            <em>High</em>
          </div>
        ) : null}
        {hoverTip ? (
          <div
            className="site-enclosure-hover-tip"
            style={{ left: hoverTip.x + 14, top: hoverTip.y + 12 }}
            role="status"
          >
            <strong>{hoverTip.name}</strong>
            <span>{Math.round(hoverTip.coverage * 100)}% coverage</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DemandRedraw({ token }: { token: string }) {
  useEffect(() => {
    r3fInvalidate();
  }, [token]);
  return null;
}

function AxonLayers({
  bundle,
  lifts,
  isolated,
  explode,
}: {
  bundle: DiagramBundle;
  lifts: number[];
  isolated: LayerId | null;
  explode: number;
}) {
  const visible = (id: LayerId) => isolated == null || isolated === id;
  return (
    <>
      <group position={[0, lifts[0], 0]} visible={visible("clusters")}>
        {bundle.clusters.map((geometry, index) => (
          <mesh key={`c-${index}`} geometry={geometry} frustumCulled={false}>
            <meshStandardMaterial color="#e8ecee" metalness={0.05} roughness={0.72} />
          </mesh>
        ))}
      </group>
      <group position={[0, lifts[1], 0]} visible={visible("void")}>
        {bundle.voidSolid ? <VoidVolume solid={bundle.voidSolid} alpha={0.64} /> : null}
      </group>
      <group position={[0, lifts[2], 0]} visible={visible("primary")}>
        <mesh geometry={bundle.primary} frustumCulled={false}>
          <shaderMaterial
            vertexShader={AXON_ENVELOPE_VERT}
            fragmentShader={AXON_ENVELOPE_FRAG}
            uniforms={{ uCoverage: { value: 0 } }}
            side={DoubleSide}
            toneMapped={false}
          />
        </mesh>
      </group>
      <group position={[0, lifts[3], 0]} visible={visible("degree")}>
        {bundle.voidSolid ? (
          <VoidVolume
            solid={bundle.voidSolid}
            alpha={0.74}
            degreeMode
            coverage={bundle.voidCoverage}
          />
        ) : null}
      </group>
      <group position={[0, lifts[4], 0]} visible={visible("final")}>
        <mesh geometry={bundle.primary} frustumCulled={false}>
          <shaderMaterial
            vertexShader={AXON_ENVELOPE_VERT}
            fragmentShader={AXON_ENVELOPE_FRAG}
            uniforms={{ uCoverage: { value: 0 } }}
            side={DoubleSide}
            toneMapped={false}
          />
        </mesh>
        {bundle.finalSecondary ? (
          <mesh geometry={bundle.finalSecondary} frustumCulled={false}>
            <shaderMaterial
              vertexShader={AXON_SECONDARY_VERT}
              fragmentShader={AXON_SECONDARY_FRAG}
              side={DoubleSide}
              toneMapped={false}
            />
          </mesh>
        ) : null}
      </group>
      <GuideLines points={bundle.guidePoints} lifts={lifts} explode={explode} />
    </>
  );
}

function GuideLines({ points, lifts, explode }: { points: Vector3[]; lifts: number[]; explode: number }) {
  const geometry = useMemo(() => {
    const segmentCount = points.length * Math.max(0, lifts.length - 1) * 4;
    const next = new BufferGeometry();
    next.setAttribute("position", new BufferAttribute(new Float32Array(segmentCount * 2 * 3), 3));
    return next;
  }, [lifts.length, points.length]);

  useEffect(() => {
    const attribute = geometry.getAttribute("position") as BufferAttribute;
    const positions = attribute.array as Float32Array;
    let cursor = 0;
    for (const point of points) {
      for (let i = 0; i < lifts.length - 1; i += 1) {
        const y0 = point.y + lifts[i];
        const y1 = point.y + lifts[i + 1];
        const steps = 8;
        for (let s = 0; s < steps; s += 2) {
          const a = s / steps;
          const b = Math.min(1, (s + 1) / steps);
          positions[cursor++] = point.x;
          positions[cursor++] = y0 + (y1 - y0) * a;
          positions[cursor++] = point.z;
          positions[cursor++] = point.x;
          positions[cursor++] = y0 + (y1 - y0) * b;
          positions[cursor++] = point.z;
        }
      }
    }
    attribute.needsUpdate = true;
  }, [geometry, lifts, points]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  return (
    <lineSegments geometry={geometry} frustumCulled={false} raycast={() => undefined}>
      <lineBasicMaterial color="#a8b0b4" transparent opacity={0.22 + 0.48 * explode} depthWrite={false} />
    </lineSegments>
  );
}

function AxonCamera({
  center,
  radius,
  gap,
  explode,
  yaw,
}: {
  center: Vector3;
  radius: number;
  gap: number;
  explode: number;
  yaw: number;
}) {
  const { size, set } = useThree();
  const camera = useMemo(() => new OrthographicCamera(-1, 1, 1, -1, 0.1, 8000), []);

  useEffect(() => {
    set({ camera });
  }, [camera, set]);

  useEffect(() => {
    const stack = gap * 4 * explode;
    const mid = storedToWorld(center.x, center.y + stack * 0.5, center.z);
    const spanY = radius * 1.05 + stack * 0.52;
    const spanX = radius * 1.28;
    const aspect = size.width / Math.max(1, size.height);
    /** Slightly wider ortho so the stack clears both ends of the frame. */
    const halfH = Math.max(spanY, spanX / aspect) * 0.66;
    const halfW = halfH * aspect;
    camera.left = -halfW;
    camera.right = halfW;
    camera.top = halfH;
    camera.bottom = -halfH;
    const dist = radius * 2.05;
    const elev = radius * 1.25 + stack * 0.1;
    const eyeStored = {
      x: center.x + Math.cos(yaw) * dist,
      y: mid.y + elev * 0.28,
      z: center.z + Math.sin(yaw) * dist,
    };
    const eye = storedToWorld(eyeStored.x, eyeStored.y, eyeStored.z);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.up.set(0, 1, 0);
    camera.lookAt(mid.x, mid.y, mid.z);
    camera.updateProjectionMatrix();
    r3fInvalidate();
  }, [camera, center, explode, gap, radius, size.height, size.width, yaw]);

  return <primitive object={camera} />;
}
