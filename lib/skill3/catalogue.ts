import type { NaturalContinuation } from "./continuations";

/** One field for the full continuation set. Six by four keeps the previews larger than an eight-by-three row on this wide view. */
export const CATALOGUE_COLUMNS = 6;
export const CATALOGUE_ROWS = 4;
export const CATALOGUE_SLOT_COUNT = CATALOGUE_COLUMNS * CATALOGUE_ROWS;

/** World spacing between module centers. A clear gap around each 20 module. */
export const CATALOGUE_PITCH = 38;
export const MODULE_HALF = 10;

/** Every continuation, in id order. This does not rank or drop any branch. */
export function catalogueSlots(continuations: readonly NaturalContinuation[]) {
  return [...continuations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Grid used to frame a catalogue field.
 * The 24-iteration field keeps at least six by four. A caller that passes another column count frames only the modules it has.
 */
export function catalogueSpan(count = CATALOGUE_SLOT_COUNT, columns = CATALOGUE_COLUMNS) {
  const filled = Math.max(count, 1);
  const rowCount = Math.max(1, Math.ceil(filled / columns));
  const rows = columns === CATALOGUE_COLUMNS ? Math.max(CATALOGUE_ROWS, rowCount) : rowCount;
  return { columns, rows };
}

/** Module center in the shared catalogue world. Index 0 is the left of the back row. */
export function catalogueOrigin(index: number, pitch = CATALOGUE_PITCH, count = CATALOGUE_SLOT_COUNT, columns = CATALOGUE_COLUMNS): [number, number, number] {
  const span = catalogueSpan(count, columns);
  const col = index % span.columns;
  const row = Math.floor(index / span.columns);
  const x = (col - (span.columns - 1) / 2) * pitch;
  const z = (row - (span.rows - 1) / 2) * pitch;
  return [x, 0, z];
}
