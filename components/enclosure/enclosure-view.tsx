"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BufferAttribute, BufferGeometry, CanvasTexture, Color, DoubleSide, Mesh, NoToneMapping, PerspectiveCamera, Plane, Raycaster, ShaderMaterial, Sprite, SpriteMaterial, Vector2, Vector3 } from "three";
import { VoidVolume, type AssemblySolid } from "@/components/site/cluster-assembly-layer";
import { SiteContextLayer } from "@/components/enclosure/site-context-layer";
import { RENDER_GROUP_SCALE, placePerspective, storedToWorld, type SiteFrame } from "@/lib/skill5/render-frame";
import context from "@/data/skill5/herald-site.json";
import type { SiteContext } from "@/lib/skill5/site-model";
import { SOLID_SUPPORT_SPAN, createGrowth, readGrowth, stepGrowth, type GrowthSnapshot, type GrowthState } from "@/lib/enclosure/growth";
import { buildPorousEnvelope, advanceSlime, fillEnvelopeReveal } from "@/lib/enclosure/porous-envelope";
import { buildSecondaryEnclosure, type RoomVolume } from "@/lib/enclosure/derived-enclosure";
import { pocketSeeds, type ProgramSample } from "@/lib/enclosure/program-zoning";
import { CATEGORY_OPENNESS, defaultOpenness, OPENNESS_RANGES, type ProgramAssignment } from "@/lib/enclosure/program-assignment";
import type { ExteriorSurface, PackedSubstrate } from "@/lib/enclosure/substrate";
import type { VeilRelaxation } from "@/lib/enclosure/veil";
import assignmentSeed from "@/data/skill5/enclosure-program-assignment-v1.json";
import type { EnclosureLayerState } from "@/components/enclosure/enclosure-layers";

const STEP_MS = 110;
const ASSIGNMENT_SEED = assignmentSeed as ProgramAssignment;

