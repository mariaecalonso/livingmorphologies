/// <reference lib="webworker" />

export type CapsulePreviewWorkerRequest = {
  id: number;
  body?: unknown;
  abort?: boolean;
};

export type CapsulePreviewWorkerReply = {
  id: number;
  ok: boolean;
  status: number;
  body: unknown;
  error?: string;
};

const worker = self as unknown as DedicatedWorkerGlobalScope;
const inflight = new Map<number, AbortController>();

worker.onmessage = async (event: MessageEvent<CapsulePreviewWorkerRequest>) => {
  const { id, body, abort } = event.data;
  if (abort) {
    inflight.get(id)?.abort();
    inflight.delete(id);
    return;
  }
  const controller = new AbortController();
  inflight.set(id, controller);
  try {
    const response = await fetch("/api/enclosure/capsule-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const payload = await response.json();
    const reply: CapsulePreviewWorkerReply = {
      id,
      ok: response.ok,
      status: response.status,
      body: payload,
    };
    worker.postMessage(reply);
  } catch (reason) {
    if (controller.signal.aborted) return;
    const reply: CapsulePreviewWorkerReply = {
      id,
      ok: false,
      status: 0,
      body: null,
      error: reason instanceof Error ? reason.message : "Capsule preview worker failed.",
    };
    worker.postMessage(reply);
  } finally {
    inflight.delete(id);
  }
};
