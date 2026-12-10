/** Continuous camera for the presentation film. Only the camera moves. */

export const CINE_WIDTH = 7404;
export const CINE_HEIGHT = 2160;
export const CINE_FPS = 30;
export const CINE_SECONDS = 14;
export const CINE_FRAMES = CINE_FPS * CINE_SECONDS;
export const CINE_ASPECT = CINE_WIDTH / CINE_HEIGHT;

const ORBIT_AZIMUTH = Math.atan2(0.55, -0.85);

export type ShotSample = {
  /** Radians, unwrapped so the orbit climbs through a full turn. */
  azimuth: number;
  /** Radians above the horizon. */
  elevation: number;
  fov: number;
  /** Multiplier on the fitted distance. */
  margin: number;
  /** 0 = site center, 1 = building. */
  lookBlend: number;
};

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

function smoother(value: number) {
  const t = clamp01(value);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

/** Full turn eases in after the descent has started and settles as the axo rise begins. */
function orbitProgress(t: number) {
  const start = 0.16;
  const end = 0.84;
  if (t <= start) return 0;
  if (t >= end) return 1;
  return smoother((t - start) / (end - start));
}

export function sampleShot(t: number): ShotSample {
  const approach = smoother(t / 0.3);
  const orbit = orbitProgress(t);
  const outro = smoother((t - 0.74) / 0.26);
  return {
    azimuth: ORBIT_AZIMUTH - 0.38 * (1 - approach) + orbit * Math.PI * 2 + outro * 0.48,
    elevation: lerp(lerp((70 * Math.PI) / 180, (26 * Math.PI) / 180, approach), (54 * Math.PI) / 180, outro),
    fov: lerp(lerp(32, 27, approach), 15, outro),
    margin: lerp(lerp(1.16, 1.64, approach), 1.38, outro),
    lookBlend: approach,
  };
}

/** Distance that keeps a bounding sphere inside the frame. */
export function fitDistance(radius: number, fovDeg: number, aspect: number, margin: number) {
  const vertical = (fovDeg * Math.PI) / 180;
  const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * aspect);
  const limit = Math.min(vertical, horizontal);
  return (Math.max(radius, 1) / Math.sin(limit / 2)) * margin;
}