export function EnclosureView({
  layers,
  onGrowthHint,
}: {
  layers: EnclosureLayerState;
  onGrowthHint?: (ready: boolean) => void;
}) {
  const {
    showSolid,
    showVoid,
    showEnclosure,
    showGrowth,
    showSite,
    showSupport,
    showSection,
    showZoning,
    showSecondary,
    showDegree,
  } = layers;
  const [packed, setPacked] = useState<PackedSubstrate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [growth, setGrowth] = useState<GrowthState | null>(null);
  const [span, setSpan] = useState<Float32Array | null>(null);
  const [snap, setSnap] = useState<GrowthSnapshot | null>(null);
  const [playing, setPlaying] = useState(false);
  const [revision, setRevision] = useState(0);
  const [veil, setVeil] = useState<VeilRelaxation | null>(null);
  const [veilFrame, setVeilFrame] = useState(0);
  const [relaxing, setRelaxing] = useState(false);
  const [bodies, setBodies] = useState<DisplayBodies | null>(null);
  const [degreeRoom, setDegreeRoom] = useState<string | null>(null);
  const [openness, setOpenness] = useState<Record<string, number>>({});
  const [secondaryNote, setSecondaryNote] = useState<string>("");
  const [programSamples, setProgramSamples] = useState<ProgramSample[]>([]);
  const [assignment, setAssignment] = useState<ProgramAssignment | null>(null);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const [isolate, setIsolate] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const stamp = useRef(0);

  useEffect(() => {
    let live = true;
    void fetch("/api/enclosure/substrate")
      .then(async (response) => {
        const body = await response.json() as PackedSubstrate & { error?: string };
        if (!response.ok) throw new Error(body.error || "The enclosure substrate could not be built.");
        return body;
      })
      .then((body) => {
        if (!live) return;
        const surface = unpackSurface(body);
        const next = createGrowth(surface, body.seeds, unpackOpenness(body, surface.faceCount), unpackSpan(body, surface.faceCount));
        setPacked(body);
        setSpan(unpackSpan(body, surface.faceCount));
        setGrowth(next);
        setSnap(readGrowth(next));
      })
      .catch((reason: unknown) => {
        if (live) setError(reason instanceof Error ? reason.message : "The enclosure substrate could not be built.");
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    void fetch("/api/enclosure/bodies")
      .then(async (response) => {
        const body = await response.json() as DisplayBodies & { error?: string };
        if (!response.ok) throw new Error(body.error || "The enclosure display bodies could not be loaded.");
        return body;
      })
      .then((body) => {
        if (live) setBodies(body);
      })
      .catch(() => {
        if (live) setBodies({ solids: [], voidMesh: null });
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if ((!showZoning && !showSecondary) || assignment || assignmentError) return;
    setAssignment(ASSIGNMENT_SEED);
  }, [assignment, assignmentError, showSecondary, showZoning]);

  useEffect(() => {
    onGrowthHint?.(Boolean(snap && snap.step === 0 && !snap.finished));
  }, [onGrowthHint, snap]);

  async function moveRoom(occupancyId: string, roomId: string | null) {
    const response = await fetch("/api/enclosure/program-assignment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ occupancyId, roomId }),
    });
    const body = await response.json() as ProgramAssignment & { error?: string };
    if (response.ok && body.clusters) setAssignment(body);
  }

  useEffect(() => {
    let live = true;
    void fetch("/api/enclosure/program-zoning")
      .then(async (response) => response.json() as Promise<{ samples?: ProgramSample[] }>)
      .then((body) => {
        if (!live) return;
        setProgramSamples(body.samples ?? []);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!playing || !growth) return undefined;
    const timer = window.setInterval(() => {
      const next = stepGrowth(growth);
      stamp.current = performance.now();
      setSnap(next);
      setRevision((value) => value + 1);
      if (next.finished) setPlaying(false);
    }, STEP_MS);
    return () => window.clearInterval(timer);
  }, [playing, growth, span]);

  useEffect(() => {
    if (!relaxing || !veil) return undefined;
    const last = veil.frames.length - 1;
    const frame = { current: veilFrame };
    const timer = window.setInterval(() => {
      const next = Math.min(frame.current + 1, last);
      frame.current = next;
      setVeilFrame(next);
      if (next >= last) setRelaxing(false);
    }, 240);
    return () => window.clearInterval(timer);
  }, [relaxing, veil, veilFrame]);

  const play = () => {
    if (!growth || growth.finished) return;
    // First step immediately so growth is visible as soon as Play is pressed.
    if (growth.step === 0) {
      const next = stepGrowth(growth);
      stamp.current = performance.now();
      setSnap(next);
      setRevision((value) => value + 1);
      if (next.finished) {
        setPlaying(false);
        return;
      }
    }
    stamp.current = performance.now();
    setPlaying(true);
  };
  const pause = () => {
    setPlaying(false);
    setRelaxing(false);
  };
  const stepOnce = () => {
    if (playing) return;
    if (!growth || growth.finished) return;
    const next = stepGrowth(growth);
    stamp.current = performance.now();
    setSnap(next);
    setRevision((value) => value + 1);
    if (next.finished) setPlaying(false);
  };
  const reset = () => {
    if (!packed) return;
    const surface = unpackSurface(packed);
    const next = createGrowth(surface, packed.seeds, unpackOpenness(packed, surface.faceCount), span ?? undefined);
    stamp.current = performance.now();
    setGrowth(next);
    setSnap(readGrowth(next));
    setPlaying(false);
    setVeil(null);
    setVeilFrame(0);
    setRelaxing(false);
    setRevision((value) => value + 1);
  };

  return (
    <div className="site-frame" data-enclosure-test="true">
      <header className="site-frame-bar">
        <div className="site-frame-name">
          <h2 className="site-subtitle">Enclosure</h2>
          <p className="site-note">Test · clusters + habitable void</p>
        </div>
        <div className="site-pages">
          <button type="button" onClick={play} disabled={!growth || playing || Boolean(snap?.finished)}>Play</button>
          <button type="button" onClick={pause} disabled={!playing}>Pause</button>
          <button type="button" onClick={stepOnce} disabled={!growth || playing || Boolean(snap?.finished)}>Step</button>
          <button type="button" onClick={reset} disabled={!growth}>Reset</button>
        </div>
      </header>
      <div className="site-viewport">
        {error ? <p className="site-note">{error}</p> : null}
        {!growth && !error ? <p className="site-note">Extracting the outermost exterior…</p> : null}
        {growth && snap ? (
          <Crawl
            growth={growth}
            revision={revision}
            playing={playing}
            bodies={bodies}
            showSolid={showSolid}
            showVoid={showVoid}
            showEnclosure={showEnclosure}
            showGrowth={showGrowth}
            showSite={showSite}
            showSupport={showSupport}
            showSection={showSection}
            showZoning={showZoning}
            showSecondary={showSecondary}
            showDegree={showDegree}
            programSamples={programSamples}
            assignment={assignment}
            assignmentError={assignmentError}
            openness={openness}
            degreeRoom={degreeRoom}
            isolate={isolate}
            onSelect={setSelectedId}
            onPockets={() => undefined}
            onSecondary={setSecondaryNote}
            span={span}
          />
        ) : null}
        {showSecondary && secondaryNote ? <p className="site-note site-enclosure-secondary">{secondaryNote}</p> : null}
        {showSecondary && showDegree ? (
          <DegreePanel
            openness={openness}
            room={degreeRoom}
            onOpenness={(id, value) => setOpenness((current) => ({ ...current, [id]: value }))}
            onRoom={setDegreeRoom}
          />
        ) : null}
        {showZoning ? (
          <AssignmentLegend
            assignment={assignment}
            error={assignmentError}
            isolate={isolate}
            selectedId={selectedId}
            onIsolate={setIsolate}
            onAssign={moveRoom}
          />
        ) : null}
        {snap ? <p className="site-note site-enclosure-status">{statusText(snap)}</p> : null}
      </div>
    </div>
  );
}

function statusText(snap: GrowthSnapshot) {
  const coverage = `${snap.coverage.toFixed(1)}% of the exterior`;
  const split = `solid ${snap.solidCoverage.toFixed(1)}% · void ${snap.voidCoverage.toFixed(1)}%`;
  if (snap.step === 0) return `Three lobby seeds · ready · ${split}`;
  if (snap.finished) return `${coverage} · ${split} · thin coat on the clusters · one porous envelope across the void`;
  if (snap.merged) return `${coverage} · ${split} · slime spreading · opening across the void`;
  const met = [snap.pairs.publicPrivate, snap.pairs.publicExperimental, snap.pairs.privateExperimental].filter(Boolean).length;
  if (met === 0) return `${coverage} · ${split} · three branches`;
  return `${coverage} · ${split} · ${met} of 3 branch pairs have met`;
}

const SLIME_NOISE = `
float slimeHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float slimeNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(slimeHash(i), slimeHash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(slimeHash(i + vec3(0.0, 1.0, 0.0)), slimeHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(slimeHash(i + vec3(0.0, 0.0, 1.0)), slimeHash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(slimeHash(i + vec3(0.0, 1.0, 1.0)), slimeHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}
float slimeFbm(vec3 p) {
  float value = 0.0;
  float weight = 0.56;
  for (int octave = 0; octave < 3; octave++) {
    value += weight * slimeNoise(p);
    p = p * 2.17 + vec3(7.1, 3.4, 11.2);
    weight *= 0.48;
  }
  return value;
}
`;

const SLIME_SHADE = `
vec3 slimeShade(vec3 n, vec3 world, float fresh) {
  vec3 key = normalize(vec3(0.32, 0.86, 0.22));
  vec3 fill = normalize(vec3(-0.4, 0.15, -0.35));
  vec3 viewDir = normalize(cameraPosition - world);
  float ndl = dot(n, key);
  float wrap = clamp(ndl * 0.42 + 0.34, 0.0, 1.0);
  float sky = clamp(n.y * 0.4 + 0.42, 0.0, 1.0);
  float bounce = clamp(dot(n, fill) * 0.5 + 0.5, 0.0, 1.0);
  float cavity = clamp(wrap * 0.48 + sky * 0.34 + bounce * 0.18, 0.0, 1.0);
  vec3 pale = vec3(0.72, 0.725, 0.71);
  vec3 shade = vec3(0.34, 0.352, 0.342);
  vec3 color = mix(shade, pale, wrap);
  color *= mix(0.36, 1.0, cavity);
  vec3 halfDir = normalize(key + viewDir);
  float spec = pow(max(dot(n, halfDir), 0.0), mix(28.0, 46.0, fresh));
  color += vec3(0.88, 0.89, 0.87) * spec * mix(0.028, 0.08, fresh);
  return color;
}
`;

const ENVELOPE_VERT = `
  attribute float aCover;
  attribute float aAge;
  attribute float aPore;
  attribute float aRim;
  attribute float aSpan;
  varying float vCover;
  varying float vAge;
  varying float vPore;
  varying float vRim;
  varying float vSpan;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    vec3 n = normalize(normal);
    float front = 1.0 - smoothstep(0.22, 0.94, aCover);
    // Thin settled veil on clusters; membrane keeps a light outward lift for branching.
    float across = clamp(aSpan, 0.0, 1.0);
    float veil = mix(0.03, 0.28, smoothstep(0.12, 0.78, across));
    vec3 placed = position + n * front * veil;
    vCover = aCover;
    vAge = aAge;
    vPore = aPore;
    vRim = aRim;
    vSpan = aSpan;
    vNormal = normalize(normalMatrix * n);
    vWorld = (modelMatrix * vec4(placed, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(placed, 1.0);
  }
`;

// White enclosure shade. The shell stays lit so the form reads.
const CLUSTER_WHITE = `
vec3 clusterWhite(vec3 n) {
  vec3 normal = normalize(n);
  if (dot(normal, vec3(0.0, 0.0, 1.0)) < 0.0) normal = -normal;
  float lambert = clamp(dot(normal, normalize(vec3(0.42, 0.74, 0.52))), 0.0, 1.0);
  float shadeLit = 0.38 + lambert * 0.24;
  vec3 body = vec3(1.0) * shadeLit;
  float crease = smoothstep(0.5, 0.95, length(fwidth(normal))) * 0.22;
  return mix(body, vec3(0.96), crease);
}
`;

const ENCLOSURE_SHADE = `
${CLUSTER_WHITE}
vec3 enclosureShade(vec3 n, vec3 world) {
  return clusterWhite(n);
}
float enclosureFront(float cover, vec3 world) {
  float band = smoothstep(0.08, 0.9, cover);
  float grain = slimeNoise(world * 0.05);
  return band + (grain - 0.5) * 0.08;
}
`;

const ENVELOPE_FRAG = `
  precision highp float;
  varying float vCover;
  varying float vAge;
  varying float vPore;
  varying float vRim;
  varying float vSpan;
  varying vec3 vNormal;
  varying vec3 vWorld;
  ${SLIME_NOISE}
  ${ENCLOSURE_SHADE}
  uniform float uClip;
  uniform vec3 uClipOrigin;
  uniform vec3 uClipNormal;
  void main() {
    if (uClip > 0.5 && dot(vWorld - uClipOrigin, uClipNormal) > 0.0) discard;
    if (enclosureFront(vCover, vWorld) < 0.46) discard;
    float opened = smoothstep(0.42, 1.0, vAge);
    float threshold = mix(1.2, 0.58, opened);
    if (vRim > 0.5 && opened < 0.5) discard;
    if (vRim < 0.5 && vPore > threshold) discard;
    gl_FragColor = vec4(enclosureShade(normalize(vNormal), vWorld), 1.0);
  }
`;

const COAT_VERT = `
  attribute float aCrawl;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying float vCrawl;
  void main() {
    vec3 n = normalize(normal);
    float grown = smoothstep(0.3, 1.0, aCrawl);
    // Crawl as a thin veil that settles onto the cluster.
    float bead = mix(0.16, 0.05, grown);
    vec3 placed = position + n * bead;
    vNormal = normalize(normalMatrix * n);
    vWorld = (modelMatrix * vec4(placed, 1.0)).xyz;
    vCrawl = aCrawl;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(placed, 1.0);
  }
`;

const COAT_FRAG = `
  precision highp float;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying float vCrawl;
  ${SLIME_NOISE}
  ${ENCLOSURE_SHADE}
  void main() {
    if (enclosureFront(vCrawl, vWorld) < 0.46) discard;
    gl_FragColor = vec4(enclosureShade(normalize(vNormal), vWorld), 1.0);
  }
`;

const SECONDARY_VERT = `
  attribute vec3 aInk;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying vec3 vInk;
  void main() {
    vInk = aInk;
    vNormal = normalize(normalMatrix * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SECONDARY_FRAG = `
  precision highp float;
  uniform float uClip;
  uniform float uDegree;
  uniform vec3 uClipOrigin;
  uniform vec3 uClipNormal;
  varying vec3 vNormal;
  varying vec3 vWorld;
  varying vec3 vInk;
  ${SLIME_NOISE}
  ${ENCLOSURE_SHADE}
  void main() {
    if (uClip > 0.5 && dot(vWorld - uClipOrigin, uClipNormal) > 0.0) discard;
    vec3 silver = enclosureShade(normalize(vNormal), vWorld);
    // Degree only tints the pipes — full program ink was reading as flat color patches.
    gl_FragColor = vec4(mix(silver, vInk, uDegree * 0.42), 1.0);
  }
`;

const SOLID_VERT = `
  attribute float aCrawl;
  attribute float aExterior;
  attribute vec3 aProgram;
  varying float vHide;
  varying vec3 vWorld;
  varying vec3 vProgram;
  varying vec3 vNormal;
  void main() {
    vHide = step(0.5, aExterior) * step(0.86, aCrawl);
    vProgram = aProgram;
    vNormal = normalize(normalMatrix * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SOLID_FRAG = `
  precision highp float;
  uniform float uClip;
  uniform float uZoning;
  uniform float uShowSolid;
  uniform float uAssigned;
  uniform float uUseRoom;
  uniform float uFade;
  uniform vec3 uRoom;
  uniform vec3 uClipOrigin;
  uniform vec3 uClipNormal;
  varying float vHide;
  varying vec3 vWorld;
  varying vec3 vProgram;
  varying vec3 vNormal;
  ${CLUSTER_WHITE}
  void main() {
    if (uShowSolid < 0.5 && vHide > 0.5) discard;
    if (uClip > 0.5 && dot(vWorld - uClipOrigin, uClipNormal) > 0.0) discard;
    if (uZoning > 0.5 && uFade < 0.5) discard;
    if (uFade <= 0.001) discard;
    vec3 roomInk = mix(vec3(0.718, 0.698, 0.667), uRoom, uAssigned);
    vec3 zoned = mix(vProgram, roomInk, uUseRoom);
    vec3 ink = mix(clusterWhite(vNormal), zoned, uZoning);
    gl_FragColor = vec4(ink, clamp(uFade, 0.0, 1.0));
  }
`;

function solidsFrom(bodies: DisplayBodies | null) {
  return (bodies?.solids ?? []).map((mesh) => {
    const geometry = new BufferGeometry();
    const positions = decodeF32(mesh.positions);
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setIndex(new BufferAttribute(decodeU32(mesh.indices), 1));
    geometry.computeVertexNormals();
    const ink = mesh.programColor ? decodeF32(mesh.programColor) : null;
    const colors = ink && ink.length === positions.length ? ink : new Float32Array(positions.length).fill(1);
    geometry.setAttribute("aProgram", new BufferAttribute(colors, 3));
    geometry.userData = { occupancyId: mesh.occupancyId ?? "", zoneId: mesh.zoneId ?? "", zoneName: mesh.zoneName ?? "", zoneKind: mesh.zoneKind ?? "" };
    return geometry;
  });
}

function seatCoat(smoothed: Float32Array, source: Float32Array, faces: Int32Array) {
  for (let vertex = 0; vertex < faces.length; vertex += 1) {
    if (faces[vertex] >= 0) continue;
    const at = vertex * 3;
    smoothed[at] = source[at];
    smoothed[at + 1] = source[at + 1];
    smoothed[at + 2] = source[at + 2];
  }
}

function buildCoat(geometry: BufferGeometry, surface: ExteriorSurface, span: Float32Array | null) {
  const source = geometry.getAttribute("position").array as Float32Array;
  const index = geometry.getIndex();
  const indices = index ? Uint32Array.from(index.array) : new Uint32Array();
  const faces = bindCoatFaces(source, surface, span);
  const smoothed = new Float32Array(source);
  if (indices.length > 0) softenDisplayedShell(smoothed, indices, 16, 4.5, false, 1.1);
  seatCoat(smoothed, source, faces);
  const coat = new BufferGeometry();
  coat.setAttribute("position", new BufferAttribute(smoothed, 3));
  coat.setIndex(new BufferAttribute(indices, 1));
  coat.computeVertexNormals();
  coat.setAttribute("aCrawl", new BufferAttribute(new Float32Array(smoothed.length / 3), 1));
  geometry.setAttribute("aCrawl", new BufferAttribute(new Float32Array(source.length / 3), 1));
  const exterior = new Float32Array(source.length / 3);
  for (let vertex = 0; vertex < faces.length; vertex += 1) exterior[vertex] = faces[vertex] >= 0 ? 1 : 0;
  geometry.setAttribute("aExterior", new BufferAttribute(exterior, 1));
  return { geometry: coat, faces, solid: geometry };
}

function paintCoatCrawl(
  coat: { geometry: BufferGeometry; faces: Int32Array; solid: BufferGeometry },
  growth: GrowthState,
) {
  const crawl = coat.geometry.getAttribute("aCrawl");
  const solidCrawl = coat.solid.getAttribute("aCrawl");
  const values = crawl.array as Float32Array;
  const solidValues = solidCrawl.array as Float32Array;
  const { covered, coveredAt, deposit, step } = growth;
  for (let vertex = 0; vertex < coat.faces.length; vertex += 1) {
    const face = coat.faces[vertex];
    if (face < 0) {
      values[vertex] = 0;
      solidValues[vertex] = 0;
      continue;
    }
    const strength = deposit[face] ?? 0;
    const on = covered[face] || strength >= 0.08;
    if (!on) {
      values[vertex] = 0;
      solidValues[vertex] = 0;
      continue;
    }
    const age = coveredAt[face] >= 0 ? step - coveredAt[face] : 0;
    const body = Math.min(1, Math.max(covered[face] ? 0.72 : 0, strength / 2.2));
    const leading = age <= 8 ? (1 - age / 9) * 0.35 : 0;
    const value = Math.min(1, body + leading);
    values[vertex] = value;
    solidValues[vertex] = value;
  }
  crawl.needsUpdate = true;
  solidCrawl.needsUpdate = true;
}

const SUPPORT_VERT = `
  attribute float aSupport;
  attribute float aCovered;
  varying float vSupport;
  varying float vCovered;
  void main() {
    vSupport = aSupport;
    vCovered = aCovered;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SUPPORT_FRAG = `
  precision highp float;
  varying float vSupport;
  varying float vCovered;
  void main() {
    vec3 solid = vec3(1.0, 1.0, 1.0);
    vec3 across = vec3(0.2, 0.78, 0.74);
    vec3 color = mix(solid, across, step(0.5, vSupport));
    gl_FragColor = vec4(color * mix(0.22, 1.0, step(0.5, vCovered)), 1.0);
  }
`;

function buildSupportMesh(surface: ExteriorSurface, span: Float32Array | null) {
  const count = surface.faceCount;
  const positions = new Float32Array(count * 18);
  const support = new Float32Array(count * 6);
  const covered = new Float32Array(count * 6);
  const quad = [0, 1, 2, 0, 2, 3];
  for (let face = 0; face < count; face += 1) {
    const corner = face * 12;
    const kind = (span?.[face] ?? 0) < SOLID_SUPPORT_SPAN ? 0 : 1;
    for (let vertex = 0; vertex < 6; vertex += 1) {
      const source = quad[vertex];
      const at = (face * 6 + vertex) * 3;
      positions[at] = surface.corners[corner + source * 3];
      positions[at + 1] = surface.corners[corner + source * 3 + 1];
      positions[at + 2] = surface.corners[corner + source * 3 + 2];
      support[face * 6 + vertex] = kind;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aSupport", new BufferAttribute(support, 1));
  geometry.setAttribute("aCovered", new BufferAttribute(covered, 1));
  return geometry;
}

function bindCoatFaces(positions: Float32Array, surface: ExteriorSurface, span: Float32Array | null) {
  const faces = new Int32Array(positions.length / 3).fill(-1);
  if (!span) return faces;
  const cell = 8;
  const buckets = new Map<string, number[]>();
  for (let face = 0; face < surface.faceCount; face += 1) {
    if ((span[face] ?? 1) > 0.55) continue;
    const x = surface.centers[face * 3];
    const y = surface.centers[face * 3 + 1];
    const z = surface.centers[face * 3 + 2];
    const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${Math.floor(z / cell)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    if (list.length < 24) list.push(face);
  }
  for (let vertex = 0; vertex < faces.length; vertex += 1) {
    const x = positions[vertex * 3];
    const y = positions[vertex * 3 + 1];
    const z = positions[vertex * 3 + 2];
    const ix = Math.floor(x / cell);
    const iy = Math.floor(y / cell);
    const iz = Math.floor(z / cell);
    let best = 5 * 5;
    let chosen = -1;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const list = buckets.get(`${ix + dx}:${iy + dy}:${iz + dz}`);
          if (!list) continue;
          for (let index = 0; index < list.length; index += 1) {
            const face = list[index];
            const distance = (surface.centers[face * 3] - x) ** 2
              + (surface.centers[face * 3 + 1] - y) ** 2
              + (surface.centers[face * 3 + 2] - z) ** 2;
            if (distance >= best) continue;
            best = distance;
            chosen = face;
          }
        }
      }
    }
    faces[vertex] = chosen;
  }
  return faces;
}

function ignoreRaycast() {
  return undefined;
}

function labelSprite(name: string, tag: string, color: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 768;
  canvas.height = 160;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.font = "600 46px sans-serif";
    ctx.fillText(name.toUpperCase(), 384, 58);
    ctx.font = "500 28px sans-serif";
    ctx.fillText(tag.toUpperCase(), 384, 112);
  }
  const texture = new CanvasTexture(canvas);
  const material = new SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new Sprite(material);
  sprite.scale.set(84, 17.5, 1);
  return sprite;
}

function RoomLabels({ assignment, isolate }: { assignment: ProgramAssignment; isolate: string | null }) {
  const sprites = useMemo(() => assignment.clusters.flatMap((cluster) => {
    if (!cluster.roomId || (isolate && isolate !== cluster.roomId)) return [];
    const room = assignment.rooms.find((item) => item.id === cluster.roomId);
    const sprite = labelSprite(room?.name ?? cluster.roomId, cluster.occupancyId, room?.color ?? "#b7b2aa");
    sprite.position.set(cluster.centroid[0], cluster.centroid[1] + 8, cluster.centroid[2]);
    return [sprite];
  }), [assignment, isolate]);
  useEffect(() => () => {
    for (const sprite of sprites) {
      sprite.material.map?.dispose();
      sprite.material.dispose();
    }
  }, [sprites]);
  return sprites.map((sprite, index) => <primitive key={index} object={sprite} />);
}

function DegreePanel({
  openness,
  room,
  onOpenness,
  onRoom,
}: {
  openness: Record<string, number>;
  room: string | null;
  onOpenness: (id: string, value: number) => void;
  onRoom: (id: string | null) => void;
}) {
  const rows = [...OPENNESS_RANGES, ...CATEGORY_OPENNESS];
  return (
    <div className="site-enclosure-degree">
      <p className="site-note">Open pocket area. The band is the target. Assignments stay editable.</p>
      {rows.map((item) => {
        const value = openness[item.id] ?? defaultOpenness(item.id);
        return (
          <label key={item.id}>
            <button type="button" aria-pressed={room === item.id} onClick={() => onRoom(room === item.id ? null : item.id)}>
              {item.name}
            </button>
            <span>{Math.round(value * 100)}% · {Math.round(item.min * 100)}–{Math.round(item.max * 100)}</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(value * 100)}
              onChange={(event) => onOpenness(item.id, Number(event.target.value) / 100)}
            />
          </label>
        );
      })}
    </div>
  );
}

function AssignmentLegend({
  assignment,
  error,
  isolate,
  selectedId,
  onIsolate,
  onAssign,
}: {
  assignment: ProgramAssignment | null;
  error: string | null;
  isolate: string | null;
  selectedId: string | null;
  onIsolate: (roomId: string | null) => void;
  onAssign: (occupancyId: string, roomId: string | null) => void;
}) {
  const selected = assignment?.clusters.find((cluster) => cluster.occupancyId === selectedId) ?? null;
  const choices = selected ? assignment?.rooms.filter((room) => selected.kinds.includes(room.kind)) ?? [] : [];
  return (
    <div className="site-enclosure-legend">
      <p className="site-note">Assignments stay editable. The secondary enclosure reads the room behind each surface. {assignment ? `${assignment.emptyZones} empty zoning regions stay unassigned.` : "Empty zoning regions stay unassigned."}</p>
      {error ? <p className="site-note">{error}</p> : null}
      {!assignment && !error ? <p className="site-note">Scoring the placed clusters.</p> : null}
      {assignment?.rooms.map((room) => (
        <button key={room.id} type="button" aria-pressed={isolate === room.id} onClick={() => onIsolate(isolate === room.id ? null : room.id)}>
          <i style={{ background: room.color }} />
          {room.name} · {room.count}
        </button>
      ))}
      {selected ? (
        <div className="site-enclosure-adjust">
          <p className="site-note">{selected.occupancyId}. {selected.reason}</p>
          {choices.map((room) => (
            <button key={room.id} type="button" aria-pressed={selected.roomId === room.id} onClick={() => onAssign(selected.occupancyId, room.id)}>
              {room.name}
            </button>
          ))}
          <button type="button" onClick={() => onAssign(selected.occupancyId, null)}>Clear</button>
        </div>
      ) : <p className="site-note">Select a volume to move its room. A room can use more than one cluster.</p>}
    </div>
  );
}

function Crawl({
  growth,
  revision,
  playing,
  bodies,
  showSolid,
  showVoid,
  showEnclosure,
  showGrowth,
  showSite,
  showSupport,
  showSection,
  showZoning,
  showSecondary,
  showDegree,
  programSamples,
  assignment,
  assignmentError,
  openness,
  degreeRoom,
  isolate,
  onSelect,
  onPockets,
  onSecondary,
  span,
}: {
  growth: GrowthState;
  revision: number;
  playing: boolean;
  bodies: DisplayBodies | null;
  showSolid: boolean;
  showVoid: boolean;
  showEnclosure: boolean;
  showGrowth: boolean;
  showSite: boolean;
  showSupport: boolean;
  showSection: boolean;
  showZoning: boolean;
  showSecondary: boolean;
  showDegree: boolean;
  programSamples: ProgramSample[];
  assignment: ProgramAssignment | null;
  assignmentError: string | null;
  openness: Record<string, number>;
  degreeRoom: string | null;
  isolate: string | null;
  onSelect: (occupancyId: string) => void;
  onPockets: (note: string) => void;
  onSecondary: (note: string) => void;
  span: Float32Array | null;
}) {
  const bounds = useMemo(() => boundsOf(growth.surface), [growth]);
  const clipOrigin = useMemo(() => {
    const world = storedToWorld(bounds.center.x, bounds.center.y, bounds.center.z);
    return new Vector3(world.x, world.y, world.z);
  }, [bounds]);
  const clipNormal = useMemo(() => new Vector3(1, 0, 0), []);
  const coats = useMemo(() => solidsFrom(bodies).map((geometry) => buildCoat(geometry, growth.surface, span)), [bodies, growth.surface, span]);
  const envelope = useMemo(() => {
    if (!span) return null;
    const built = buildPorousEnvelope(growth.surface, growth.openness, span, growth.seeds.map((seed) => seed.point));
    if (!built) return null;
    const positions = new Float32Array(built.positions);
    calmDisplayedShell(positions, built.indices, built.span);
    // Second pass: fill and flatten cluster-backed bumps; network spans stay pinned.
    evenClusterEnclosure(positions, built.indices, built.span);
    const normals = new Float32Array(built.normals.length);
    writeShellNormals(positions, built.indices, normals);
    settleDisplayedVeil(positions, normals, built.span);
    writeShellNormals(positions, built.indices, normals);
    return { ...built, positions, normals };
  }, [growth, span]);
  const supportGeometry = useMemo(() => buildSupportMesh(growth.surface, span), [growth.surface, span]);
  const onlyKey = showDegree ? degreeRoom : null;
  const secondary = useMemo(() => {
    if (!showSecondary || !envelope) return null;
    if (assignmentError) return { geometry: null, summary: assignmentError };
    if (!assignment || programSamples.length === 0) return { geometry: null, summary: "Reading the room assignment." };
    const volumes: RoomVolume[] = (assignment?.clusters ?? []).map((cluster) => ({
      key: cluster.roomId ?? cluster.kinds[0] ?? "unassigned",
      min: cluster.min,
      max: cluster.max,
    }));
    const built = buildSecondaryEnclosure(envelope, programSamples, growth.seeds.map((seed) => seed.point), volumes, openness, onlyKey);
    if (built.positions.length < 9) return { geometry: null, summary: built.summary };
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(built.positions, 3));
    geometry.setAttribute("normal", new BufferAttribute(built.normals, 3));
    const ink = built.colors.length === built.positions.length ? built.colors : new Float32Array(built.positions.length).fill(0.8);
    geometry.setAttribute("aInk", new BufferAttribute(ink, 3));
    geometry.setIndex(new BufferAttribute(built.indices, 1));
    return { geometry, summary: built.summary };
  }, [assignment, assignmentError, envelope, growth.seeds, onlyKey, openness, programSamples, showSecondary]);
  const envelopeGeometry = useMemo(() => {
    if (!envelope) return null;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(envelope.positions, 3));
    geometry.setAttribute("normal", new BufferAttribute(envelope.normals, 3));
    geometry.setAttribute("aPore", new BufferAttribute(envelope.pore, 1));
    geometry.setAttribute("aRim", new BufferAttribute(envelope.rim, 1));
    geometry.setAttribute("aSpan", new BufferAttribute(envelope.span, 1));
    geometry.setAttribute("aCover", new BufferAttribute(new Float32Array(envelope.vertexCount), 1));
    geometry.setAttribute("aAge", new BufferAttribute(new Float32Array(envelope.vertexCount), 1));
    geometry.setIndex(new BufferAttribute(envelope.indices, 1));
    return geometry;
  }, [envelope]);

  const voidSolid = useMemo<AssemblySolid | null>(() => {
    if (!bodies?.voidMesh) return null;
    return {
      id: "habitable-void",
      positions: decodeF32(bodies.voidMesh.positions),
      indices: decodeU32(bodies.voidMesh.indices),
      color: "#0f7377",
      opacity: 1,
    };
  }, [bodies]);
  // Enclosure appears once Play / Step has begun — not before.
  const growthStarted = playing || growth.step > 0 || growth.finished;
  // Secondary tubes wait until the organism finishes so Play still shows growth, not pocket divisions.
  const secondaryVisible = growth.finished && showSecondary && !showSupport;
  // One cohesive membrane during growth and after — never hide it for secondary.
  const skinVisible = growthStarted && (showEnclosure || (showGrowth && !showZoning));
  const coatVisible = growthStarted && showGrowth && !growth.finished && !showSupport && !showZoning;
  const supportVisible = growthStarted && showSupport;
  const stacked = [showSolid, showVoid, skinVisible].filter(Boolean).length > 1;

  useLayoutEffect(() => {
    // Always keep the slime body in sync with growth steps (seeds must init at step 0).
    if (envelope) advanceSlime(envelope, growth);
    for (const coat of coats) {
      paintCoatCrawl(coat, growth);
    }
    if (envelope && envelopeGeometry && growthStarted) {
      const cover = envelopeGeometry.getAttribute("aCover");
      const age = envelopeGeometry.getAttribute("aAge");
      fillEnvelopeReveal(envelope, growth.step, cover.array as Float32Array, age.array as Float32Array);
      cover.needsUpdate = true;
      age.needsUpdate = true;
    }
    if (supportVisible && supportGeometry) {
      const covered = supportGeometry.getAttribute("aCovered");
      const values = covered.array as Float32Array;
      for (let face = 0; face < growth.surface.faceCount; face += 1) {
        const flag = growth.covered[face] ? 1 : 0;
        const base = face * 6;
        for (let vertex = 0; vertex < 6; vertex += 1) values[base + vertex] = flag;
      }
      covered.needsUpdate = true;
    }
  }, [coats, envelope, envelopeGeometry, growth, growthStarted, revision, span, supportGeometry, supportVisible]);

  useEffect(() => {
    if (!envelope) return undefined;
    const seeds = pocketSeeds(envelope);
    let live = true;
    void fetch("/api/enclosure/program-zoning", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pockets: seeds }),
    })
      .then(async (response) => response.json() as Promise<{ pockets?: unknown[]; unassignedPockets?: number; error?: string }>)
      .then((body) => {
        if (!live || body.error || !body.pockets) return;
        onPockets(`${body.pockets.length} pockets · ${body.unassignedPockets ?? 0} without a program behind them`);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [envelope, onPockets]);

  useEffect(() => {
    if (!showSecondary) return;
    onSecondary(secondary?.summary ?? "Program map is still loading.");
  }, [onSecondary, secondary, showSecondary]);

  return (
    <Canvas
      className="site-canvas"
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: false }}
      camera={{ fov: 30, near: 0.4, far: 50000, position: [0, 0, 1] }}
      onCreated={(state) => {
        state.gl.setClearColor(new Color("#000000"));
        state.gl.toneMapping = NoToneMapping;
      }}
    >
      <Orbit bounds={bounds} reveal={showSite} />
      <ambientLight intensity={0.72} />
      <directionalLight position={[120, 180, 60]} intensity={0.85} />
      <group scale={RENDER_GROUP_SCALE}>
      {showSite ? <SiteContextLayer /> : null}
      {showZoning && !showSupport && assignment ? <RoomLabels assignment={assignment} isolate={isolate} /> : null}
      {(showSolid || showZoning) && !supportVisible ? coats.map((coat, index) => {
        const occupancyId = (coat.solid.userData as { occupancyId?: string }).occupancyId ?? "";
        const placed = assignment?.clusters.find((cluster) => cluster.occupancyId === occupancyId) ?? null;
        const room = placed?.roomId ? assignment?.rooms.find((item) => item.id === placed.roomId) ?? null : null;
        const hidden = Boolean(isolate && room?.id !== isolate);
        return (
        <mesh key={`solid-${index}`} geometry={coat.solid} frustumCulled={false} onClick={(event) => {
          if (!showZoning) return;
          event.stopPropagation();
          if (occupancyId) onSelect(occupancyId);
        }}>
          <shaderMaterial
            key={showSection ? "solid-section" : "solid-full"}
            vertexShader={SOLID_VERT}
            fragmentShader={SOLID_FRAG}
            toneMapped={false}
            side={DoubleSide}
            uniforms={{
              uClip: { value: showSection ? 1 : 0 },
              uZoning: { value: showZoning ? 1 : 0 },
              uShowSolid: { value: 1 },
              uAssigned: { value: room ? 1 : 0 },
              uUseRoom: { value: assignment ? 1 : 0 },
              uFade: { value: hidden ? 0 : 1 },
              uRoom: { value: new Color(room?.color ?? "#b7b2aa") },
              uClipOrigin: { value: clipOrigin },
              uClipNormal: { value: clipNormal },
            }}
          />
        </mesh>
        );
      }) : null}
      {showVoid && !supportVisible && !showSection && voidSolid ? <VoidVolume solid={voidSolid} alpha={stacked ? 0.72 : 0.92} /> : null}
      {supportVisible && supportGeometry ? (
        <mesh geometry={supportGeometry} frustumCulled={false} renderOrder={15}>
          <shaderMaterial
            vertexShader={SUPPORT_VERT}
            fragmentShader={SUPPORT_FRAG}
            depthWrite
            side={DoubleSide}
            toneMapped={false}
            polygonOffset
            polygonOffsetFactor={-2}
            polygonOffsetUnits={-2}
          />
        </mesh>
      ) : null}
      {coatVisible ? coats.map((coat, index) => (
        <mesh key={`coat-${index}`} geometry={coat.geometry} frustumCulled={false} renderOrder={12} raycast={showZoning ? ignoreRaycast : Mesh.prototype.raycast}>
          <shaderMaterial
            vertexShader={COAT_VERT}
            fragmentShader={COAT_FRAG}
            depthWrite
            side={DoubleSide}
            toneMapped={false}
            polygonOffset
            polygonOffsetFactor={-1}
            polygonOffsetUnits={-1}
          />
        </mesh>
      )) : null}
      {secondaryVisible && secondary?.geometry ? (
        <mesh geometry={secondary.geometry} frustumCulled={false} renderOrder={20} raycast={showZoning ? ignoreRaycast : Mesh.prototype.raycast}>
          <shaderMaterial
            vertexShader={SECONDARY_VERT}
            fragmentShader={SECONDARY_FRAG}
            toneMapped={false}
            side={DoubleSide}
            depthWrite
            depthTest
            polygonOffset
            polygonOffsetFactor={-6}
            polygonOffsetUnits={-6}
            uniforms={{
              uClip: { value: showSection ? 1 : 0 },
              uDegree: { value: showDegree ? 1 : 0 },
              uClipOrigin: { value: clipOrigin },
              uClipNormal: { value: clipNormal },
            }}
          />
        </mesh>
      ) : null}
      {skinVisible && !supportVisible && envelopeGeometry ? (
        <mesh geometry={envelopeGeometry} frustumCulled={false} renderOrder={13}>
          <shaderMaterial
            key={showSection ? "veil-section" : "veil-full"}
            vertexShader={ENVELOPE_VERT}
            fragmentShader={ENVELOPE_FRAG}
            depthWrite
            side={DoubleSide}
            toneMapped={false}
            polygonOffset
            polygonOffsetFactor={-1}
            polygonOffsetUnits={-1}
            uniforms={{
              uClip: { value: showSection ? 1 : 0 },
              uClipOrigin: { value: clipOrigin },
              uClipNormal: { value: clipNormal },
            }}
          />
        </mesh>
      ) : null}
      </group>
    </Canvas>
  );
}

function EnclosureSheet({ veil, frame }: { veil: VeilRelaxation; frame: number }) {
  const links = useMemo(() => shellLinks(veil.indices, veil.frames[0].length / 3), [veil]);
  const shown = useRef<{ veil: VeilRelaxation | null; frames: Float32Array[] }>({ veil: null, frames: [] });
  const geometry = useMemo(() => {
    const next = new BufferGeometry();
    next.setAttribute("position", new BufferAttribute(new Float32Array(veil.frames[0]), 3));
    next.setIndex(new BufferAttribute(veil.indices, 1));
    next.computeVertexNormals();
    return next;
  }, [veil]);
  const materialRef = useRef<ShaderMaterial>(null);
  useLayoutEffect(() => {
    if (shown.current.veil !== veil) shown.current = { veil, frames: [] };
    const index = Math.max(0, Math.min(frame, veil.frames.length - 1));
    if (!shown.current.frames[index]) {
      const copy = new Float32Array(veil.frames[index]);
      softenWithLinks(copy, links, 2, 0.32);
      shown.current.frames[index] = copy;
    }
    const positions = geometry.getAttribute("position");
    const source = shown.current.frames[index];
    (positions.array as Float32Array).set(source);
    positions.needsUpdate = true;
    geometry.computeVertexNormals();
    const reveal = veil.frames.length <= 1 ? 1 : frame / (veil.frames.length - 1);
    const material = materialRef.current;
    if (material) {
      material.uniforms.uReveal.value = reveal;
      material.depthWrite = reveal > 0.82;
    }
  }, [geometry, links, veil, frame]);
  return (
    <mesh geometry={geometry} frustumCulled={false} renderOrder={16}>
      <shaderMaterial
        ref={materialRef}
        vertexShader={MEMBRANE_VERT}
        fragmentShader={MEMBRANE_FRAG}
        uniforms={{ uReveal: { value: 0 } }}
        transparent
        depthWrite={false}
        side={DoubleSide}
        toneMapped={false}
        polygonOffset
        polygonOffsetFactor={-2}
        polygonOffsetUnits={-2}
      />
    </mesh>
  );
}

function SlimeSkin({ slime, stamp, quiet }: { slime: SlimeDisplay; stamp: { current: number }; quiet: boolean }) {
  const materialRef = useRef<ShaderMaterial>(null);
  useFrame(() => {
    const blend = Math.min(1, (performance.now() - stamp.current) / STEP_MS);
    const cover = slime.geometry.getAttribute("aCover");
    const front = slime.geometry.getAttribute("aFront");
    const coverArray = cover.array as Float32Array;
    const frontArray = front.array as Float32Array;
    for (let index = 0; index < coverArray.length; index += 1) {
      coverArray[index] = slime.shownCover[index] + (slime.targetCover[index] - slime.shownCover[index]) * blend;
      frontArray[index] = slime.shownFront[index] + (slime.targetFront[index] - slime.shownFront[index]) * blend;
    }
    cover.needsUpdate = true;
    front.needsUpdate = true;
    const material = materialRef.current;
    if (!material) return;
    material.uniforms.uQuiet.value = quiet ? 1 : 0;
    material.depthWrite = !quiet;
  });
  return (
    <mesh geometry={slime.geometry} frustumCulled={false} renderOrder={14}>
      <shaderMaterial
        ref={materialRef}
        vertexShader={SLIME_VERT}
        fragmentShader={SLIME_FRAG}
        uniforms={{ uQuiet: { value: 0 } }}
        transparent
        depthWrite={false}
        depthTest
        side={DoubleSide}
        toneMapped={false}
        polygonOffset
        polygonOffsetFactor={-4}
        polygonOffsetUnits={-4}
      />
    </mesh>
  );
}

function Orbit({ bounds, reveal }: { bounds: Bounds; reveal: boolean }) {
  const { camera, gl, size } = useThree();
  const target = useRef(new Vector3());
  const placedKey = useRef("");
  const revealRef = useRef(reveal);
  const heldView = useRef<{ position: Vector3; target: Vector3 } | null>(null);
  const maxDistance = Math.max(parcelFrame().span * 6, 5200);

  useLayoutEffect(() => {
    if (!(camera instanceof PerspectiveCamera)) return;
    if (size.width > 1 && size.height > 1) {
      camera.aspect = size.width / size.height;
      camera.updateProjectionMatrix();
    }
    if (size.width < 2) return;
    const aspect = size.width / Math.max(1, size.height);
    const key = `${bounds.center.x.toFixed(1)}:${bounds.center.y.toFixed(1)}:${bounds.center.z.toFixed(1)}:${bounds.radius.toFixed(1)}:${Math.round(size.width)}:${aspect.toFixed(2)}:fit`;
    if (placedKey.current === key) return;
    placedKey.current = key;
    const aim = aimEnclosure(bounds, camera.fov, aspect);
    target.current.copy(aim.target);
    camera.up.set(0, 1, 0);
    camera.position.copy(aim.eye);
    camera.lookAt(target.current);
    // Left library overlays the stage — nudge into the clear band (cap on ultra-wide sheets).
    camera.updateMatrixWorld();
    const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const viewWidth = 2 * Math.tan((camera.fov * Math.PI) / 360) * camera.position.distanceTo(target.current) * camera.aspect;
    const shift = Math.min(viewWidth * 0.1, bounds.radius * 0.55);
    camera.position.addScaledVector(right, shift);
    target.current.addScaledVector(right, shift);
    camera.lookAt(target.current);
  }, [bounds, camera, size.height, size.width]);

  useEffect(() => {
    if (reveal === revealRef.current) return;
    revealRef.current = reveal;
    if (!(camera instanceof PerspectiveCamera)) return;
    if (reveal) {
      heldView.current = { position: camera.position.clone(), target: target.current.clone() };
      const view = { width: Math.max(1, size.width), height: Math.max(1, size.height) };
      const placedTarget = placePerspective(camera, view, parcelFrame(), "site");
      target.current.copy(placedTarget);
      return;
    }
    const held = heldView.current;
    if (!held) return;
    camera.position.copy(held.position);
    target.current.copy(held.target);
    camera.up.set(0, 1, 0);
    camera.lookAt(target.current);
  }, [camera, reveal, size.height, size.width]);

  useEffect(() => {
    const element = gl.domElement;
    const right = new Vector3();
    const up = new Vector3();
    const offset = new Vector3();
    const pan = new Vector3();
    const pointer = new Vector2();
    const raycaster = new Raycaster();
    const plane = new Plane();
    const hit = new Vector3();
    const held = new Vector3();
    let last: { x: number; y: number; button: number; moved: boolean } | null = null;

    const panBy = (dx: number, dy: number) => {
      camera.updateMatrixWorld();
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      up.setFromMatrixColumn(camera.matrixWorld, 1);
      const width = camera instanceof PerspectiveCamera
        ? 2 * Math.tan((camera.fov * Math.PI) / 360) * camera.position.distanceTo(target.current) * camera.aspect
        : 1;
      const feetPerPixel = width / Math.max(1, element.clientWidth);
      pan.copy(right).multiplyScalar(-dx * feetPerPixel).addScaledVector(up, dy * feetPerPixel);
      target.current.add(pan);
      camera.position.add(pan);
    };
    const orbitBy = (dx: number, dy: number) => {
      offset.copy(camera.position).sub(target.current);
      const radius = Math.max(30, offset.length());
      let theta = Math.atan2(offset.x, offset.z);
      let phi = Math.acos(Math.min(1, Math.max(-1, offset.y / radius)));
      theta -= dx * 0.005;
      phi = Math.min(2.6, Math.max(0.25, phi - dy * 0.005));
      offset.set(radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi), radius * Math.sin(phi) * Math.cos(theta));
      camera.position.copy(target.current).add(offset);
      camera.up.set(0, 1, 0);
      camera.lookAt(target.current);
    };
    const pointUnderCursor = (clientX: number, clientY: number) => {
      const rect = element.getBoundingClientRect();
      pointer.set(
        ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      camera.getWorldDirection(offset);
      plane.setFromNormalAndCoplanarPoint(offset, target.current);
      return raycaster.ray.intersectPlane(plane, hit);
    };
    const zoomBy = (delta: number, clientX: number, clientY: number) => {
      if (!(camera instanceof PerspectiveCamera)) return;
      const before = pointUnderCursor(clientX, clientY);
      if (before) held.copy(before);
      const distance = camera.position.distanceTo(target.current);
      const next = Math.min(maxDistance, Math.max(30, distance * Math.exp(delta)));
      if (Math.abs(next - distance) < 1e-3) return;
      offset.copy(camera.position).sub(target.current).setLength(next);
      camera.position.copy(target.current).add(offset);
      camera.updateMatrixWorld();
      if (!before) return;
      const after = pointUnderCursor(clientX, clientY);
      if (!after) return;
      pan.copy(held).sub(after);
      camera.position.add(pan);
      target.current.add(pan);
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 && event.button !== 2) return;
      last = { x: event.clientX, y: event.clientY, button: event.button, moved: false };
      element.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!last) return;
      if (!last.moved && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 3) return;
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      last.moved = true;
      last.x = event.clientX;
      last.y = event.clientY;
      if (last.button === 2) panBy(dx, dy);
      else orbitBy(dx, dy);
    };
    const release = (event: PointerEvent) => {
      if (event.type !== "pointercancel" && event.button !== 0 && event.button !== 2) return;
      last = null;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomBy(event.deltaY * 0.00135, event.clientX, event.clientY);
    };
    const menu = (event: Event) => event.preventDefault();
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", release);
    element.addEventListener("pointercancel", release);
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("contextmenu", menu);
    return () => {
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", release);
      element.removeEventListener("pointercancel", release);
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("contextmenu", menu);
    };
  }, [camera, gl, maxDistance]);

  return null;
}

function parcelFrame(): SiteFrame {
  const ring = (context as SiteContext).site.ring;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const width = maxX - minX;
  const depth = maxZ - minZ;
  return { cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2, width, depth, span: Math.max(width, depth) };
}

function aimEnclosure(bounds: Bounds, fovDeg = 30, _aspect = 16 / 9) {
  // Outside the mass, close enough that A07 fills the classroom sheet.
  const radius = Math.max(bounds.radius, 40);
  const vertical = (fovDeg * Math.PI) / 180;
  // Prefer a near framing; never farther than a short-axis fit, never inside the sphere.
  const near = radius * 2.15;
  const farFit = (radius * 1.05) / Math.tan(vertical / 2);
  const distance = Math.min(Math.max(near, radius * 1.6), farFit);
  const heading = new Vector3(-0.82, 0.38, 0.48).normalize();
  const eye = storedToWorld(
    bounds.center.x + heading.x * distance,
    bounds.center.y + heading.y * distance,
    bounds.center.z + heading.z * distance,
  );
  const focus = storedToWorld(bounds.center.x, bounds.center.y * 0.72, bounds.center.z);
  return {
    eye: new Vector3(eye.x, eye.y, eye.z),
    target: new Vector3(focus.x, focus.y, focus.z),
  };
}

const SLIME_VERT = `
  attribute float aCover;
  attribute float aFront;
  attribute float aSpan;
  varying float vCover;
  varying float vFront;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    vec3 n = normalize(normal);
    float presence = smoothstep(0.04, 0.22, aCover);
    float mass = clamp(aCover, 0.0, 1.0);
    float thin = presence * (0.05 + 0.18 * mass);
    float thick = presence * (0.32 + 1.35 * mass);
    float lift = mix(thin, thick, clamp(aSpan, 0.0, 1.0));
    vec3 displaced = position + n * lift;
    vCover = aCover;
    vFront = aFront;
    vNormal = normalize(mat3(modelMatrix) * n);
    vWorld = (modelMatrix * vec4(displaced, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const SLIME_FRAG = `
  precision highp float;
  uniform float uQuiet;
  varying float vCover;
  varying float vFront;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    float presence = smoothstep(0.04, 0.18, vCover);
    if (presence < 0.02) discard;
    vec3 n = normalize(vNormal);
    vec3 viewDir = normalize(cameraPosition - vWorld);
    vec3 key = normalize(vec3(0.32, 0.86, 0.28));
    vec3 fill = normalize(vec3(-0.4, 0.22, -0.45));
    float wrap = clamp(dot(n, key) * 0.55 + 0.55, 0.0, 1.0);
    float bounce = clamp(dot(n, fill) * 0.4 + 0.55, 0.0, 1.0);
    float spec = pow(max(dot(reflect(-key, n), viewDir), 0.0), 48.0);
    vec3 skin = vec3(0.95, 0.95, 0.93);
    vec3 shade = vec3(0.70, 0.72, 0.71);
    vec3 color = mix(shade, skin, wrap);
    color = mix(color, skin, bounce * 0.18);
    color += vec3(1.0) * spec * 0.12;
    color += vec3(1.0) * smoothstep(0.2, 0.9, vFront) * 0.05;
    float alpha = presence * mix(1.0, 0.05, uQuiet);
    if (alpha < 0.03) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

const MEMBRANE_VERT = `
  uniform float uReveal;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    vec3 n = normalize(normal);
    vec3 displaced = position;
    vNormal = normalize(mat3(modelMatrix) * n);
    vWorld = (modelMatrix * vec4(displaced, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }
`;

const MEMBRANE_FRAG = `
  precision highp float;
  uniform float uReveal;
  varying vec3 vNormal;
  varying vec3 vWorld;
  void main() {
    if (uReveal < 0.02) discard;
    vec3 n = normalize(vNormal);
    vec3 viewDir = normalize(cameraPosition - vWorld);
    vec3 key = normalize(vec3(0.32, 0.86, 0.28));
    float wrap = clamp(dot(n, key) * 0.5 + 0.58, 0.0, 1.0);
    float spec = pow(max(dot(reflect(-key, n), viewDir), 0.0), 40.0);
    vec3 skin = vec3(0.94, 0.94, 0.91);
    vec3 shade = vec3(0.66, 0.68, 0.67);
    vec3 color = mix(shade, skin, wrap) + spec * 0.1;
    gl_FragColor = vec4(color, uReveal);
  }
`;

type SlimeDisplay = {
  geometry: BufferGeometry;
  faceVerts: Int32Array;
  degree: Float32Array;
  neighbors: Int32Array[];
  shownCover: Float32Array;
  shownFront: Float32Array;
  targetCover: Float32Array;
  targetFront: Float32Array;
  scratchCover: Float32Array;
  scratchFront: Float32Array;
};

function buildSlimeDisplay(surface: ExteriorSurface): SlimeDisplay {
  const welded = new Map<string, number>();
  const coords: number[] = [];
  const weld = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * 100) / 100}:${Math.round(y * 100) / 100}:${Math.round(z * 100) / 100}`;
    const found = welded.get(key);
    if (found != null) return found;
    const id = coords.length / 3;
    coords.push(x, y, z);
    welded.set(key, id);
    return id;
  };
  const cornerOf = new Int32Array(surface.faceCount * 4);
  for (let face = 0; face < surface.faceCount; face += 1) {
    const base = face * 12;
    for (let corner = 0; corner < 4; corner += 1) {
      const at = base + corner * 3;
      cornerOf[face * 4 + corner] = weld(surface.corners[at], surface.corners[at + 1], surface.corners[at + 2]);
    }
  }
  const edges = new Map<string, number>();
  const add = (x: number, y: number, z: number) => {
    const id = coords.length / 3;
    coords.push(x, y, z);
    return id;
  };
  const midpoint = (a: number, b: number) => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const found = edges.get(key);
    if (found != null) return found;
    const id = add(
      (coords[a * 3] + coords[b * 3]) * 0.5,
      (coords[a * 3 + 1] + coords[b * 3 + 1]) * 0.5,
      (coords[a * 3 + 2] + coords[b * 3 + 2]) * 0.5,
    );
    edges.set(key, id);
    return id;
  };
  const indices: number[] = [];
  const faceVerts = new Int32Array(surface.faceCount * 9);
  faceVerts.fill(-1);
  const push = (a: number, b: number, c: number) => {
    if (a === b || b === c || c === a) return;
    indices.push(a, b, c);
  };
  for (let face = 0; face < surface.faceCount; face += 1) {
    const a = cornerOf[face * 4];
    const b = cornerOf[face * 4 + 1];
    const c = cornerOf[face * 4 + 2];
    const d = cornerOf[face * 4 + 3];
    if (a === b || b === c || c === d || d === a) continue;
    const m01 = midpoint(a, b);
    const m12 = midpoint(b, c);
    const m23 = midpoint(c, d);
    const m30 = midpoint(d, a);
    const center = add(
      (coords[a * 3] + coords[b * 3] + coords[c * 3] + coords[d * 3]) * 0.25,
      (coords[a * 3 + 1] + coords[b * 3 + 1] + coords[c * 3 + 1] + coords[d * 3 + 1]) * 0.25,
      (coords[a * 3 + 2] + coords[b * 3 + 2] + coords[c * 3 + 2] + coords[d * 3 + 2]) * 0.25,
    );
    const slot = face * 9;
    faceVerts[slot] = a;
    faceVerts[slot + 1] = b;
    faceVerts[slot + 2] = c;
    faceVerts[slot + 3] = d;
    faceVerts[slot + 4] = m01;
    faceVerts[slot + 5] = m12;
    faceVerts[slot + 6] = m23;
    faceVerts[slot + 7] = m30;
    faceVerts[slot + 8] = center;
    push(a, m01, center);
    push(m01, b, center);
    push(b, m12, center);
    push(m12, c, center);
    push(c, m23, center);
    push(m23, d, center);
    push(d, m30, center);
    push(m30, a, center);
  }
  const vertexCount = coords.length / 3;
  const degree = new Float32Array(vertexCount);
  for (let index = 0; index < faceVerts.length; index += 1) {
    const vertex = faceVerts[index];
    if (vertex >= 0) degree[vertex] += 1;
  }
  const indexArray = Uint32Array.from(indices);
  const neighbors: number[][] = Array.from({ length: vertexCount }, () => []);
  const seen: Set<number>[] = Array.from({ length: vertexCount }, () => new Set<number>());
  const link = (a: number, b: number) => {
    if (a === b || seen[a].has(b)) return;
    seen[a].add(b);
    neighbors[a].push(b);
  };
  for (let index = 0; index < indexArray.length; index += 3) {
    const a = indexArray[index];
    const b = indexArray[index + 1];
    const c = indexArray[index + 2];
    link(a, b); link(b, a);
    link(b, c); link(c, b);
    link(c, a); link(a, c);
  }
  const geometry = new BufferGeometry();
  const positions = Float32Array.from(coords);
  softenDisplayedShell(positions, indexArray, 4, 0.4);
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(indexArray, 1));
  geometry.computeVertexNormals();
  geometry.setAttribute("aCover", new BufferAttribute(new Float32Array(vertexCount), 1));
  geometry.setAttribute("aFront", new BufferAttribute(new Float32Array(vertexCount), 1));
  geometry.setAttribute("aSpan", new BufferAttribute(new Float32Array(vertexCount), 1));
  return {
    geometry,
    faceVerts,
    degree,
    neighbors: neighbors.map((ring) => Int32Array.from(ring)),
    shownCover: new Float32Array(vertexCount),
    shownFront: new Float32Array(vertexCount),
    targetCover: new Float32Array(vertexCount),
    targetFront: new Float32Array(vertexCount),
    scratchCover: new Float32Array(vertexCount),
    scratchFront: new Float32Array(vertexCount),
  };
}

function paintSlime(growth: GrowthState, slime: SlimeDisplay, span: Float32Array | null) {
  const cover = slime.targetCover;
  const front = slime.targetFront;
  cover.fill(0);
  front.fill(0);
  const { deposit, coveredAt, step } = growth;
  for (let face = 0; face < growth.surface.faceCount; face += 1) {
    const strength = deposit[face];
    if (strength < 0.08) continue;
    const norm = 0.42 + 0.58 * Math.min(1, strength / 2.4);
    const age = coveredAt[face] >= 0 ? step - coveredAt[face] : 99;
    const leading = age >= 0 && age <= 6 ? (1 - age / 7) * norm : 0;
    const slot = face * 9;
    for (let corner = 0; corner < 9; corner += 1) {
      const vertex = slime.faceVerts[slot + corner];
      if (vertex < 0) continue;
      cover[vertex] += norm;
      if (leading > 0) front[vertex] += leading;
    }
  }
  const softCover = slime.scratchCover;
  const softFront = slime.scratchFront;
  for (let vertex = 0; vertex < cover.length; vertex += 1) {
    const weight = slime.degree[vertex] || 1;
    cover[vertex] /= weight;
    front[vertex] = Math.min(1, front[vertex] / weight);
  }
  for (let blur = 0; blur < 2; blur += 1) {
    for (let vertex = 0; vertex < cover.length; vertex += 1) {
      const ring = slime.neighbors[vertex];
      let coverSum = 0;
      let frontSum = 0;
      for (let index = 0; index < ring.length; index += 1) {
        coverSum += cover[ring[index]];
        frontSum += front[ring[index]];
      }
      const count = ring.length || 1;
      const leaked = cover[vertex] < 0.02 ? 0.06 : 0.28;
      softCover[vertex] = cover[vertex] * (1 - leaked) + (coverSum / count) * leaked;
      softFront[vertex] = front[vertex] * (1 - leaked) + (frontSum / count) * leaked;
    }
    cover.set(softCover);
    front.set(softFront);
  }
  const attribute = slime.geometry.getAttribute("aSpan");
  const values = attribute.array as Float32Array;
  if (span && span.length === growth.surface.faceCount) {
    values.fill(0);
    const weight = new Float32Array(values.length);
    for (let face = 0; face < growth.surface.faceCount; face += 1) {
      const value = span[face];
      const slot = face * 9;
      for (let corner = 0; corner < 9; corner += 1) {
        const vertex = slime.faceVerts[slot + corner];
        if (vertex < 0) continue;
        values[vertex] += value;
        weight[vertex] += 1;
      }
    }
    for (let vertex = 0; vertex < values.length; vertex += 1) {
      if (weight[vertex] > 0) values[vertex] /= weight[vertex];
    }
  }
  attribute.needsUpdate = true;
}

/** Light settle on cluster sheet only — network spans stay put. */
function settleDisplayedVeil(positions: Float32Array, normals: Float32Array, span: Float32Array) {
  const count = positions.length / 3;
  for (let vertex = 0; vertex < count; vertex += 1) {
    const across = span[vertex] ?? 1;
    if (across >= 0.5) continue;
    const settle = ((0.5 - across) / 0.5) * 0.12;
    const at = vertex * 3;
    positions[at] -= normals[at] * settle;
    positions[at + 1] -= normals[at + 1] * settle;
    positions[at + 2] -= normals[at + 2] * settle;
  }
}

function shellNeighborTable(indices: Uint32Array, count: number) {
  const degree = new Int32Array(count);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(count + 1);
  for (let vertex = 0; vertex < count; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[count]);
  const cursor = offset.slice();
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  return { offset, neighbors };
}

function calmDisplayedShell(positions: Float32Array, indices: Uint32Array, span: Float32Array) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const origin = positions.slice();
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < 14; pass += 1) {
    for (let vertex = 0; vertex < count; vertex += 1) {
      const at = vertex * 3;
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      for (let index = start; index < end; index += 1) {
        const neighbor = neighbors[index] * 3;
        x += positions[neighbor];
        y += positions[neighbor + 1];
        z += positions[neighbor + 2];
      }
      const weight = end - start;
      x /= weight;
      y /= weight;
      z /= weight;
      let dx = (x - positions[at]) * 0.72;
      let dy = (y - positions[at + 1]) * 0.72;
      let dz = (z - positions[at + 2]) * 0.72;
      const step = Math.hypot(dx, dy, dz);
      if (step > 0.38) {
        const scale = 0.38 / step;
        dx *= scale;
        dy *= scale;
        dz *= scale;
      }
      const spanAt = span[vertex] ?? 1;
      const limit = spanAt <= 0.45 ? 1.8 : spanAt >= 0.72 ? 0.4 : 1.8 + (0.4 - 1.8) * ((spanAt - 0.45) / 0.27);
      const movedX = positions[at] + dx - origin[at];
      const movedY = positions[at + 1] + dy - origin[at + 1];
      const movedZ = positions[at + 2] + dz - origin[at + 2];
      const drift = Math.hypot(movedX, movedY, movedZ);
      if (drift > limit) {
        const scale = limit / drift;
        dx = origin[at] + movedX * scale - positions[at];
        dy = origin[at + 1] + movedY * scale - positions[at + 1];
        dz = origin[at + 2] + movedZ * scale - positions[at + 2];
      }
      next[at] = positions[at] + dx;
      next[at + 1] = positions[at + 1] + dy;
      next[at + 2] = positions[at + 2] + dz;
    }
    positions.set(next);
  }
}

/**
 * Second pass on cluster-backed enclosure only.
 * Fills valleys and softens peaks so the solid veil reads smooth and uniform,
 * while the branching network (high span) stays locked.
 */
function evenClusterEnclosure(positions: Float32Array, indices: Uint32Array, span: Float32Array) {
  const count = positions.length / 3;
  const { offset, neighbors } = shellNeighborTable(indices, count);
  const normals = new Float32Array(positions.length);
  const origin = positions.slice();
  const next = new Float32Array(positions.length);
  for (let pass = 0; pass < 16; pass += 1) {
    if (pass % 2 === 0) writeShellNormals(positions, indices, normals);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const at = vertex * 3;
      const across = span[vertex] ?? 1;
      // Network / membrane stays — only the cluster solid sheet is evened.
      if (across >= 0.62) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      const start = offset[vertex];
      const end = offset[vertex + 1];
      if (end === start) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      let weight = 0;
      for (let index = start; index < end; index += 1) {
        const other = neighbors[index];
        const otherSpan = span[other] ?? 1;
        // Prefer cluster neighbors so the network edge does not pull the solid sheet.
        const w = otherSpan < 0.62 ? 1.35 : 0.35;
        const nAt = other * 3;
        x += positions[nAt] * w;
        y += positions[nAt + 1] * w;
        z += positions[nAt + 2] * w;
        weight += w;
      }
      x /= weight;
      y /= weight;
      z /= weight;
      const nx = normals[at];
      const ny = normals[at + 1];
      const nz = normals[at + 2];
      const dx = x - positions[at];
      const dy = y - positions[at + 1];
      const dz = z - positions[at + 2];
      const along = dx * nx + dy * ny + dz * nz;
      // Tangential smooth + fill valleys more than shaving peaks.
      const fill = along > 0 ? along * 0.92 : along * 0.48;
      const blend = across < 0.35 ? 1 : 1 - (across - 0.35) / 0.27;
      let mx = (dx - nx * along) * 0.78 * blend + nx * fill * blend;
      let my = (dy - ny * along) * 0.78 * blend + ny * fill * blend;
      let mz = (dz - nz * along) * 0.78 * blend + nz * fill * blend;
      const step = Math.hypot(mx, my, mz);
      const maxStep = 0.55;
      if (step > maxStep) {
        const scale = maxStep / step;
        mx *= scale;
        my *= scale;
        mz *= scale;
      }
      const tentativeX = positions[at] + mx;
      const tentativeY = positions[at + 1] + my;
      const tentativeZ = positions[at + 2] + mz;
      const drift = Math.hypot(tentativeX - origin[at], tentativeY - origin[at + 1], tentativeZ - origin[at + 2]);
      const limit = across <= 0.4 ? 3.4 : 2.2;
      if (drift > limit) {
        const scale = limit / drift;
        next[at] = origin[at] + (tentativeX - origin[at]) * scale;
        next[at + 1] = origin[at + 1] + (tentativeY - origin[at + 1]) * scale;
        next[at + 2] = origin[at + 2] + (tentativeZ - origin[at + 2]) * scale;
      } else {
        next[at] = tentativeX;
        next[at + 1] = tentativeY;
        next[at + 2] = tentativeZ;
      }
    }
    positions.set(next);
  }
}

function writeShellNormals(positions: Float32Array, indices: Uint32Array, normals: Float32Array) {
  normals.fill(0);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3;
    const b = indices[index + 1] * 3;
    const c = indices[index + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    normals[a] += nx;
    normals[a + 1] += ny;
    normals[a + 2] += nz;
    normals[b] += nx;
    normals[b + 1] += ny;
    normals[b + 2] += nz;
    normals[c] += nx;
    normals[c + 1] += ny;
    normals[c + 2] += nz;
  }
  for (let index = 0; index < normals.length; index += 3) {
    const length = Math.hypot(normals[index], normals[index + 1], normals[index + 2]) || 1;
    normals[index] /= length;
    normals[index + 1] /= length;
    normals[index + 2] /= length;
  }
}

function softenDisplayedShell(
  positions: Float32Array,
  indices: Uint32Array,
  passes: number,
  maxDrift: number,
  pinBoundary = true,
  maxStep = 0.7,
) {
  softenWithLinks(positions, shellLinks(indices, positions.length / 3), passes, maxDrift, pinBoundary, maxStep);
}

function shellLinks(indices: Uint32Array, vertexCount: number) {
  const degree = new Int32Array(vertexCount);
  for (let index = 0; index < indices.length; index += 1) degree[indices[index]] += 2;
  const offset = new Int32Array(vertexCount + 1);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) offset[vertex + 1] = offset[vertex] + degree[vertex];
  const neighbors = new Int32Array(offset[vertexCount]);
  const cursor = new Int32Array(offset);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index];
    const b = indices[index + 1];
    const c = indices[index + 2];
    neighbors[cursor[a]++] = b;
    neighbors[cursor[a]++] = c;
    neighbors[cursor[b]++] = c;
    neighbors[cursor[b]++] = a;
    neighbors[cursor[c]++] = a;
    neighbors[cursor[c]++] = b;
  }
  const pin = new Uint8Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const start = offset[vertex];
    const end = offset[vertex + 1];
    for (let index = start; index < end; index += 1) {
      const neighbor = neighbors[index];
      let count = 0;
      for (let scan = start; scan < end; scan += 1) if (neighbors[scan] === neighbor) count += 1;
      if (count === 1) {
        pin[vertex] = 1;
        break;
      }
    }
  }
  return { offset, neighbors, pin };
}

