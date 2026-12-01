"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadSelectedClusterAssembly } from "@/components/site/cluster-assembly-catalog";
import { fetchOccupancyMesh, occupancyMeshKey } from "@/components/site/occupancy-solids";
import { FINAL_CLUSTER_PAIRS, type FinalClusterPairId } from "@/lib/skill4/final-cluster-pairs";
import { fetchPlacementRank } from "@/lib/skill4/finished-mesh-client";
import type { PlacementRank } from "@/lib/skill4/cluster-placement-rank";
import {
  buildPlacementReconstruction,
  frameAt,
  readReconstructionTuning,
  reconstructionMismatches,
  type ReconstructionCamera,
  type ReconstructionScript,
} from "@/lib/demo-workflow/placement-reconstruction";
import type { PlacedCluster } from "@/lib/skill5/placed-cluster";
import type { ZoningRegion } from "@/lib/skill5/zoning";

type ArmedCluster = { programId: FinalClusterPairId; clusterId: string; label: string };
type Mesh = { positions: Float32Array; indices: Uint32Array } | null;

const PAIRS = new Set<string>(FINAL_CLUSTER_PAIRS.map((pair) => pair.id));

function presentationHeld() {
  return document.querySelector("[data-demo-root]")?.hasAttribute("data-held") ?? false;
}

/** Loads the meshes the sequence will show, a few at a time, without holding the first frame. */
async function loadReconstructionMeshes(
  keys: readonly { programId: string; finishedClusterId: string }[],
  setMeshes: (update: (current: Record<string, Mesh>) => Record<string, Mesh>) => void,
  cancelled: () => boolean,
) {
  const queue = [...keys];
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length > 0) {
      if (cancelled()) return;
      const item = queue.shift();
      if (!item) return;
      let mesh: Mesh = null;
      try {
        mesh = await fetchOccupancyMesh(item.programId, item.finishedClusterId);
      } catch {
        mesh = null;
      }
      if (cancelled()) return;
      const key = occupancyMeshKey(item);
      setMeshes((current) => (current[key] === undefined ? { ...current, [key]: mesh } : current));
    }
  });
  await Promise.all(workers);
}

function waitFrames(count: number) {
  return new Promise<void>((resolve) => {
    const step = (left: number) => {
      if (left <= 0) resolve();
      else requestAnimationFrame(() => step(left - 1));
    };
    step(count);
  });
}

async function exportMp4(host: HTMLElement, script: ReconstructionScript, show: (ms: number) => void) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    throw new Error("This browser cannot encode an MP4.");
  }
  const { Muxer, ArrayBufferTarget } = await import("mp4-muxer");
  const width = 1920;
  const height = 1080;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("The export frame could not be opened.");
  const fps = 30;
  const frameCount = Math.round((script.tuning.durationMs / 1000) * fps);
  const base = {
    width,
    height,
    bitrate: 12_000_000,
    framerate: fps,
    avc: { format: "avc" as const },
    hardwareAcceleration: "prefer-software" as const,
  };
  const codecs = ["avc1.640028", "avc1.4D4028", "avc1.42E01E"];
  let codec = "";
  for (const candidate of codecs) {
    const supported = await VideoEncoder.isConfigSupported({ ...base, codec: candidate });
    if (supported.supported) {
      codec = candidate;
      break;
    }
  }
  if (!codec) throw new Error("This browser cannot encode an MP4.");
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
    video: { codec: "avc", width, height, frameRate: fps },
  });
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (error) => {
      throw error;
    },
  });
  encoder.configure({ ...base, codec, latencyMode: "quality" });
  for (let index = 0; index < frameCount; index += 1) {
    const elapsed = index >= frameCount - 1 ? script.tuning.durationMs : (index / fps) * 1000;
    show(elapsed);
    await waitFrames(3);
    const plan = host.querySelector<HTMLCanvasElement>('[data-view="plan"] canvas');
    const view = host.querySelector<HTMLCanvasElement>('[data-view="view"] canvas');
    context.fillStyle = "#000000";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#49d7de";
    context.font = "22px sans-serif";
    context.fillText("Reconstruction of the design exploration — not a recording", 48, 48);
    if (plan) context.drawImage(plan, 36, 78, 912, 960);
    if (view) context.drawImage(view, 972, 78, 912, 960);
    const timestamp = Math.round((index / fps) * 1_000_000);
    const frame = new VideoFrame(canvas, { timestamp });
    encoder.encode(frame, { keyFrame: index % 30 === 0 });
    frame.close();
  }
  await encoder.flush();
  encoder.close();
  muxer.finalize();
  const blob = new Blob([target.buffer], { type: "video/mp4" });
  host.setAttribute("data-reconstruction-export-bytes", String(blob.size));
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "cluster-placement-reconstruction.mp4";
  link.click();
  URL.revokeObjectURL(url);
}

