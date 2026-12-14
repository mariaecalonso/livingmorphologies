/**
 * Finished Enclosure display shell — browser fetch/save via binary parts.
 * Prefer static gzip under /enclosure-final-v1 (fast). API is fallback only.
 */
import type { PorousEnvelope } from "./porous-envelope";
import { DISPLAY_POLISH_ID, SHELL_BUILD_ID } from "./primary-shell-client";

export const FINAL_SHELL_CONTRACT = "enclosure-final-display-shell-v1";
export const FINAL_PUBLIC_PREFIX = "/enclosure-final-v1";

type FinalMeta = {
  contract: typeof FINAL_SHELL_CONTRACT;
  buildId: string;
  polishId: string;
  vertexCount: number;
  baseCount: number;
  faceCount: number;
  veilAudit: PorousEnvelope["veilAudit"];
  /** True only after cyan smoothing has been written. */
  smoothed?: boolean;
};

const PART_NAMES = [
  "positions.f32",
  "normals.f32",
  "indices.u32",
  "pore.f32",
  "rim.f32",
  "span.f32",
  "faceVerts.i32",
  "basis.i32",
  "basePore.f32",
] as const;

async function gunzip(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  if (typeof DecompressionStream === "undefined") return buffer;
  const stream = new Response(buffer).body;
  if (!stream) return buffer;
  return new Response(stream.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

async function fetchGzipPart(name: string): Promise<ArrayBuffer> {
  /**
   * Prefer the API RAM cache (fed from %LOCALAPPDATA%, not OneDrive).
   * Public static copies still live under OneDrive and were ~15s+ per part.
   */
  const qs = new URLSearchParams({ part: name, b: SHELL_BUILD_ID, p: DISPLAY_POLISH_ID });
  const response = await fetch(`/api/enclosure/final-shell?${qs}`, { cache: "force-cache" });
  if (response.ok) {
    const raw = await response.arrayBuffer();
    const flagged = response.headers.get("x-lm-shell-gzip") === "1";
    const bytes = new Uint8Array(raw);
    if (flagged || (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)) {
      return gunzip(raw);
    }
    return raw;
  }
  const staticUrl = `${FINAL_PUBLIC_PREFIX}/${name}.gz?b=${encodeURIComponent(SHELL_BUILD_ID)}&p=${encodeURIComponent(DISPLAY_POLISH_ID)}`;
  const fallback = await fetch(staticUrl, { cache: "force-cache" });
  if (!fallback.ok) throw new Error(`Missing shell part ${name}`);
  return gunzip(await fallback.arrayBuffer());
}

export type FinalDisplayShellHit = {
  envelope: PorousEnvelope;
  /** False when the durable save is pre-smooth end-of-crawl only. */
  smoothed: boolean;
};

export async function fetchFinalDisplayShell(
  onProgress?: (label: string) => void,
): Promise<FinalDisplayShellHit | null> {
  try {
    let meta: FinalMeta | null = null;
    try {
      const staticMeta = await fetch(`${FINAL_PUBLIC_PREFIX}/meta.json?b=${encodeURIComponent(SHELL_BUILD_ID)}`, {
        cache: "no-store",
      });
      if (staticMeta.ok) meta = (await staticMeta.json()) as FinalMeta;
    } catch {
      meta = null;
    }
    if (!meta) {
      const response = await fetch("/api/enclosure/final-shell", { cache: "no-store" });
      if (response.status === 404 || !response.ok) return null;
      const body = (await response.json()) as { ok?: boolean; meta?: FinalMeta };
      if (!body?.ok || !body.meta) return null;
      meta = body.meta;
    }
    if (meta.contract !== FINAL_SHELL_CONTRACT || meta.buildId !== SHELL_BUILD_ID) return null;

    const load = async (name: (typeof PART_NAMES)[number], label: string) => {
      onProgress?.(label);
      return fetchGzipPart(name);
    };

    const positions = new Float32Array(await load("positions.f32", "Loading finished enclosure · positions…"));
    const normals = new Float32Array(await load("normals.f32", "Loading finished enclosure · normals…"));
    const indices = new Uint32Array(await load("indices.u32", "Loading finished enclosure · indices…"));
    const pore = new Float32Array(await load("pore.f32", "Loading finished enclosure · pores…"));
    const rim = new Float32Array(await load("rim.f32", "Loading finished enclosure · rim…"));
    const span = new Float32Array(await load("span.f32", "Loading finished enclosure · span…"));
    const faceVerts = new Int32Array(await load("faceVerts.i32", "Loading finished enclosure · faces…"));
    const basis = new Int32Array(await load("basis.i32", "Loading finished enclosure · basis…"));
    const basePore = new Float32Array(await load("basePore.f32", "Loading finished enclosure · pore base…"));
    const faceCount = meta.faceCount;
    const vertexCount = meta.baseCount;
    return {
      smoothed: meta.smoothed === true,
      envelope: {
        positions,
        normals,
        indices,
        pore,
        rim,
        span,
        faceVerts,
        vertexCount: meta.vertexCount,
        baseCount: meta.baseCount,
        basis,
        basePore,
        shown: new Float32Array(faceCount).fill(1),
        shownAt: new Int32Array(faceCount).fill(0),
        scratchCover: new Float32Array(vertexCount),
        scratchWeight: new Float32Array(vertexCount),
        scratchShown: new Float32Array(faceCount),
        scratchAge: new Float32Array(vertexCount),
        veilAudit: meta.veilAudit,
      },
    };
  } catch {
    return null;
  }
}

function blobPart(view: ArrayBufferView) {
  const copy = new ArrayBuffer(view.byteLength);
  new Uint8Array(copy).set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return new Blob([copy], { type: "application/octet-stream" });
}

export async function persistFinalDisplayShell(
  env: PorousEnvelope,
  opts?: { smoothed?: boolean },
): Promise<boolean> {
  try {
    const pore = env.basePore?.length === env.pore.length ? env.basePore : env.pore;
    const meta: FinalMeta = {
      contract: FINAL_SHELL_CONTRACT,
      buildId: SHELL_BUILD_ID,
      polishId: DISPLAY_POLISH_ID,
      vertexCount: env.vertexCount,
      baseCount: env.baseCount,
      faceCount: env.shown.length,
      veilAudit: env.veilAudit,
      smoothed: opts?.smoothed ?? true,
    };
    const form = new FormData();
    form.set("meta", JSON.stringify(meta));
    form.set("positions.f32", blobPart(env.positions), "positions.f32");
    form.set("normals.f32", blobPart(env.normals), "normals.f32");
    form.set("indices.u32", blobPart(env.indices), "indices.u32");
    form.set("pore.f32", blobPart(env.pore), "pore.f32");
    form.set("rim.f32", blobPart(env.rim), "rim.f32");
    form.set("span.f32", blobPart(env.span), "span.f32");
    form.set("faceVerts.i32", blobPart(env.faceVerts), "faceVerts.i32");
    form.set("basis.i32", blobPart(env.basis), "basis.i32");
    form.set("basePore.f32", blobPart(pore), "basePore.f32");
    const response = await fetch("/api/enclosure/final-shell", { method: "POST", body: form });
    return response.ok;
  } catch {
    return false;
  }
}