function softenWithLinks(
  positions: Float32Array,
  links: { offset: Int32Array; neighbors: Int32Array; pin: Uint8Array },
  passes = 14,
  maxDrift = 4,
  pinBoundary = true,
  maxStep = 0.7,
) {
  const source = positions.slice();
  const next = new Float32Array(positions.length);
  const vertexCount = links.pin.length;
  for (let pass = 0; pass < passes; pass += 1) {
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const at = vertex * 3;
      if ((pinBoundary && links.pin[vertex]) || links.offset[vertex] === links.offset[vertex + 1]) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      let count = 0;
      for (let index = links.offset[vertex]; index < links.offset[vertex + 1]; index += 1) {
        const neighbor = links.neighbors[index] * 3;
        x += positions[neighbor];
        y += positions[neighbor + 1];
        z += positions[neighbor + 2];
        count += 1;
      }
      x /= count;
      y /= count;
      z /= count;
      const lx = x - positions[at];
      const ly = y - positions[at + 1];
      const lz = z - positions[at + 2];
      const length = Math.hypot(lx, ly, lz);
      if (length <= 0.03) {
        next[at] = positions[at];
        next[at + 1] = positions[at + 1];
        next[at + 2] = positions[at + 2];
        continue;
      }
      const response = Math.min(1, (length - 0.03) / 0.08);
      let dx = lx * 0.75 * response;
      let dy = ly * 0.75 * response;
      let dz = lz * 0.75 * response;
      const step = Math.hypot(dx, dy, dz);
      if (step > maxStep) {
        const scale = maxStep / step;
        dx *= scale;
        dy *= scale;
        dz *= scale;
      }
      next[at] = positions[at] + dx;
      next[at + 1] = positions[at + 1] + dy;
      next[at + 2] = positions[at + 2] + dz;
      const drift = Math.hypot(next[at] - source[at], next[at + 1] - source[at + 1], next[at + 2] - source[at + 2]);
      if (drift > maxDrift) {
        const scale = maxDrift / drift;
        next[at] = source[at] + (next[at] - source[at]) * scale;
        next[at + 1] = source[at + 1] + (next[at + 1] - source[at + 1]) * scale;
        next[at + 2] = source[at + 2] + (next[at + 2] - source[at + 2]) * scale;
      }
    }
    positions.set(next);
  }
}

