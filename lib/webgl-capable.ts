/** Quick probe: can this document create a WebGL context? The probe context is released immediately. */
export function webglContextAvailable() {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false })
      ?? canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false });
    if (!gl) return false;
    const lose = gl.getExtension("WEBGL_lose_context");
    lose?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** Create a THREE renderer without throwing when the browser is out of WebGL slots. */
export function createWebGLRenderer<T extends object>(
  Renderer: new (params: Record<string, unknown>) => T,
  params: Record<string, unknown>,
): T | null {
  try {
    return new Renderer(params);
  } catch {
    return null;
  }
}