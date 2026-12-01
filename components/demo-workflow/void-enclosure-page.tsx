"use client";

import { Canvas, useThree, invalidate as r3fInvalidate } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PerspectiveCamera, Vector3 } from "three";
import "@/app/lab/site/site-interface.css";
import "@/app/lab/site/enclosure-workbench.css";
import { VoidVolume } from "@/components/site/cluster-assembly-layer";
import { EnclosureView } from "@/components/enclosure/enclosure-view";
import { DEFAULT_ENCLOSURE_LAYERS, type EnclosureLayerState } from "@/components/enclosure/enclosure-layers";
import { loadEnclosureDiagramBundle, type DiagramBundle } from "@/components/enclosure/enclosure-diagram-cache";
import {
  defaultCoverage,
  OPENNESS_RANGES,
  terracottaCoverageColor,
  type ProgramAssignment,
} from "@/lib/enclosure/program-assignment";
import assignmentSeed from "@/data/skill5/enclosure-program-assignment-v1.json";
import { RENDER_GROUP_SCALE, storedToWorld } from "@/lib/skill5/render-frame";
import styles from "@/components/demo-workflow/void-enclosure-page.module.css";

const ASSIGNMENT = assignmentSeed as unknown as ProgramAssignment;

const RESULT_LAYERS: EnclosureLayerState = {
  ...DEFAULT_ENCLOSURE_LAYERS,
  showVoid: true,
};

function coverageRows() {
  const counts = new Map<string, number>();
  for (const cluster of ASSIGNMENT.clusters ?? []) {
    const id = cluster.roomId ?? cluster.kinds[0] ?? "workspace";
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return OPENNESS_RANGES.map((room) => ({
    id: room.id,
    name: room.name,
    coverage: defaultCoverage(room.id),
    count: counts.get(room.id) ?? 0,
    color: terracottaCoverageColor(defaultCoverage(room.id)),
  })).filter((row) => row.count > 0);
}

function voidFrame(bundle: DiagramBundle) {
  const positions = bundle.voidSolid?.positions;
  if (!positions?.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  return {
    center: new Vector3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5),
    radius: Math.max(18, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.55),
  };
}

function DetailCamera({ center, radius }: { center: Vector3; radius: number }) {
  const { camera, size } = useThree();
  useEffect(() => {
    if (!(camera instanceof PerspectiveCamera)) return;
    camera.fov = 32;
    camera.aspect = size.width / Math.max(1, size.height);
    const eye = storedToWorld(center.x - radius * 0.55, center.y + radius * 0.28, center.z + radius * 0.42);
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

function HabitableVoid() {
  const [bundle, setBundle] = useState<DiagramBundle | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void loadEnclosureDiagramBundle()
      .then((next) => {
        if (live) setBundle(next);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);
  const frame = useMemo(() => (bundle ? voidFrame(bundle) : null), [bundle]);
  if (failed) return <p className={styles.note}>The habitable void could not be read.</p>;
  if (!bundle) return <p className={styles.note}>Reading the habitable void…</p>;
  if (!bundle.voidSolid || !frame) return <p className={styles.note}>No habitable void is stored.</p>;
  return (
    <Canvas
      frameloop="demand"
      dpr={1}
      gl={{ antialias: false, alpha: false, powerPreference: "low-power" }}
      style={{ width: "100%", height: "100%" }}
    >
      <color attach="background" args={["#000000"]} />
      <ambientLight intensity={0.7} />
      <directionalLight position={[80, 140, 40]} intensity={0.8} />
      <group scale={RENDER_GROUP_SCALE}>
        <VoidVolume solid={bundle.voidSolid} alpha={0.82} />
      </group>
      <DetailCamera center={frame.center} radius={frame.radius} />
    </Canvas>
  );
}

/** Chapter 06 page after Cluster Placement. Process from the void and enclosure labs, then the enclosed model. */
export function VoidEnclosureSheet() {
  const rows = useMemo(() => coverageRows(), []);
  const [layers, setLayers] = useState(RESULT_LAYERS);
  const onLayersChange = useCallback((next: Partial<EnclosureLayerState>) => {
    setLayers((current) => ({ ...current, ...next }));
  }, []);
  const clusters = ASSIGNMENT.clusters?.length ?? 0;

  return (
    <div className={styles.board} data-part="void-enclosure">
      <div className={styles.column}>
        <section className={styles.frame} aria-label="Process">
          <header className={styles.label}>
            <span>01</span>
            <h2>Process</h2>
          </header>
          <ol className={styles.steps}>
            <li>
              <span>Assembly</span>
              <em>{ASSIGNMENT.assemblyId} · {clusters} placed clusters</em>
            </li>
            <li>
              <span>Habitable void</span>
              <em>Outer limit of the placed clusters</em>
            </li>
            <li>
              <span>Enclosure</span>
              <em>Organism, zoning, coverage, subdivision</em>
            </li>
          </ol>
        </section>
        <section className={`${styles.frame} ${styles.grow}`} aria-label="Habitable void">
          <header className={styles.label}>
            <span>02</span>
            <h2>Habitable void</h2>
          </header>
          <p className={styles.sentence}>The void read from assembly {ASSIGNMENT.assemblyId}.</p>
          <div className={styles.void}>
            <HabitableVoid />
          </div>
        </section>
        <section className={styles.frame} aria-label="Program coverage">
          <header className={styles.label}>
            <span>03</span>
            <h2>Program coverage</h2>
          </header>
          <ul className={styles.coverage}>
            {rows.map((row) => (
              <li key={row.id}>
                <i style={{ background: `rgb(${Math.round(row.color[0] * 255)}, ${Math.round(row.color[1] * 255)}, ${Math.round(row.color[2] * 255)})` }} />
                <span>{row.name}</span>
                <strong>{Math.round(row.coverage * 100)}%</strong>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <section className={`${styles.frame} ${styles.result}`} aria-label="Final result">
        <header className={styles.label}>
          <span>04</span>
          <h2>Final enclosure</h2>
        </header>
        <p className={styles.sentence}>The organism on the habitable void.</p>
        <div className={`site-view ${styles.stage}`} data-sheet="enclosure" data-enclosure-layout="workbench">
          <EnclosureView layers={layers} onLayersChange={onLayersChange} />
        </div>
      </section>
    </div>
  );
}