export function usePlacementReconstruction({
  enabled,
  zones,
  networkId,
  setOccupancy,
  setSelectedIds,
  setSelectedZoneId,
  setPairId,
  setArmed,
  setMeshes,
  setActiveView,
  guideRef,
}: {
  enabled: boolean;
  zones: readonly ZoningRegion[];
  networkId: string;
  setOccupancy: (occupancy: PlacedCluster[]) => void;
  setSelectedIds: (ids: string[]) => void;
  setSelectedZoneId: (id: string | null) => void;
  setPairId: (id: FinalClusterPairId) => void;
  setArmed: (armed: ArmedCluster | null) => void;
  setMeshes: (update: (current: Record<string, Mesh>) => Record<string, Mesh>) => void;
  setActiveView?: (view: "plan" | "perspective") => void;
  guideRef?: { current: ReconstructionCamera | null } | null;
}) {
  const [caption, setCaption] = useState("");
  const [phase, setPhase] = useState<"off" | "preparing" | "playing" | "done">("off");
  const [match, setMatch] = useState<boolean | null>(null);
  const [mismatchCount, setMismatchCount] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [foreignCount, setForeignCount] = useState(0);
  const scriptRef = useRef<ReconstructionScript | null>(null);
  const playing = useRef(false);
  const playToken = useRef(0);

  const show = useCallback((elapsed: number) => {
    const script = scriptRef.current;
    if (!script) return;
    const frame = frameAt(script, elapsed);
    if (guideRef) guideRef.current = frame.camera;
    setActiveView?.(frame.camera.view);
    setOccupancy(frame.occupancy);
    setSelectedIds(frame.selectedId ? [frame.selectedId] : []);
    if (frame.zoneId) setSelectedZoneId(frame.zoneId);
    if (frame.programId && PAIRS.has(frame.programId)) setPairId(frame.programId as FinalClusterPairId);
    if (frame.programId && frame.clusterId && PAIRS.has(frame.programId)) {
      setArmed({ programId: frame.programId as FinalClusterPairId, clusterId: frame.clusterId, label: frame.clusterId });
    } else setArmed(null);
    setCaption(frame.caption);
    const holdAt = script.tuning.durationMs - script.tuning.holdMs;
    if (elapsed >= holdAt) {
      const mismatches = reconstructionMismatches(frame.occupancy, script.target);
      setMatch(mismatches.length === 0);
      setMismatchCount(mismatches.length);
    } else {
      setMatch(null);
    }
  }, [guideRef, setActiveView, setArmed, setOccupancy, setPairId, setSelectedIds, setSelectedZoneId]);

  const play = useCallback(() => {
    const script = scriptRef.current;
    if (!script) return;
    const token = playToken.current + 1;
    playToken.current = token;
    playing.current = true;
    setPhase("playing");
    setMatch(null);
    const started = performance.now();
    let carried = 0;
    let heldAt: number | null = null;
    let bucket = -1;
    const tick = (now: number) => {
      if (!playing.current || playToken.current !== token) return;
      if (presentationHeld()) {
        if (heldAt == null) heldAt = now;
        requestAnimationFrame(tick);
        return;
      }
      if (heldAt != null) {
        carried += now - heldAt;
        heldAt = null;
      }
      const elapsed = Math.min(script.tuning.durationMs, (now - started - carried) * script.tuning.speed);
      const frame = frameAt(script, elapsed);
      if (guideRef) guideRef.current = frame.camera;
      const next = Math.floor(elapsed / 50);
      if (next !== bucket) {
        bucket = next;
        show(elapsed);
      }
      if (elapsed < script.tuning.durationMs) requestAnimationFrame(tick);
      else {
        playing.current = false;
        setPhase("done");
      }
    };
    show(0);
    requestAnimationFrame(tick);
  }, [guideRef, show]);

  useEffect(() => {
    if (!enabled || !networkId || zones.length === 0) return;
    let cancel = false;
    setPhase("preparing");
    setCaption("Reconstruction · reading the saved assembly and the cluster catalog");
    setMatch(null);
    void (async () => {
      const selected = await loadSelectedClusterAssembly();
      const ranks = await Promise.all(FINAL_CLUSTER_PAIRS.map(async (pair) => {
        try {
          return await fetchPlacementRank(pair.id) as PlacementRank;
        } catch {
          return null;
        }
      }));
      if (cancel) return;
      const assembly = selected.assembly;
      const occupancy = assembly?.selectedNetworkId === networkId ? assembly.occupancy : [];
      if (!assembly || occupancy.length === 0) {
        setCaption("Reconstruction · the saved assembly could not be read");
        setPhase("done");
        return;
      }
      const catalog = ranks.flatMap((rank) => (rank?.clusters ?? []).map((cluster) => ({
        programId: rank?.programId ?? "",
        clusterId: cluster.id,
      }))).filter((item) => item.programId && item.clusterId);
      const tuning = readReconstructionTuning(window.location.search);
      const script = buildPlacementReconstruction(occupancy, zones, catalog, tuning);
      if (cancel) return;
      setForeignCount(script.foreignClusterIds.length);
      scriptRef.current = script;
      play();
      await loadReconstructionMeshes(script.meshKeys, setMeshes, () => cancel);
    })().catch(() => {
      if (!cancel) {
        setCaption("Reconstruction · the saved assembly could not be read");
        setPhase("done");
      }
    });
    return () => {
      cancel = true;
      playing.current = false;
    };
  }, [enabled, networkId, play, setMeshes, zones]);

  const replay = useCallback(() => {
    if (!scriptRef.current || exporting) return;
    play();
  }, [exporting, play]);

  const exportVideo = useCallback(async () => {
    const script = scriptRef.current;
    const host = document.querySelector<HTMLElement>('[data-part="placement"] .site-view');
    if (!script || !host || exporting) return;
    playing.current = false;
    setExporting(true);
    setCaption("Reconstruction · exporting the MP4");
    try {
      await exportMp4(host, script, show);
      show(script.tuning.durationMs);
      setPhase("done");
    } catch (error) {
      setCaption(error instanceof Error ? `Reconstruction · ${error.message}` : "Reconstruction · the MP4 could not be exported");
    } finally {
      setExporting(false);
    }
  }, [exporting, show]);

  if (!enabled) {
    return {
      caption: "",
      phase: "off" as const,
      match: null as boolean | null,
      mismatchCount: 0,
      exporting: false,
      replay,
      exportVideo,
      foreignCount: 0,
    };
  }

  return { caption, phase, match, mismatchCount, exporting, replay, exportVideo, foreignCount };
}
