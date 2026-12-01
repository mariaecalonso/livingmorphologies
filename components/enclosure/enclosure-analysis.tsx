"use client";

import { Canvas, useThree, invalidate as r3fInvalidate } from "@react-three/fiber";
import { useEffect, useMemo, useState } from "react";
import {
  DoubleSide,
  OrthographicCamera,
  PerspectiveCamera,
  Vector3,
} from "three";
import { VoidVolume } from "@/components/site/cluster-assembly-layer";
import { loadEnclosureDiagramBundle, type DiagramBundle } from "@/components/enclosure/enclosure-diagram-cache";
import { loadEnclosureBodies } from "@/components/enclosure/warm-payloads";
import {
  OPENNESS_RANGES,
  ROOM_COVERAGE,
  defaultCoverage,
  terracottaCoverageColor,
  type ProgramAssignment,
} from "@/lib/enclosure/program-assignment";
import { degreeVolumesFromAssignment } from "@/lib/enclosure/void-degree-field";
import { DegreeHoverProbe } from "@/components/enclosure/degree-hover-probe";
import assignmentSeed from "@/data/skill5/enclosure-program-assignment-v1.json";
import { RENDER_GROUP_SCALE, storedToWorld } from "@/lib/skill5/render-frame";

const ASSIGNMENT = assignmentSeed as unknown as ProgramAssignment;

