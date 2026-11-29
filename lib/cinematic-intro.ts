import { PREVIOUS_INTRO_BACKUP } from "@/lib/cinematic-ordered-sequence";

/** Presentation film. The earlier introduction stays at /lab/physarum-video. */
export const CINEMATIC_INTRO = {
  href: "/lab/physarum-cinematic",
  label: "CINEMATIC",
} as const;

/** Retired composed sequence. It is not part of the organism introduction. */
export const FILM_SECONDS = 43;

/**
 * Live cinematic introduction is the Kling master video.
 * Duration is read from the file at runtime; this is only a fallback clock.
 */
export const ORGANISM_INTRO_SECONDS = 8;
export const ORGANISM_INTRO_BACKUP = PREVIOUS_INTRO_BACKUP;

/** Full-screen cinematic master. Cache-bust when the file is replaced. */
export const CINEMATIC_MASTER_VIDEO = "/physarum-cinematic-kling.mp4?v=20261128";

export const FILM_WORDS = [
  { word: "EXPLORE", at: 15.2, tone: 392 },
  { word: "SENSE", at: 16.9, tone: 440 },
  { word: "MOVE", at: 18.6, tone: 494 },
  { word: "REINFORCE", at: 20.3, tone: 523 },
  { word: "ADAPT", at: 22.0, tone: 349 },
  { word: "REPEAT", at: 23.7, tone: 392 },
] as const;

/** Authentic project media. Drawn networks are a reading of the behavior, not saved simulation frames. */
export const FILM_MEDIA = {
  organism: "/demo/chapters/physarum-behavior.webp",
  colony: "/demo/overview/physarum-colony.webp",
  opening: CINEMATIC_MASTER_VIDEO,
  forage: "/physarum-forage.mp4",
  detail: "/physarum-detail.mp4",
  ordered: "/physarum-ordered-sequence/manifest.json",
  lab: "/demo/overview/lab-run-vertical-void.webp",
  section: "/demo/overview/pick-01.webp",
  depth: "/demo/overview/z0-vertical-void.webp",
  form: "/demo/overview/vertical-form-plain.webp",
  lobby: "/demo/overview/typology-lobby.webp",
  workspace: "/demo/overview/typology-workspace.webp",
  gathering: "/demo/overview/typology-gathering.webp",
  tiles: [
    "/demo/overview/module-11.webp",
    "/demo/overview/module-01.webp",
    "/demo/overview/module-06.webp",
  ],
} as const;
