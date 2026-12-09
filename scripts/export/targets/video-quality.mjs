/**
 * Configurable H.264 profiles for presentation media.
 * Archival is the default. It is the setting used for the Cluster Placement recording.
 * Submission, presentation, and preview are available to callers. They are not encoded
 * unless a caller selects them.
 */

export const VIDEO_QUALITY_PROFILES = {
  archival: {
    id: "archival",
    label: "Archival",
    codecCandidates: ["avc1.640033", "avc1.640032", "avc1.640028", "avc1.4D4028", "avc1.42E01E"],
    hardwareAcceleration: "prefer-software",
    latencyMode: "quality",
    referenceBitrate: 12_000_000,
    referencePixels: 1920 * 1080,
    bitrateFactor: 1,
  },
  submission: {
    id: "submission",
    label: "Submission",
    codecCandidates: ["avc1.640028", "avc1.4D4028", "avc1.42E01E"],
    hardwareAcceleration: "prefer-software",
    latencyMode: "quality",
    referenceBitrate: 12_000_000,
    referencePixels: 1920 * 1080,
    bitrateFactor: 0.5,
  },
  presentation: {
    id: "presentation",
    label: "Presentation",
    codecCandidates: ["avc1.4D4028", "avc1.42E01E", "avc1.640028"],
    hardwareAcceleration: "prefer-hardware",
    latencyMode: "quality",
    referenceBitrate: 12_000_000,
    referencePixels: 1920 * 1080,
    bitrateFactor: 0.28,
  },
  preview: {
    id: "preview",
    label: "Preview",
    codecCandidates: ["avc1.42E01E", "avc1.4D4028"],
    hardwareAcceleration: "prefer-hardware",
    latencyMode: "realtime",
    referenceBitrate: 12_000_000,
    referencePixels: 1920 * 1080,
    bitrateFactor: 0.12,
  },
};

export const DEFAULT_VIDEO_QUALITY = "archival";

export function videoQualityProfile(id = DEFAULT_VIDEO_QUALITY) {
  const profile = VIDEO_QUALITY_PROFILES[id];
  if (!profile) throw new Error(`Unknown video quality profile ${id}.`);
  return profile;
}

/** Bitrate for a frame size. Archival at 1920 × 1080 is 12 Mbps, scaled by pixel count. */
export function videoBitrate(width, height, id = DEFAULT_VIDEO_QUALITY) {
  const profile = videoQualityProfile(id);
  return Math.max(1_000_000, Math.round(profile.referenceBitrate * profile.bitrateFactor * (width * height) / profile.referencePixels));
}
