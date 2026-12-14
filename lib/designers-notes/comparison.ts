/** Labels for a decision comparison. The kind names the relationship the plates actually have. */

export const COMPARISON_LABELS = {
  "before-after": ["Before", "After"],
  "alternatives-selected": ["Alternatives", "Selected"],
  "rejected-retained": ["Rejected", "Retained"],
  "initial-refined": ["Initial", "Refined"],
  "input-interpretation": ["Input", "Interpretation"],
} as const;

export type ComparisonKind = keyof typeof COMPARISON_LABELS;

export function comparisonLabels(
  kind: ComparisonKind,
  override?: readonly string[] | null,
): readonly [string, string] {
  if (override && override.length >= 2 && override[0] && override[1]) {
    return [override[0], override[1]];
  }
  return COMPARISON_LABELS[kind];
}

export function isComparisonKind(kind: string): kind is ComparisonKind {
  return Object.prototype.hasOwnProperty.call(COMPARISON_LABELS, kind);
}
