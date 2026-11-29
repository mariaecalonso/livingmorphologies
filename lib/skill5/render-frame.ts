import { OrthographicCamera, PerspectiveCamera, Vector3, type Camera } from "three";

/**
 * Stored site coordinates stay +X east, +Y up, +Z north.
 * Three.js lookAt in that frame puts west on the right of a north-up view,
 * because the camera's right axis is the cross of up and the backward vector.
 * The render frame reflects north once: world Z = −stored north.
 * A group scale of (1, 1, −1) applies that reflection to every mesh.
 * Cameras and rays live in the reflected world and convert back at the boundary.
 */
export const RENDER_GROUP_SCALE: [number, number, number] = [1, 1, -1];

export const WORLD_NORTH = new Vector3(0, 0, -1);

export type SiteFrame = {
  cx: number;
  cz: number;
  width: number;
  depth: number;
  span: number;
};

export function storedToWorld(x: number, y: number, z: number) {
  return { x, y, z: -z };
}

export function worldToStored(x: number, y: number, z: number) {
  return { x, y, z: -z };
}

export function northDegrees(camera: Camera) {
  const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const screenX = WORLD_NORTH.dot(right);
  const screenY = WORLD_NORTH.dot(up);
  return (Math.atan2(screenX, screenY) * 180) / Math.PI;
}

function lookAtStored(camera: Camera, frame: SiteFrame, y = 0) {
  const target = storedToWorld(frame.cx, y, frame.cz);
  camera.lookAt(target.x, target.y, target.z);
  return target;
}

/** Default west-up: city / building toward screen north, Biscayne Bay toward screen south. */
export function placePlan(camera: OrthographicCamera, size: { width: number; height: number }, frame: SiteFrame, pad: number, heading: "north" | "east" | "west" = "west") {
  camera.left = -size.width / 2;
  camera.right = size.width / 2;
  camera.top = size.height / 2;
  camera.bottom = -size.height / 2;
  const turned = heading !== "north";
  const across = (turned ? frame.depth : frame.width) * pad;
  const along = (turned ? frame.width : frame.depth) * pad;
  camera.zoom = Math.min(size.width / across, size.height / along);
  camera.up.set(heading === "east" ? 1 : heading === "west" ? -1 : 0, 0, heading === "north" ? -1 : 0);
  const eye = storedToWorld(frame.cx, frame.span * 3, frame.cz);
  camera.position.set(eye.x, eye.y, eye.z);
  const target = lookAtStored(camera, frame);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return target;
}

/** Side elevation. Up is vertical, so stacked tiles keep their heights. */
export function placeSection(camera: OrthographicCamera, size: { width: number; height: number }, frame: SiteFrame, pad: number, focus = false, lookY?: number) {
  camera.left = -size.width / 2;
  camera.right = size.width / 2;
  camera.top = size.height / 2;
  camera.bottom = -size.height / 2;
  const along = focus ? Math.max(frame.width, frame.depth) : frame.depth;
  camera.zoom = Math.min(size.width / (along * (focus ? 1.05 : pad)), size.height / (focus ? along * 0.2 + 28 : frame.span * 0.45));
  camera.up.set(0, 1, 0);
  const longIsEast = frame.width >= frame.depth;
  const eye = focus
    ? (longIsEast
      ? storedToWorld(frame.cx, along * 0.06, frame.cz + along)
      : storedToWorld(frame.cx + along, along * 0.06, frame.cz))
    : storedToWorld(frame.cx + frame.span, frame.span * 0.12, frame.cz);
  camera.position.set(eye.x, eye.y, eye.z);
  const target = lookAtStored(camera, frame, lookY ?? (focus ? 24 : 30));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return target;
}

