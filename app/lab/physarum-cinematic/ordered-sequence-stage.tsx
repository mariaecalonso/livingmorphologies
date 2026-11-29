"use client";

import { useEffect, useRef, useState } from "react";
import {
  ORDERED_FOOTAGE,
  ORDERED_FRAME_SRC,
  ORDERED_RENDER_H,
  ORDERED_RENDER_W,
  ORDERED_SEQUENCE_SECONDS,
} from "@/lib/cinematic-ordered-sequence";
import {
  createOrderedRuntime,
  paintOrderedSequence,
  type OrderedPlates,
} from "./ordered-sequence-draw";

type Transport = "idle" | "playing" | "paused";

function clockLabel(time: number) {
  const whole = Math.max(0, Math.floor(time));
  const minutes = Math.floor(whole / 60);
  const seconds = whole % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(src));
    image.src = src;
  });
}

function loadVideo(src: string) {
  return new Promise<HTMLVideoElement>((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.loop = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    let settled = false;
    const finish = () => {
      if (settled || video.readyState < 2 || video.videoWidth < 2) return;
      settled = true;
      video.removeEventListener("loadeddata", finish);
      video.removeEventListener("canplay", finish);
      resolve(video);
    };
    video.addEventListener("loadeddata", finish);
    video.addEventListener("canplay", finish);
    video.addEventListener("error", () => reject(new Error(src)), { once: true });
    video.src = src;
    video.load();
    /** Decode a real frame before the film starts so windows never open empty. */
    void video.play().then(async () => {
      try {
        if (video.duration > 0.25) video.currentTime = 0.12;
      } catch {
        /* ignore seek limits */
      }
      await new Promise((r) => setTimeout(r, 80));
      video.pause();
      finish();
    }).catch(() => undefined);
  });
}

async function postClipboard(blob: Blob) {
  const response = await fetch("/lab/physarum-video/copy", {
    method: "POST",
    headers: { "content-type": "video/mp4" },
    body: blob,
  });
  if (!response.ok) throw new Error("The video could not be copied.");
}

async function encodeOrderedFilm(plates: OrderedPlates) {
  const { Muxer, ArrayBufferTarget } = await import("mp4-muxer");
  const width = 1920;
  const height = 560;
  const fps = 30;
  const total = Math.round(ORDERED_SEQUENCE_SECONDS * fps);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("No canvas.");
  const source = document.createElement("canvas");
  source.width = ORDERED_RENDER_W;
  source.height = ORDERED_RENDER_H;
  const sourceCtx = source.getContext("2d", { alpha: false });
  if (!sourceCtx) throw new Error("No source canvas.");
  const runtime = createOrderedRuntime();
  const base = {
    width,
    height,
    bitrate: 6_000_000,
    framerate: fps,
    avc: { format: "avc" as const },
    hardwareAcceleration: "prefer-software" as const,
  };
  const codecs = ["avc1.640028", "avc1.4D4028", "avc1.42E01E"];
  let codec = "";
  for (const candidate of codecs) {
    const supported = await VideoEncoder.isConfigSupported({ ...base, codec: candidate });
    if (supported.supported) {
      codec = candidate;
      break;
    }
  }
  if (!codec) throw new Error("No encoder.");
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
    video: { codec: "avc", width, height, frameRate: fps },
  });
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: () => undefined,
  });
  encoder.configure({ ...base, codec, latencyMode: "quality" });
  for (let index = 0; index < total; index += 1) {
    while (encoder.encodeQueueSize > 8) await new Promise((resolve) => setTimeout(resolve, 0));
    const time = index / fps;
    paintOrderedSequence(sourceCtx, plates, time, true, runtime);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0, width, height);
    const frame = new VideoFrame(canvas, { timestamp: Math.round(time * 1_000_000), duration: Math.round(1_000_000 / fps) });
    encoder.encode(frame, { keyFrame: index % (fps * 2) === 0 });
    frame.close();
  }
  await encoder.flush();
  encoder.close();
  muxer.finalize();
  const blob = new Blob([target.buffer], { type: "video/mp4" });
  if (blob.size < 1000) throw new Error("Empty film.");
  return blob;
}

