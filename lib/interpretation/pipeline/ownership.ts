import type { ZoneOwnershipConflict } from "./contracts";

export type ZoningIdentity = { id: string; name: string; kind: string };
export type RoomZoneAssignment = { roomId: string; zoneIds: string[] };

/**
 * Designer zoning names each zone once and does not assign a room.
 * Ownership is the confirmed room-location map. A conflict is a zone that
 * exists in zoning and is listed by more than one interior room.
 */
export function zoneOwnershipConflicts(
  zones: readonly ZoningIdentity[],
  rooms: readonly RoomZoneAssignment[],
): ZoneOwnershipConflict[] {
  const zoneOf = new Map<string, ZoningIdentity>();
  for (const zone of zones) {
    if (!zoneOf.has(zone.id)) zoneOf.set(zone.id, zone);
  }
  const claimants = new Map<string, string[]>();
  for (const room of rooms) {
    for (const zoneId of room.zoneIds) {
      if (!zoneOf.has(zoneId)) continue;
      const list = claimants.get(zoneId) ?? [];
      if (!list.includes(room.roomId)) list.push(room.roomId);
      claimants.set(zoneId, list);
    }
  }
  const conflicts: ZoneOwnershipConflict[] = [];
  for (const [zoneId, roomIds] of claimants) {
    if (roomIds.length < 2) continue;
    const zone = zoneOf.get(zoneId)!;
    conflicts.push({
      zoneId,
      zoneName: zone.name,
      kind: zone.kind,
      roomIds: [...roomIds].sort(),
      zoning: "skill5-designer-zoning-v1",
      assignment: "interpretation-room-locations-v1",
    });
  }
  return conflicts.sort((a, b) => a.zoneId.localeCompare(b.zoneId));
}

export function duplicateZoneIds(zones: readonly ZoningIdentity[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const zone of zones) {
    if (seen.has(zone.id)) duplicates.add(zone.id);
    seen.add(zone.id);
  }
  return [...duplicates].sort();
}

export function roomZonesMissingFromZoning(
  zones: readonly ZoningIdentity[],
  rooms: readonly RoomZoneAssignment[],
): { roomId: string; zoneId: string }[] {
  const known = new Set(zones.map((zone) => zone.id));
  const missing: { roomId: string; zoneId: string }[] = [];
  for (const room of rooms) {
    for (const zoneId of room.zoneIds) {
      if (!known.has(zoneId)) missing.push({ roomId: room.roomId, zoneId });
    }
  }
  return missing;
}
