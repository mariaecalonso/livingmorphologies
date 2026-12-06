import type { DrawingElement } from "./symbols";

export type SheetPoint = { x: number; y: number };

export type SnapSettings = {
  snap: boolean;
  snapFt: number;
  align: boolean;
};

/** Free placement unless snap or align is on. Coordinates are sheet feet. */
export function snapPoint(point: SheetPoint, settings: SnapSettings, others: readonly DrawingElement[] = []): SheetPoint {
  let x = point.x;
  let y = point.y;
  if (settings.snap && settings.snapFt > 0) {
    x = Math.round(x / settings.snapFt) * settings.snapFt;
    y = Math.round(y / settings.snapFt) * settings.snapFt;
  }
  if (settings.align) {
    const limit = 0.5;
    let bestX = Infinity;
    let bestY = Infinity;
    for (const other of others) {
      const dx = Math.abs(other.x - x);
      const dy = Math.abs(other.y - y);
      if (dx < limit && dx < Math.abs(bestX)) bestX = other.x - x;
      if (dy < limit && dy < Math.abs(bestY)) bestY = other.y - y;
    }
    if (Number.isFinite(bestX) && Math.abs(bestX) < limit) x += bestX;
    if (Number.isFinite(bestY) && Math.abs(bestY) < limit) y += bestY;
  }
  return { x, y };
}

export function translateElement(element: DrawingElement, dx: number, dy: number): DrawingElement {
  return {
    ...element,
    x: element.x + dx,
    y: element.y + dy,
    x2: element.x2 == null ? element.x2 : element.x2 + dx,
    y2: element.y2 == null ? element.y2 : element.y2 + dy,
  };
}

/** Locked elements stay. A group move skips locked members and does not pull the others apart by rewriting the locked one. */
export function moveUnlocked(elements: readonly DrawingElement[], ids: readonly string[], dx: number, dy: number): DrawingElement[] {
  const moving = new Set(ids);
  return elements.map((element) => moving.has(element.id) && !element.locked ? translateElement(element, dx, dy) : element);
}

export function duplicateElement(element: DrawingElement, id: string, offset = 2): DrawingElement {
  return translateElement({ ...element, id, locked: false }, offset, offset);
}

export function assignGroup(elements: readonly DrawingElement[], ids: readonly string[], groupId: string): DrawingElement[] {
  const chosen = new Set(ids);
  return elements.map((element) => chosen.has(element.id) ? { ...element, groupId } : element);
}

export function membersOf(elements: readonly DrawingElement[], element: DrawingElement): DrawingElement[] {
  if (!element.groupId) return [element];
  const members = elements.filter((item) => item.groupId === element.groupId);
  return members.length ? members : [element];
}