function roomRows() {
  const counts = new Map<string, number>();
  for (const cluster of ASSIGNMENT.clusters ?? []) {
    const id = cluster.roomId ?? cluster.kinds[0] ?? "workspace";
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return OPENNESS_RANGES.map((room) => {
    const coverage = defaultCoverage(room.id);
    const count = counts.get(room.id) ?? 0;
    return {
      id: room.id,
      name: room.name,
      coverage,
      open: 1 - coverage,
      count,
      color: terracottaCoverageColor(coverage),
    };
  }).filter((row) => row.count > 0 || Object.prototype.hasOwnProperty.call(ROOM_COVERAGE, row.id));
}

function averageCoverage(rows: ReturnType<typeof roomRows>) {
  if (!rows.length) return 0;
  let sum = 0;
  let weight = 0;
  for (const row of rows) {
    const w = Math.max(1, row.count);
    sum += row.coverage * w;
    weight += w;
  }
  return weight ? sum / weight : 0;
}

export function EnclosureAnalysis() {
  const rows = useMemo(() => roomRows(), []);
  const avg = useMemo(() => averageCoverage(rows), [rows]);
  const [bundle, setBundle] = useState<DiagramBundle | null>(null);
  const [showViews, setShowViews] = useState(false);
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

  useEffect(() => {
    let live = true;
    const start = window.setTimeout(() => {
      void loadEnclosureDiagramBundle()
        .then((next) => {
          if (live) setBundle(next);
        })
        .catch(() => undefined);
    }, 3000);
    const views = window.setTimeout(() => {
      if (live) setShowViews(true);
    }, 3500);
    return () => {
      live = false;
      window.clearTimeout(start);
      window.clearTimeout(views);
    };
  }, []);

  const openAvg = 1 - avg;
  const areaLabel = bundle?.areaSqFt != null
    ? `${Math.round(bundle.areaSqFt).toLocaleString("en-US")} ft\u00B2`
    : "—";
  const zoningFrame = useMemo(() => {
    if (!bundle?.voidSolid?.positions?.length) {
      return bundle ? { center: bundle.center, radius: bundle.radius } : null;
    }
    const positions = bundle.voidSolid.positions;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      minX = Math.min(minX, positions[i]);
      minY = Math.min(minY, positions[i + 1]);
      minZ = Math.min(minZ, positions[i + 2]);
      maxX = Math.max(maxX, positions[i]);
      maxY = Math.max(maxY, positions[i + 1]);
      maxZ = Math.max(maxZ, positions[i + 2]);
    }
    const center = new Vector3(
      (minX + maxX) * 0.5,
      (minY + maxY) * 0.5,
      (minZ + maxZ) * 0.5,
    );
    const radius = Math.max(18, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.55);
    return { center, radius };
  }, [bundle]);

  return (
    <aside className="site-enclosure-analysis" aria-label="Enclosure analysis">
      <section className="site-enclosure-analysis-card">
        <header>
          <h3>Program Coverage Analysis</h3>
        </header>
        <div className="site-enclosure-coverage-map">
          <div className="site-enclosure-coverage-legend" data-tone="terra" data-inline="true" aria-hidden="true">
            <span>Enclosure coverage</span>
            <i />
            <em>0% open</em>
            <em>100% enclosed</em>
          </div>
          <ul>
            {rows.slice(0, 8).map((row) => (
              <li key={row.id}>
                <i
                  style={{
                    background: `rgb(${Math.round(row.color[0] * 255)}, ${Math.round(row.color[1] * 255)}, ${Math.round(row.color[2] * 255)})`,
                  }}
                />
                <span>{row.name}</span>
                <strong>{Math.round(row.coverage * 100)}%</strong>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="site-enclosure-analysis-card">
        <header>
          <h3>3D Zoning Map</h3>
        </header>
        <div className="site-enclosure-analysis-view" onPointerLeave={() => setHoverTip(null)}>
          {showViews && bundle?.voidSolid ? (
            <>
              <Canvas
                frameloop="demand"
                dpr={1}
                gl={{ antialias: false, alpha: false, powerPreference: "low-power" }}
                style={{ width: "100%", height: "100%" }}
              >
                <color attach="background" args={["#000000"]} />
                <ambientLight intensity={0.62} />
                <directionalLight position={[80, 140, 40]} intensity={0.78} />
                <group scale={RENDER_GROUP_SCALE}>
                  <VoidVolume
                    solid={bundle.voidSolid}
                    alpha={0.74}
                    degreeMode
                    coverage={bundle.voidCoverage}
                  />
                </group>
                <DegreeHoverProbe volumes={degreeVolumes} enabled onHover={setHoverTip} />
                {zoningFrame ? <DetailCamera center={zoningFrame.center} radius={zoningFrame.radius} /> : null}
              </Canvas>
              <div className="site-enclosure-coverage-legend" data-tone="terra" aria-hidden="true">
                <span>Enclosure coverage</span>
                <i />
                <em>0% open</em>
                <em>100% enclosed</em>
              </div>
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
            </>
          ) : (
            <p className="site-note">{bundle ? (bundle.voidSolid ? "Preparing zoning…" : "No habitable void.") : "Reading void…"}</p>
          )}
        </div>
      </section>

      <section className="site-enclosure-analysis-card">
        <header>
          <h3>Section · Longitudinal</h3>
        </header>
        <div className="site-enclosure-analysis-view">
          {showViews && bundle ? (
            <Canvas
              orthographic
              frameloop="demand"
              dpr={1}
              gl={{ antialias: false, alpha: false, powerPreference: "low-power" }}
              style={{ width: "100%", height: "100%" }}
            >
              <color attach="background" args={["#000000"]} />
              <group scale={RENDER_GROUP_SCALE}>
                {bundle.clusterPreview.map((geometry, index) => (
                  <mesh key={`s-${index}`} geometry={geometry} frustumCulled={false}>
                    <meshBasicMaterial color="#e8ecee" transparent opacity={0.5} />
                  </mesh>
                ))}
                {bundle.voidMesh ? (
                  <mesh geometry={bundle.voidMesh} frustumCulled={false}>
                    <meshBasicMaterial color="#58b5b3" transparent opacity={0.2} depthWrite={false} side={DoubleSide} />
                  </mesh>
                ) : null}
                <mesh geometry={bundle.primary} frustumCulled={false}>
                  <meshBasicMaterial color="#c47d60" wireframe transparent opacity={0.45} />
                </mesh>
              </group>
              <SectionCamera center={bundle.center} radius={bundle.radius} />
            </Canvas>
          ) : (
            <p className="site-note">{bundle ? "Preparing section…" : "Cutting section…"}</p>
          )}
        </div>
      </section>

      <section className="site-enclosure-analysis-card site-enclosure-metrics">
        <header>
          <h3>Enclosure Metrics</h3>
        </header>
        <div className="site-enclosure-metrics-body">
          <div className="site-enclosure-metrics-ring" style={{ ["--avg" as string]: String(avg) }}>
            <svg viewBox="0 0 120 120" aria-hidden="true">
              <circle cx="60" cy="60" r="46" pathLength="100" />
              <circle cx="60" cy="60" r="46" pathLength="100" style={{ strokeDasharray: `${avg * 100} 100` }} />
            </svg>
            <p>
              <strong>{avg.toFixed(2)}</strong>
              <span>Coverage avg</span>
            </p>
          </div>
          <ul>
            <li>
              <span>Total enclosure area</span>
              <strong>{areaLabel}</strong>
            </li>
            <li>
              <span>Open area target</span>
              <strong>{openAvg.toFixed(2)}</strong>
            </li>
            <li>
              <span>Porosity</span>
              <strong>{openAvg.toFixed(2)}</strong>
            </li>
            <li>
              <span>Assigned rooms</span>
              <strong>{rows.filter((row) => row.count > 0).length}</strong>
            </li>
          </ul>
        </div>
      </section>
    </aside>
  );
}

function DetailCamera({ center, radius }: { center: Vector3; radius: number }) {
  const { camera, size } = useThree();
  useEffect(() => {
    if (!(camera instanceof PerspectiveCamera)) return;
    camera.fov = 32;
    camera.aspect = size.width / Math.max(1, size.height);
    const eye = storedToWorld(
      center.x - radius * 0.55,
      center.y + radius * 0.28,
      center.z + radius * 0.42,
    );
    const focus = storedToWorld(center.x, center.y * 0.9, center.z);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.up.set(0, 1, 0);
    camera.lookAt(focus.x, focus.y, focus.z);
    camera.near = 0.5;
    camera.far = radius * 20;
    camera.updateProjectionMatrix();
    r3fInvalidate();
  }, [camera, center, radius, size.height, size.width]);
  return null;
}

function SectionCamera({ center, radius }: { center: Vector3; radius: number }) {
  const { size, set } = useThree();
  const camera = useMemo(() => new OrthographicCamera(-1, 1, 1, -1, 0.1, 5000), []);
  useEffect(() => {
    set({ camera });
  }, [camera, set]);
  useEffect(() => {
    const aspect = size.width / Math.max(1, size.height);
    const halfH = radius * 0.62;
    const halfW = halfH * aspect;
    camera.left = -halfW;
    camera.right = halfW;
    camera.top = halfH;
    camera.bottom = -halfH;
    const eye = storedToWorld(center.x - radius * 2.2, center.y, center.z);
    const focus = storedToWorld(center.x, center.y, center.z);
    camera.position.set(eye.x, eye.y, eye.z);
    camera.up.set(0, 1, 0);
    camera.lookAt(focus.x, focus.y, focus.z);
    camera.updateProjectionMatrix();
    r3fInvalidate();
  }, [camera, center, radius, size.height, size.width]);
  return <primitive object={camera} />;
}
