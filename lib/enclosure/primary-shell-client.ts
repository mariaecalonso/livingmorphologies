/**
 * Off-thread Primary Enclosure loader. Shared by the viewport and side diagrams.
 * Falls back to a deferred main-thread build if the worker cannot start.
 */
import { buildPorousEnvelope, type PorousEnvelope } from "./porous-envelope";
import type { ExteriorSurface } from "./substrate";
import type { PrimaryShellWorkerReply, PrimaryShellWorkerRequest } from "./primary-shell.worker";

type ShellInput = {
  surface: ExteriorSurface;
  openness: Float32Array;
  span: Float32Array;
  seeds: Array<{ x: number; y: number; z: number }>;
};

/** Bump when primary-enclosure geometry is restored so a stale in-tab build cannot linger. */
export const SHELL_BUILD_ID = "primary-enclosure-open-network-v23";
/**
 * Bump when display polish / seating / fairing changes.
 * Keeps the primary build cache; re-polishes from the stored base without a new growth crawl.
 */
export const DISPLAY_POLISH_ID = "display-polish-v36-open-pockets";

type ShellReadySlot = {
  id: string | null;
  built: PorousEnvelope | null;
};

/**
 * Cache only finished shells across Turbopack HMR.
 * In-flight promises must stay module-local — HMR kills workers and would leave a hung promise.
 */
const shellReady: ShellReadySlot = (() => {
  const g = globalThis as typeof globalThis & { __lmPrimaryShellReady?: ShellReadySlot };
  if (!g.__lmPrimaryShellReady) g.__lmPrimaryShellReady = { id: null, built: null };
  return g.__lmPrimaryShellReady;
})();

let shellWarm: Promise<PorousEnvelope | null> | null = null;
let shellWarmId: string | null = null;

function hydrate(reply: Extract<PrimaryShellWorkerReply, { ok: true }>): PorousEnvelope {
  const faceCount = reply.faceCount;
  const vertexCount = reply.baseCount;
  return {
    positions: reply.positions,
    normals: reply.normals,
    indices: reply.indices,
    pore: reply.pore,
    span: reply.span,
    rim: reply.rim,
    faceVerts: reply.faceVerts,
    vertexCount: reply.vertexCount,
    baseCount: reply.baseCount,
    basis: reply.basis,
    basePore: reply.basePore,
    shown: new Float32Array(faceCount),
    shownAt: new Int32Array(faceCount).fill(-1),
    scratchCover: new Float32Array(vertexCount),
    scratchWeight: new Float32Array(vertexCount),
    scratchShown: new Float32Array(faceCount),
    scratchAge: new Float32Array(vertexCount),
    veilAudit: reply.veilAudit,
  };
}

function runMainThread(input: ShellInput): Promise<PorousEnvelope | null> {
  return new Promise((resolve) => {
    window.setTimeout(() => {
      try {
        resolve(
          buildPorousEnvelope(
            input.surface,
            input.openness,
            input.span,
            input.seeds,
          ),
        );
      } catch {
        resolve(null);
      }
    }, 32);
  });
}

function runWorker(input: ShellInput): Promise<PorousEnvelope | null> {
  if (typeof window === "undefined" || typeof Worker === "undefined") {
    return runMainThread(input);
  }
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./primary-shell.worker.ts", import.meta.url), { type: "module" });
    } catch {
      void runMainThread(input).then(resolve);
      return;
    }
    const request: PrimaryShellWorkerRequest = {
      faceCount: input.surface.faceCount,
      centers: input.surface.centers,
      normals: input.surface.normals,
      areas: input.surface.areas,
      neighbors: input.surface.neighbors,
      corners: input.surface.corners,
      openness: input.openness,
      span: input.span,
      seeds: input.seeds,
    };
    let settled = false;
    const finish = (value: PorousEnvelope | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(watchdog);
      try {
        worker.terminate();
      } catch {
        /* already dead */
      }
      resolve(value);
    };
    /** HMR / stalled workers must not leave the lab stuck on “Building…”. */
    const watchdog = window.setTimeout(() => {
      try {
        worker.terminate();
      } catch {
        /* already dead */
      }
      void runMainThread(input).then(finish);
    }, 90_000);
    worker.onmessage = (event: MessageEvent<PrimaryShellWorkerReply>) => {
      const reply = event.data;
      if (!reply?.ok) {
        void runMainThread(input).then(finish);
        return;
      }
      finish(hydrate(reply));
    };
    worker.onerror = () => {
      void runMainThread(input).then(finish);
    };
    try {
      worker.postMessage(request);
    } catch {
      void runMainThread(input).then(finish);
    }
  });
}

/** One shared build per page load. Failed attempts clear so Play can retry. */
export function loadPrimaryShell(input: ShellInput) {
  if (shellReady.id === SHELL_BUILD_ID && shellReady.built) {
    return Promise.resolve(shellReady.built);
  }
  if (shellWarmId !== SHELL_BUILD_ID) {
    shellWarm = null;
    shellWarmId = SHELL_BUILD_ID;
  }
  if (!shellWarm) {
    shellWarm = runWorker(input)
      .then((built) => {
        if (!built) {
          shellWarm = null;
          shellWarmId = null;
          return null;
        }
        shellReady.id = SHELL_BUILD_ID;
        shellReady.built = built;
        return built;
      })
      .catch(() => {
        shellWarm = null;
        shellWarmId = null;
        return null;
      });
  }
  return shellWarm;
}
