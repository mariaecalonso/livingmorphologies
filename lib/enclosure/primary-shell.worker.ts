/// <reference lib="webworker" />
/**
 * Builds the locked Primary Enclosure off the UI thread.
 * Geometry stays in primary-enclosure.ts — this only hosts the call.
 */
import { buildPorousEnvelope, type ClusterVeilAudit } from "./porous-envelope";
import type { ExteriorSurface } from "./substrate";

export type PrimaryShellWorkerRequest = {
  faceCount: number;
  centers: Float32Array;
  normals: Float32Array;
  areas: Float32Array;
  neighbors: Int32Array;
  corners: Float32Array;
  openness: Float32Array;
  span: Float32Array;
  seeds: Array<{ x: number; y: number; z: number }>;
};

export type PrimaryShellWorkerReply =
  | {
      ok: true;
      positions: Float32Array;
      normals: Float32Array;
      indices: Uint32Array;
      pore: Float32Array;
      span: Float32Array;
      rim: Float32Array;
      faceVerts: Int32Array;
      basis: Int32Array;
      basePore: Float32Array;
      vertexCount: number;
      baseCount: number;
      faceCount: number;
      veilAudit: ClusterVeilAudit;
    }
  | { ok: false; error: string };

const worker = self as unknown as DedicatedWorkerGlobalScope;

worker.onmessage = (event: MessageEvent<PrimaryShellWorkerRequest>) => {
  try {
    const data = event.data;
    const surface: ExteriorSurface = {
      faceCount: data.faceCount,
      centers: data.centers,
      normals: data.normals,
      areas: data.areas,
      neighbors: data.neighbors,
      corners: data.corners,
    };
    const built = buildPorousEnvelope(surface, data.openness, data.span, data.seeds);
    if (!built) {
      const fail: PrimaryShellWorkerReply = { ok: false, error: "Primary enclosure could not be built." };
      worker.postMessage(fail);
      return;
    }
    const reply: PrimaryShellWorkerReply = {
      ok: true,
      positions: built.positions,
      normals: built.normals,
      indices: built.indices,
      pore: built.pore,
      span: built.span,
      rim: built.rim,
      faceVerts: built.faceVerts,
      basis: built.basis,
      basePore: built.basePore,
      vertexCount: built.vertexCount,
      baseCount: built.baseCount,
      faceCount: data.faceCount,
      veilAudit: built.veilAudit,
    };
    worker.postMessage(reply, [
      reply.positions.buffer,
      reply.normals.buffer,
      reply.indices.buffer,
      reply.pore.buffer,
      reply.span.buffer,
      reply.rim.buffer,
      reply.faceVerts.buffer,
      reply.basis.buffer,
      reply.basePore.buffer,
    ]);
  } catch (reason) {
    const fail: PrimaryShellWorkerReply = {
      ok: false,
      error: reason instanceof Error ? reason.message : "Primary enclosure worker failed.",
    };
    worker.postMessage(fail);
  }
};