export function placeAxon(camera: OrthographicCamera, size: { width: number; height: number }, frame: SiteFrame, fit: "site" | "context", focus = false) {
  camera.left = -size.width / 2;
  camera.right = size.width / 2;
  camera.top = size.height / 2;
  camera.bottom = -size.height / 2;
  const pad = fit === "site" ? 1.08 : 1.72;
  const footprint = Math.hypot(frame.width, frame.depth);
  const horizontal = focus ? footprint * 0.78 : frame.span * pad;
  const vertical = focus ? frame.span * 0.34 + 36 : frame.span * pad;
  camera.zoom = Math.min(size.width / horizontal, size.height / vertical);
  camera.up.set(0, 1, 0);
  const eye = storedToWorld(frame.cx + frame.span * 0.62, frame.span * 0.48, frame.cz - frame.span * 0.62);
  camera.position.set(eye.x, eye.y, eye.z);
  const target = lookAtStored(camera, frame);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return target;
}

/** Initial analysis view. Far enough that the whole parcel fits the short wide canvas. */
export function placeWholeSitePerspective(camera: PerspectiveCamera, size: { width: number; height: number }, frame: SiteFrame) {
  const aspect = size.width / Math.max(1, size.height);
  camera.fov = 30;
  camera.aspect = aspect;
  camera.up.set(0, 1, 0);
  const vertical = (camera.fov * Math.PI) / 180;
  const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * aspect);
  const radius = 0.5 * Math.hypot(frame.width, frame.depth);
  const distance = (radius / Math.sin(Math.min(vertical, horizontal) / 2)) * 1.18;
  const heading = new Vector3(0.82, 0.46, -0.34).normalize();
  const eye = storedToWorld(
    frame.cx + heading.x * distance,
    heading.y * distance,
    frame.cz + heading.z * distance,
  );
  camera.position.set(eye.x, eye.y, eye.z);
  const target = lookAtStored(camera, frame, 8);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return target;
}

/** Homepage study view. The parcel stays large in frame, with city and water still visible. */
export function placeModelPerspective(camera: PerspectiveCamera, size: { width: number; height: number }, frame: SiteFrame, fit: "site" | "context") {
  const aspect = size.width / Math.max(1, size.height);
  const wide = aspect > 2.2;
  const reach = fit === "site" ? (wide ? 1.16 : 1.05) : wide ? 1.5 : 1.28;
  camera.fov = wide ? 24 : 30;
  camera.aspect = aspect;
  camera.up.set(0, 1, 0);
  const eye = storedToWorld(
    frame.cx + frame.span * reach * 0.95,
    frame.span * reach * 0.64,
    frame.cz - frame.span * reach * 0.1,
  );
  camera.position.set(eye.x, eye.y, eye.z);
  const target = lookAtStored(camera, frame, 16);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return target;
}

export function placePerspective(camera: PerspectiveCamera, size: { width: number; height: number }, frame: SiteFrame, fit: "site" | "context", lookY = 36) {
  const reach = fit === "site" ? 1.16 : 1.18;
  camera.fov = 32;
  camera.aspect = size.width / Math.max(1, size.height);
  camera.up.set(0, 1, 0);
  const eye = storedToWorld(
    frame.cx + frame.span * reach * 0.86,
    frame.span * reach * 0.46,
    frame.cz - frame.span * reach * 0.4,
  );
  camera.position.set(eye.x, eye.y, eye.z);
  const target = lookAtStored(camera, frame, lookY);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return target;
}

/** East of the parcel, looking west, with north on the right. Matches the bay-toward-city view. */
export function placeWaterfront(camera: PerspectiveCamera, frame: SiteFrame) {
  const distance = Math.max(frame.span, 900) * 1.15;
  camera.fov = 46;
  camera.aspect = 16 / 9;
  camera.up.set(0, 1, 0);
  const eye = storedToWorld(frame.cx + distance, distance * 0.34, frame.cz + frame.depth * 0.05);
  camera.position.set(eye.x, eye.y, eye.z);
  const target = lookAtStored(camera, frame, 40);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return target;
}
