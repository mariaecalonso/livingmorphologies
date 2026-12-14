const ARCHETYPE_ID = /^[a-z0-9-]+$/;

export function parseRunKey(runKey: string) {
  const at = runKey.lastIndexOf("@");
  if (at <= 0 || at === runKey.length - 1) throw new Error(`invalid run key ${runKey}`);
  const archetypeId = runKey.slice(0, at);
  const controllerSeed = Number(runKey.slice(at + 1));
  if (!ARCHETYPE_ID.test(archetypeId) || !Number.isInteger(controllerSeed)) {
    throw new Error(`invalid run key ${runKey}`);
  }
  return { archetypeId, controllerSeed };
}
