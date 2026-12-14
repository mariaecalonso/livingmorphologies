/**
 * Recording profiles shared by the academic walkthrough and the research exporter.
 * Academic panoramic is one option. It does not replace the others.
 */
import { videoQualityProfile, VIDEO_QUALITY_PROFILES } from "../export/targets/video-quality.mjs";
import { sheetHoldMs } from "../export/playback.mjs";

export const FRAME_PROFILES = {
  panoramic: { id: "panoramic", width: 3840, height: 1120, fps: 30, proportion: "24:7", pad: "none" },
  classroom: { id: "classroom", width: 1920, height: 560, fps: 30, proportion: "24:7", pad: "none" },
  broadcast1080: { id: "broadcast1080", width: 1920, height: 1080, fps: 30, proportion: "16:9", pad: "none" },
};

export function recordingProfile(frameId = "panoramic", qualityId = "submission") {
  const frame = FRAME_PROFILES[frameId];
  if (!frame) throw new Error(`Unknown frame profile ${frameId}.`);
  return { ...frame, quality: videoQualityProfile(qualityId), qualityIds: Object.keys(VIDEO_QUALITY_PROFILES) };
}

export function walkthroughPlan(discovery, profile = recordingProfile()) {
  const stops = discovery.surfaces
    .filter((item) => item.status === "active" || item.status === "active-presentation")
    .map((item) => ({
      id: item.id,
      route: item.route,
      family: item.family,
      dwellMs: item.family === "workflow" ? sheetHoldMs(item.label) : item.family === "lab" ? 4000 : 2000,
      waitFor: item.family === "lab" ? "geometry-or-settle" : "settle",
    }));
  return {
    contract: "living-morphologies-walkthrough-plan-v1",
    profile,
    uniformDwell: false,
    stops,
    note: "Dwell follows the authored sheet hold where one exists. A six-second dwell is not applied.",
  };
}
