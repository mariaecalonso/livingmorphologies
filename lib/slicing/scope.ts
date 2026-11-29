import type { Membership, MorphElement, PreviewModel, ScopeRequest, ZoneVolume } from "./types";

const STRIDE = 8;
const CONNECT_FT = 2;

function sharedZones(model: PreviewModel) {
  const counts = new Map<string, number>();
  for (const room of model.rooms) for (const zoneId of new Set(room.zoneIds)) counts.set(zoneId, (counts.get(zoneId) ?? 0) + 1);
  return new Set([...counts].filter(([, count]) => count > 1).map(([id]) => id));
}

function inPolygon(x: number, z: number, points: { x: number; z: number }[]) {
  let inside = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const a = points[previous];
    const b = points[index];
    if ((a.z > z) === (b.z > z)) continue;
    if (x < a.x + ((b.x - a.x) * (z - a.z)) / (b.z - a.z)) inside = !inside;
  }
  return inside;
}

function inPrism(x: number, y: number, z: number, zone: ZoneVolume) {
  return y >= zone.baseFt && y <= zone.baseFt + zone.heightFt && inPolygon(x, z, zone.points);
}

function nearPrism(x: number, y: number, z: number, zone: ZoneVolume) {
  if (y < zone.baseFt - CONNECT_FT || y > zone.baseFt + zone.heightFt + CONNECT_FT) return false;
  if (inPolygon(x, z, zone.points)) return true;
  for (let index = 0; index < zone.points.length; index += 1) {
    const a = zone.points[index];
    const b = zone.points[(index + 1) % zone.points.length];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const length = abx * abx + abz * abz;
    const t = length < 1e-8 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * abx + (z - a.z) * abz) / length));
    if (Math.hypot(x - (a.x + abx * t), z - (a.z + abz * t)) <= CONNECT_FT) return true;
  }
  return false;
}

function hits(element: MorphElement, zones: ZoneVolume[], test: (x: number, y: number, z: number, zone: ZoneVolume) => boolean) {
  const { positions } = element;
  for (let index = 0; index < positions.length; index += STRIDE * 3) {
    if (zones.some((zone) => test(positions[index], positions[index + 1], positions[index + 2], zone))) return true;
  }
  return false;
}

function overlaps(element: MorphElement, box: NonNullable<ScopeRequest["region"]>) {
  return element.bounds.maxX >= box.min.x && element.bounds.minX <= box.max.x
    && element.bounds.maxY >= box.min.y && element.bounds.minY <= box.max.y
    && element.bounds.maxZ >= box.min.z && element.bounds.minZ <= box.max.z;
}

/** Room scope uses zone volumes and mesh geometry. The cluster program label is not a selection key. */
export function resolveScope(model: PreviewModel, request: ScopeRequest): Membership[] {
  const shared = sharedZones(model);
  const row = (element: MorphElement, role: Membership["role"], reason: Membership["reason"]): Membership => ({
    id: element.id, role, reason, zoneId: element.zoneId, programLabel: element.programLabel, sharedZone: shared.has(element.zoneId),
  });
  if (request.scope === "whole-building") return model.elements.map((element) => row(element, "subject", "whole"));
  if (request.scope === "selected-chunks") {
    const ids = new Set(request.elementIds ?? []);
    const region = request.region ?? null;
    if (ids.size === 0 && !region) throw new Error("Selected Chunks needs element ids or a spatial region.");
    return model.elements.map((element) => {
      if (ids.has(element.id)) return row(element, "subject", "selected");
      if (region && overlaps(element, region)) return row(element, "subject", "region");
      return row(element, "context", "outside");
    });
  }
  const room = model.rooms.find((item) => item.roomId === request.roomId);
  if (!room) throw new Error("Room Program needs a room on the preview assembly.");
  const zoneIds = new Set(room.zoneIds);
  const zones = model.zones.filter((zone) => zoneIds.has(zone.id) && zone.points.length >= 3);
  if (zones.length === 0) throw new Error(`Room ${room.roomId} has no zone volumes.`);
  const chosen = new Map<string, Membership>();
  const bodies: MorphElement[] = [];
  for (const element of model.elements) {
    if (zoneIds.has(element.zoneId)) {
      chosen.set(element.id, row(element, "subject", "zone"));
      if (element.solidKind !== "ground-slab") bodies.push(element);
    } else if (element.solidKind !== "ground-slab" && hits(element, zones, inPrism)) {
      chosen.set(element.id, row(element, "subject", "geometry"));
      bodies.push(element);
    }
  }
  const cells = new Set<string>();
  for (const element of bodies) {
    const { positions } = element;
    for (let index = 0; index < positions.length; index += STRIDE * 3) {
      const x = positions[index];
      const y = positions[index + 1];
      const z = positions[index + 2];
      if (zones.some((zone) => nearPrism(x, y, z, zone))) cells.add(`${Math.round(x / CONNECT_FT)}:${Math.round(y / CONNECT_FT)}:${Math.round(z / CONNECT_FT)}`);
    }
  }
  for (const element of model.elements) {
    if (chosen.has(element.id) || element.solidKind === "ground-slab") continue;
    const { positions } = element;
    let touch = false;
    for (let index = 0; index < positions.length && !touch; index += STRIDE * 3) {
      const x = positions[index];
      const y = positions[index + 1];
      const z = positions[index + 2];
      if (!zones.some((zone) => nearPrism(x, y, z, zone))) continue;
      const cx = Math.round(x / CONNECT_FT);
      const cy = Math.round(y / CONNECT_FT);
      const cz = Math.round(z / CONNECT_FT);
      for (let dx = -1; dx <= 1 && !touch; dx += 1) for (let dy = -1; dy <= 1 && !touch; dy += 1) for (let dz = -1; dz <= 1 && !touch; dz += 1) {
        if (cells.has(`${cx + dx}:${cy + dy}:${cz + dz}`)) touch = true;
      }
    }
    if (touch) chosen.set(element.id, row(element, "subject", "connection"));
  }
  return model.elements.map((element) => chosen.get(element.id) ?? row(element, "context", "outside"));
}