export function OrderedSequenceStage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const clock = useRef(0);
  const playingRef = useRef(false);
  const platesRef = useRef<OrderedPlates>({ frames: [], habitat: null, dish: null, maze: null });
  const runtimeRef = useRef(createOrderedRuntime());
  const filmBlob = useRef<Blob | null>(null);
  const scrubbing = useRef(false);
  const [transport, setTransport] = useState<Transport>("idle");
  const [shown, setShown] = useState(0);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState("Loading ordered sequence.");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const actions = useRef({ play: () => {}, pause: () => {} });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setStatus("Loading frames.");
        const frames = await Promise.all(ORDERED_FRAME_SRC.map((src) => loadImage(src)));
        if (cancelled) return;
        setStatus("Preloading footage.");
        const [habitat, dish, maze] = await Promise.all([
          loadVideo(ORDERED_FOOTAGE.habitat),
          loadVideo(ORDERED_FOOTAGE.dish),
          loadVideo(ORDERED_FOOTAGE.maze),
        ]);
        if (cancelled) return;
        platesRef.current = { frames, habitat, dish, maze };
        setReady(true);
        setStatus("");
        const embed = typeof window !== "undefined" && /(?:^|[?&])embed=1(?:&|$)/.test(window.location.search);
        if (embed) {
          playingRef.current = true;
          setTransport("playing");
        }
      } catch {
        if (!cancelled) setStatus("The ordered sequence could not be loaded.");
      }
    })();
    return () => {
      cancelled = true;
      const plates = platesRef.current;
      [plates.habitat, plates.dish, plates.maze].forEach((video) => {
        video?.pause();
        video?.removeAttribute("src");
        video?.load();
      });
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !ready) return;
    canvas.width = ORDERED_RENDER_W;
    canvas.height = ORDERED_RENDER_H;
    const ctx = canvas.getContext("2d", { alpha: false, desynchronized: false });
    if (!ctx) return;

    let handle = 0;
    let last = performance.now();
    const tick = (now: number) => {
      handle = requestAnimationFrame(tick);
      const step = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (playingRef.current) {
        clock.current += step;
        if (clock.current >= ORDERED_SEQUENCE_SECONDS) {
          clock.current = ORDERED_SEQUENCE_SECONDS;
          playingRef.current = false;
          setTransport("paused");
        }
      }
      if (!scrubbing.current) setShown(clock.current);
      paintOrderedSequence(ctx, platesRef.current, clock.current, playingRef.current, runtimeRef.current);
    };
    paintOrderedSequence(ctx, platesRef.current, clock.current, false, runtimeRef.current);
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [ready]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat) return;
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLButtonElement) return;
      event.preventDefault();
      if (playingRef.current) actions.current.pause();
      else actions.current.play();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const play = () => {
    if (clock.current >= ORDERED_SEQUENCE_SECONDS - 0.05) clock.current = 0;
    playingRef.current = true;
    setTransport("playing");
  };

  const pause = () => {
    playingRef.current = false;
    setTransport("paused");
  };

  const restart = () => {
    clock.current = 0;
    setShown(0);
    if (transport === "playing" || playingRef.current) {
      playingRef.current = true;
      setTransport("playing");
    }
  };

  const copyVideo = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setCopied(false);
    const wasPlaying = playingRef.current;
    playingRef.current = false;
    setTransport("paused");
    try {
      if (!filmBlob.current) {
        setStatus("Encoding the film.");
        filmBlob.current = await encodeOrderedFilm(platesRef.current);
      }
      setStatus("Copying the film.");
      await postClipboard(filmBlob.current);
      setCopied(true);
      setStatus("Video copied.");
    } catch {
      setStatus("The video could not be copied.");
    } finally {
      setBusy(false);
      if (wasPlaying) {
        playingRef.current = true;
        setTransport("playing");
      }
    }
  };

  actions.current = { play, pause };

  useEffect(() => {
    const api = {
      seek: (time: number) => {
        clock.current = Math.max(0, Math.min(ORDERED_SEQUENCE_SECONDS, time));
        setShown(clock.current);
      },
      play,
      pause,
      time: () => clock.current,
    };
    (window as Window & { __orderedSequence?: typeof api }).__orderedSequence = api;
    return () => {
      delete (window as Window & { __orderedSequence?: typeof api }).__orderedSequence;
    };
  });

  return (
    <div className="cine" data-transport={transport} data-ordered="1">
      <canvas
        ref={canvasRef}
        className="cine-picture"
        aria-label="Living Morphologies introduction"
        onClick={() => {
          if (playingRef.current) pause();
          else play();
        }}
      />
      <p className="cine-time">
        {clockLabel(shown)} / {clockLabel(ORDERED_SEQUENCE_SECONDS)}
      </p>
      {status ? <p className="cine-status">{status}</p> : null}
      <div className="cine-transport">
        <button type="button" aria-label="Play" aria-pressed={transport === "playing"} onClick={play}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.1 1.6v8.8l6.6-4.4z" /></svg>
        </button>
        <button type="button" aria-label="Pause" aria-pressed={transport === "paused"} onClick={pause}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 1.6h2.1v8.8H2.6zm4.7 0h2.1v8.8H7.3z" /></svg>
        </button>
        <button type="button" aria-label="Restart" onClick={restart}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M9.7 3.15A4.15 4.15 0 1 0 10.45 7" /><path d="M9.55 1.15v2.35H7.2" /></svg>
        </button>
        <button type="button" aria-label={copied ? "Video copied" : "Copy video"} aria-pressed={busy || copied} disabled={busy || !ready} onClick={() => void copyVideo()}>
          {copied ? (
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.15 6.2 4.7 8.75 9.85 3.2" /></svg>
          ) : (
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.4 1.5h6v6h-6z" /><path d="M1.6 4.3h6v6h-6z" /></svg>
          )}
        </button>
      </div>
      <input
        className="cine-scrub"
        type="range"
        min={0}
        max={ORDERED_SEQUENCE_SECONDS}
        step={0.05}
        value={Math.min(ORDERED_SEQUENCE_SECONDS, shown)}
        aria-label="Film time"
        onPointerDown={() => {
          scrubbing.current = true;
        }}
        onPointerUp={() => {
          scrubbing.current = false;
        }}
        onChange={(event) => {
          const time = Number(event.target.value);
          clock.current = time;
          setShown(time);
        }}
      />
    </div>
  );
}
