/**
 * How open an exterior face is allowed to stay.
 * 0 is a closed workspace wall. 1 is an open lobby wall.
 * Roofs compress that value so the roof stays mostly enclosed.
 */

export function roofWeight(normalY: number) {
  const t = (normalY - 0.4) / 0.38;
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

/** Program openness, pulled toward closed once the face turns up onto the roof. */
export function enclosureOpenness(program: number, normalY: number) {
  const value = program < 0 ? 0 : program > 1 ? 1 : program;
  const roof = roofWeight(normalY);
  const roofOpen = value * (0.08 + 0.22 * value);
  return value * (1 - roof) + roofOpen * roof;
}