type Bounds = { center: Vector3; radius: number };

function boundsOf(surface: ExteriorSurface): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < surface.centers.length; index += 3) {
    minX = Math.min(minX, surface.centers[index]);
    minY = Math.min(minY, surface.centers[index + 1]);
    minZ = Math.min(minZ, surface.centers[index + 2]);
    maxX = Math.max(maxX, surface.centers[index]);
    maxY = Math.max(maxY, surface.centers[index + 1]);
    maxZ = Math.max(maxZ, surface.centers[index + 2]);
  }
  const center = new Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const radius = Math.max(20, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.55);
  return { center, radius };
}

function unpackSpan(packed: PackedSubstrate, faceCount: number) {
  if (!packed.span) return new Float32Array(faceCount);
  const field = decodeF32(packed.span);
  if (field.length !== faceCount) return new Float32Array(faceCount);
  return field;
}

function unpackOpenness(packed: PackedSubstrate, faceCount: number) {
  if (!packed.openness) return new Float32Array(faceCount).fill(0.45);
  const field = decodeF32(packed.openness);
  if (field.length !== faceCount) return new Float32Array(faceCount).fill(0.45);
  return field;
}

function unpackSurface(packed: PackedSubstrate): ExteriorSurface {
  return {
    faceCount: packed.faceCount,
    centers: decodeF32(packed.centers),
    normals: decodeF32(packed.normals),
    areas: decodeF32(packed.areas),
    neighbors: decodeI32(packed.neighbors),
    corners: decodeF32(packed.corners),
  };
}

function decodeF32(value: string) {
  const bytes = decodeBytes(value);
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

type PackedMesh = { positions: string; indices: string; programColor?: string | null; occupancyId?: string | null; zoneId?: string | null; zoneName?: string | null; zoneKind?: string | null };

type DisplayBodies = { solids: PackedMesh[]; voidMesh: PackedMesh | null };

function decodeU32(value: string) {
  const bytes = decodeBytes(value);
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function decodeI32(value: string) {
  const bytes = decodeBytes(value);
  return new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
}

function decodeBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
