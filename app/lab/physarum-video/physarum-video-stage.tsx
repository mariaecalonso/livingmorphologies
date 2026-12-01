"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BEHAVIOR_ROWS, BehaviorEvent, ClipFrame, SENTENCE_A, SENTENCE_STEP, STEPS_START, StepField, TITLE_EXIT, TITLE_REVEAL, VIDEOS_AT, beatPulse, bindPlayback, holdFilmMedia, liveTime, pushPlayback } from "./physarum-video-graphics";

type Transport = "idle" | "playing" | "paused";

const PROJECT = "/lab/physarum-video/media?clip=project";
const RECORDA = "/lab/physarum-video/media?clip=recorda";
const RECORDB = "/lab/physarum-video/media?clip=recordb";
const RECORDC = "/lab/physarum-video/media?clip=recordc";
const NETWORK = "/lab/physarum-video/media?clip=network";
const FRONT = "/lab/physarum-video/media?clip=front";
const DETAIL = "/physarum-detail.mp4";
const RECORDING = "/lab/physarum-video/media?clip=recording&v=190909";
const SCORE = "/lab/physarum-video/media?clip=score&v=original";
/** The picture and the song both begin on Play. */
const OPENING_HOLD = 0;
const ARRIVE = 1.35;
function frameBox(x: number, y: number, width: number, aspect: number, z: number) {
  return { x: `${x}%`, y: `${y}%`, w: `${width}%`, aspect, z };
}

const CLIPS = [
  { id: "network", delay: 0, frame: "field" as const, ...frameBox(0.7, -2.2, 25.5, 1.778, 4), crop: 1, source: { kind: "image" as const, src: NETWORK, start: 0, rate: 1, position: "50% 50%" } },
  { id: "detail", delay: 0.33, frame: "vein" as const, ...frameBox(40, -3.1, 24, 1.928, 6), crop: 1, source: { kind: "video" as const, src: DETAIL, start: 0.15, rate: 1, position: "50% 50%" } },
  { id: "record-c", delay: 0.66, frame: "vein" as const, ...frameBox(76, 3.4, 24, 1.6, 3), crop: 1, source: { kind: "video" as const, src: RECORDC, start: 0.4, rate: 1, position: "50% 50%" } },
  { id: "recording", delay: 0.99, frame: "bark" as const, ...frameBox(20, 24.5, 24, 1.438, 8), crop: 1, source: { kind: "video" as const, src: RECORDING, start: 0, rate: 1, position: "50% 50%" } },
  { id: "front", delay: 1.32, frame: "spore" as const, ...frameBox(54, 30.3, 24, 1.778, 5), crop: 1, source: { kind: "image" as const, src: FRONT, start: 0, rate: 1, position: "50% 50%" } },
  { id: "record-b", delay: 1.65, frame: "field" as const, ...frameBox(0, 53.4, 24, 1.6, 7), crop: 1, source: { kind: "video" as const, src: RECORDB, start: 0.3, rate: 1, position: "50% 50%" } },
  { id: "project", delay: 1.98, frame: "web" as const, ...frameBox(36.3, 58.8, 22.5, 1.778, 2), crop: 1, source: { kind: "video" as const, src: PROJECT, start: 0.4, rate: 1, position: "50% 50%" } },
  { id: "record-a", delay: 2.31, frame: "bark" as const, ...frameBox(72, 49.4, 24, 1.6, 9), crop: 1, source: { kind: "video" as const, src: RECORDA, start: 0.5, rate: 1, position: "50% 50%" } },
];

const FRAME_PULSE: Record<string, { every: number; size: number; glow: boolean }> = {
  network: { every: 1, size: 0.052, glow: true },
  detail: { every: 2, size: 0.016, glow: false },
  "record-c": { every: 1, size: 0.034, glow: true },
  recording: { every: 0.5, size: 0.02, glow: false },
  front: { every: 2, size: 0.046, glow: true },
  "record-b": { every: 0.5, size: 0.014, glow: false },
  project: { every: 1, size: 0.028, glow: false },
  "record-a": { every: 0.5, size: 0.04, glow: true },
};

const WINDOWS = CLIPS.map((clip) => ({
  ...clip,
  at: VIDEOS_AT + 1.4 + clip.delay,
})).sort((left, right) => left.at - right.at);

const EXPORT_END = VIDEOS_AT + 3.05 + ARRIVE + 6;
const FILM_END = EXPORT_END + OPENING_HOLD;

function scoreAt(filmTime: number) {
  return filmTime;
}

/** The file is silent until this note. A copy of it plays with the first graphic. */
const OPENING_NOTE = 1.7;
const OPENING_NOTE_SPAN = 2;
const OPENING_NOTE_AT = 0;
/** The full track waits until that copy has finished, then enters on the next note. */
const SCORE_DELAY = OPENING_NOTE_SPAN - OPENING_NOTE + 0.04;

function songTime(time: number) {
  return scoreAt(time);
}

function showTime(time: number) {
  return Math.max(0, time - OPENING_HOLD);
}

function clamp01(value: number) {
  return Math.max(0, Math.min(1, value));
}

function openAmount(time: number, start: number, end: number) {
  return clamp01((time - start) / (end - start));
}

export function PhysarumVideoStage() {
  const [transport, setTransport] = useState<Transport>("idle");
  const [take, setTake] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [readyFile, setReadyFile] = useState<Blob | null>(null);
  const clock = useRef(0);
  const sceneRef = useRef<HTMLDivElement>(null);
  const exportCanvasRef = useRef<HTMLCanvasElement>(null);
  const exportStop = useRef<(() => void) | null>(null);
  const saveChoice = useRef<Promise<FileSystemFileHandle | null>>(Promise.resolve(null));
  const saveCancelled = useRef(false);
  const fileSink = useRef<FileSystemWritableFileStream | null>(null);
  const videoBlob = useRef<Blob | null>(null);
  const exportMode = useRef<"file" | "clipboard">("file");
  const [copying, setCopying] = useState(false);
  const [copyReady, setCopyReady] = useState(false);
  const [copied, setCopied] = useState(false);
  const scoreRef = useRef<HTMLAudioElement>(null);
  const echoRef = useRef<HTMLAudioElement>(null);
  const scoreJoined = useRef(false);
  const scoreUnlocked = useRef(false);

  const holdEcho = (time: number, playing: boolean) => {
    const echo = echoRef.current;
    if (!echo) return;
    const local = time - OPENING_NOTE_AT;
    const inside = playing && local >= 0 && local < OPENING_NOTE_SPAN;
    if (!inside) {
      if (!echo.paused) echo.pause();
      return;
    }
    const fade = Math.min(1, local / 0.03, (OPENING_NOTE_SPAN - local) / 0.05);
    echo.volume = fade;
    if (echo.playbackRate !== 1) echo.playbackRate = 1;
    if (!echo.paused) return;
    try {
      echo.currentTime = OPENING_NOTE + local;
    } catch {
      /* The copy is not seekable on this frame yet. */
    }
    void echo.play().catch(() => undefined);
  };

  const holdScore = (time: number, playing: boolean) => {
    const audio = scoreRef.current;
    if (!audio) return;
    const song = songTime(time);
    const duration = Number.isFinite(audio.duration) ? audio.duration : 46;
    const ended = time >= FILM_END || song >= duration - 0.05;
    if (!playing || ended) {
      audio.pause();
      scoreJoined.current = false;
      holdEcho(time, false);
      return;
    }
    if (!scoreUnlocked.current) {
      scoreUnlocked.current = true;
      audio.volume = 0;
      void audio.play().then(() => {
        if (!scoreJoined.current) audio.pause();
      }).catch(() => undefined);
    }
    const handoff = OPENING_NOTE_AT + OPENING_NOTE_SPAN + 0.04;
    if (time < handoff) {
      audio.volume = 0;
      scoreJoined.current = false;
      if (!audio.paused) audio.pause();
    } else {
      const fade = Math.min(1, (time - handoff) / 0.05);
      audio.volume = fade;
      if (audio.playbackRate !== 1) audio.playbackRate = 1;
      if (!scoreJoined.current) {
        scoreJoined.current = true;
        try {
          audio.currentTime = Math.max(0, time - SCORE_DELAY);
        } catch {
          /* The file is not seekable on this frame yet. */
        }
      }
      if (audio.paused) void audio.play().catch(() => undefined);
    }
    holdEcho(time, true);
  };

  useEffect(() => {
    if (transport !== "playing" || exporting) return;
    let handle = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const step = Math.min(0.05, (now - last) / 1000);
      last = now;
      /** Timeline always runs; the forage plate draws when its video is ready. */
      clock.current += step;
      try {
        holdScore(clock.current, true);
        pushPlayback(showTime(clock.current));
      } catch {
        /* Keep the show moving if a frame paint fails. */
      }
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [transport, take, exporting]);

  useEffect(() => {
    if (transport === "playing" && !exporting) return;
    scoreRef.current?.pause();
    echoRef.current?.pause();
  }, [transport, exporting]);

  useEffect(() => {
    if (!exporting) return;
    const scene = sceneRef.current;
    const canvas = exportCanvasRef.current;
    if (!scene || !canvas || typeof VideoEncoder === "undefined") {
      setCopying(false);
      setExporting(false);
      return;
    }
    const sourceWidth = Math.max(2, scene.clientWidth);
    const sourceHeight = Math.max(2, scene.clientHeight);
    const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
    canvas.width = even(Math.min(1920, sourceWidth));
    canvas.height = even(canvas.width * sourceHeight / sourceWidth);
    const context = canvas.getContext("2d");
    if (!context) {
      setCopying(false);
      setExporting(false);
      return;
    }
    let disposed = false;
    let frameHandle = 0;
    let encoder: VideoEncoder | null = null;
    let audioEncoder: AudioEncoder | null = null;
    let closed = false;
    const run = async () => {
      const { Muxer, ArrayBufferTarget } = await import("mp4-muxer");
      if (disposed) return;
      const width = canvas.width;
      const height = canvas.height;
      const base = {
        width,
        height,
        bitrate: 5_000_000,
        framerate: 30,
        avc: { format: "avc" as const },
        hardwareAcceleration: "no-preference" as const,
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
      if (disposed) return;
      if (!codec) {
        setCopying(false);
        setExporting(false);
        return;
      }
      const score = await loadScore();
      if (disposed) return;
      const target = new ArrayBufferTarget();
      const muxer = new Muxer({
        target,
        fastStart: "in-memory",
        firstTimestampBehavior: "cross-track-offset",
        video: { codec: "avc", width, height, frameRate: 30 },
        ...(score ? { audio: { codec: "aac" as const, numberOfChannels: score.channels.length, sampleRate: score.rate } } : {}),
      });
      let failed = false;
      let finish = () => {};
      let audioSample = 0;
      const audioFrame = 1024;
      if (score) {
        audioEncoder = new AudioEncoder({
          output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
          error: (error) => {
            console.error(error);
            failed = true;
            finish();
          },
        });
        audioEncoder.configure({
          codec: "mp4a.40.2",
          numberOfChannels: score.channels.length,
          sampleRate: score.rate,
          bitrate: 192_000,
        });
      }
      const writeScore = (until: number) => {
        if (!score || !audioEncoder || audioEncoder.state !== "configured") return;
        const end = Math.floor(Math.max(0, until) * score.rate);
        while (audioSample + audioFrame <= end) {
          const data = new Float32Array(audioFrame * score.channels.length);
          for (let index = 0; index < audioFrame; index += 1) {
            const film = (audioSample + index) / score.rate;
            const song = scoreAt(film);
            for (let channel = 0; channel < score.channels.length; channel += 1) {
              data[channel * audioFrame + index] = songSample(score.channels[channel], score.sourceRate, song);
            }
          }
          const packet = new AudioData({
            format: "f32-planar",
            sampleRate: score.rate,
            numberOfFrames: audioFrame,
            numberOfChannels: score.channels.length,
            timestamp: Math.round((audioSample / score.rate) * 1_000_000),
            data,
          });
          audioEncoder.encode(packet);
          packet.close();
          audioSample += audioFrame;
        }
      };
      encoder = new VideoEncoder({
        output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        error: (error) => {
          console.error(error);
          failed = true;
          finish();
        },
      });
      encoder.configure({ ...base, codec, latencyMode: "realtime" });
      let lastTimestamp = -1;
      let lastKey = -1;
      const capture = () => {
        if (!encoder || encoder.state !== "configured") return;
        const timestamp = Math.round(clock.current * 1_000_000);
        if (timestamp <= lastTimestamp) return;
        const frame = new VideoFrame(canvas, { timestamp });
        const keyFrame = lastKey < 0 || timestamp - lastKey >= 2_000_000;
        encoder.encode(frame, { keyFrame });
        frame.close();
        lastTimestamp = timestamp;
        if (keyFrame) lastKey = timestamp;
      };
      finish = () => {
        if (closed) return;
        closed = true;
        clipsHeld = false;
        holdFilmMedia(false);
        cancelAnimationFrame(frameHandle);
        void (async () => {
          const sink = fileSink.current;
          try {
            if (encoder && encoder.state === "configured") {
              paintScene(context, canvas, scene);
              capture();
              writeScore(clock.current);
              if (audioEncoder && audioEncoder.state === "configured") await audioEncoder.flush();
              await encoder.flush();
            }
            if (disposed) return;
            if (failed || saveCancelled.current || lastTimestamp < 0) {
              await sink?.abort();
              fileSink.current = null;
              if (exportMode.current === "clipboard") setCopyReady(false);
              return;
            }
            muxer.finalize();
            const blob = new Blob([target.buffer], { type: "video/mp4" });
            fileSink.current = null;
            if (blob.size < 1000) {
              await sink?.abort();
              return;
            }
            videoBlob.current = blob;
            if (exportMode.current === "clipboard") {
              await sink?.abort();
              await postClipboard(blob);
              setCopied(true);
              setCopyReady(false);
              return;
            }
            const handle = await saveChoice.current;
            if (sink) {
              await sink.write(blob);
              await sink.close();
            } else if (handle) await writeRecording(handle, blob);
            else setReadyFile(blob);
          } catch (error) {
            console.error(error);
            if (sink) await sink.abort().catch(() => undefined);
            fileSink.current = null;
            if (exportMode.current === "clipboard" && videoBlob.current) setCopyReady(true);
          } finally {
            if (audioEncoder && audioEncoder.state !== "closed") audioEncoder.close();
            if (encoder && encoder.state !== "closed") encoder.close();
            setCopying(false);
            setExporting(false);
          }
        })();
      };
      exportStop.current = finish;
      clipsHeld = false;
      holdFilmMedia(false);
      clock.current = 0;
      pushPlayback(0);
      let last = performance.now();
      let nextCapture = 0;
      const paint = (now: number) => {
        if (disposed || closed || failed) return;
        const wall = Math.max(0.001, (now - last) / 1000);
        const step = Math.min(0.5, wall);
        last = now;
        clock.current = Math.min(FILM_END, clock.current + step);
        try {
          holdScore(clock.current, true);
          writeScore(clock.current);
          const shown = showTime(clock.current);
          pushPlayback(shown);
          if (clock.current + 0.0001 >= nextCapture) {
            paintScene(context, canvas, scene);
            capture();
            nextCapture += 1 / 30;
          }
        } catch (error) {
          console.error(error);
          failed = true;
          finish();
          return;
        }
        if (clock.current >= FILM_END) finish();
        else frameHandle = requestAnimationFrame(paint);
      };
      frameHandle = requestAnimationFrame(paint);
    };
    void run().catch((error: unknown) => {
      console.error(error);
      if (!disposed) {
        setCopying(false);
        setExporting(false);
      }
    });
    return () => {
      disposed = true;
      clipsHeld = false;
      holdFilmMedia(false);
      exportStop.current = null;
      cancelAnimationFrame(frameHandle);
      if (!closed) {
        closed = true;
        if (audioEncoder && audioEncoder.state !== "closed") audioEncoder.close();
        if (encoder && encoder.state !== "closed") encoder.close();
      }
    };
  }, [exporting, take]);

  const restart = () => {
    clock.current = 0;
    pushPlayback(0);
    if (scoreRef.current) scoreRef.current.currentTime = 0;
    if (echoRef.current) echoRef.current.pause();
    holdScore(0, true);
    setTake((current) => current + 1);
    setTransport("playing");
  };

  const beginRecording = () => {
    saveCancelled.current = false;
    setReadyFile(null);
    setCopied(false);
    clock.current = 0;
    pushPlayback(0);
    if (scoreRef.current) {
      scoreRef.current.pause();
      scoreRef.current.currentTime = 0;
    }
    setTake((current) => current + 1);
    setTransport("playing");
    setExporting(true);
  };

  const copyVideo = () => {
    if (exporting) return;
    const existing = videoBlob.current;
    if (existing) {
      setCopying(true);
      setCopied(false);
      void postClipboard(existing).then(() => {
        setCopied(true);
        setCopyReady(false);
      }).catch(() => setCopyReady(true)).finally(() => setCopying(false));
      return;
    }
    exportMode.current = "clipboard";
    setCopying(true);
    setCopied(false);
    setCopyReady(false);
    fileSink.current = null;
    saveChoice.current = Promise.resolve(null);
    beginRecording();
  };

  const exportVideo = () => {
    if (readyFile) {
      saveRecording(readyFile, "physarum-video.mp4");
      setReadyFile(null);
      return;
    }
    if (exporting) return;
    exportMode.current = "file";
    fileSink.current = null;
    saveChoice.current = requestSaveFile("physarum-video.mp4", { "video/mp4": [".mp4"] }).then(async (handle: FileSystemFileHandle | null) => {
      if (!handle || saveCancelled.current) return null;
      try {
        fileSink.current = await handle.createWritable();
      } catch {
        fileSink.current = null;
      }
      return handle;
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") {
        saveCancelled.current = true;
        exportStop.current?.();
      }
      return null;
    });
    beginRecording();
  };

  return (
    <div className="temp-physarum-video" data-transport={transport} data-take={take} data-exporting={exporting ? "on" : undefined}>
      <svg className="pv-clear-ground" width="0" height="0" aria-hidden="true">
        <filter id="pv-clear-ground" colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
          <feColorMatrix in="SourceGraphic" type="saturate" values="0" result="gray" />
          <feColorMatrix in="gray" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.2126 0.7152 0.0722 0 0" result="lum" />
          <feComponentTransfer in="lum" result="gate">
            <feFuncA type="linear" slope="7" intercept="-0.85" />
          </feComponentTransfer>
          <feComposite in="gray" in2="gate" operator="in" />
        </filter>
      </svg>
      <audio ref={scoreRef} className="pv-score" src={SCORE} preload="auto" />
      <audio ref={echoRef} className="pv-score" src={SCORE} preload="auto" />
      <canvas ref={exportCanvasRef} className="pv-export-canvas" />
      <div className="pv-scene" key={take} ref={sceneRef}>
        <StepField />
        <BehaviorEvent part="trail" />
        <Intro />
        <VideoStack playing={transport === "playing"} />
        <BehaviorEvent part="word" />
      </div>
      <div className="temp-physarum-video-transport">
        <button type="button" aria-label="Play" aria-pressed={transport === "playing"} onClick={() => { setTransport("playing"); holdScore(clock.current, true); }}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.1 1.6v8.8l6.6-4.4z" /></svg>
        </button>
        <button type="button" aria-label="Pause" aria-pressed={transport === "paused"} onClick={() => { holdScore(clock.current, false); setTransport((current) => (current === "playing" ? "paused" : current)); }}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 1.6h2.1v8.8H2.6zm4.7 0h2.1v8.8H7.3z" /></svg>
        </button>
        <button type="button" aria-label="Restart" onClick={restart}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M9.7 3.15A4.15 4.15 0 1 0 10.45 7" /><path d="M9.55 1.15v2.35H7.2" /></svg>
        </button>
      </div>
      <div className="pv-corner">
        <button type="button" className="pv-copy" aria-label={copied ? "Video copied" : "Copy video"} aria-pressed={copying || copied} data-ready={copied || copyReady ? "true" : undefined} onClick={copyVideo}>
          {copied ? (
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.15 6.2 4.7 8.75 9.85 3.2" /></svg>
          ) : (
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.4 1.5h6v6h-6z" /><path d="M1.6 4.3h6v6h-6z" /></svg>
          )}
        </button>
        <button type="button" className="pv-export" aria-label={readyFile ? "Save video" : "Export video"} aria-pressed={(exporting && exportMode.current === "file") || readyFile !== null} data-ready={readyFile ? "true" : undefined} onClick={exportVideo}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.4v6.2M3.4 5.2 6 7.8l2.6-2.6M2 10.2h8" /></svg>
        </button>
      </div>
    </div>
  );
}

let footageBuffer: HTMLCanvasElement | null = null;

function footageLayer(width: number, height: number) {
  const layerWidth = Math.max(1, Math.round(width));
  const layerHeight = Math.max(1, Math.round(height));
  if (!footageBuffer || footageBuffer.width !== layerWidth || footageBuffer.height !== layerHeight) {
    footageBuffer = document.createElement("canvas");
    footageBuffer.width = layerWidth;
    footageBuffer.height = layerHeight;
  }
  return footageBuffer;
}

function paintFootageMask(layer: CanvasRenderingContext2D, footage: HTMLElement, width: number, height: number) {
  const image = getComputedStyle(footage).maskImage || getComputedStyle(footage).getPropertyValue("-webkit-mask-image");
  if (!image || image === "none") return;
  const gradient = /linear-gradient\(\s*(?:(?:to bottom|180deg)\s*,\s*)?([\s\S]*)\)\s*$/i.exec(image.trim());
  if (!gradient) return;
  const stops = [...gradient[1].matchAll(/(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}|transparent|[a-z]+)\s+(-?[\d.]+)%/g)];
  if (stops.length < 2) return;
  layer.save();
  layer.globalCompositeOperation = "destination-in";
  layer.fillStyle = "#000000";
  let open = false;
  let openAt = 0;
  stops.forEach((stop) => {
    const color = stop[1].toLowerCase().replace(/\s+/g, "");
    const at = (Number(stop[2]) / 100) * height;
    const opaque = color !== "transparent" && color !== "rgba(0,0,0,0)";
    if (opaque && !open) {
      open = true;
      openAt = at;
    } else if (!opaque && open) {
      layer.fillRect(0, openAt, width, Math.max(0, at - openAt));
      open = false;
    }
  });
  if (open) layer.fillRect(0, openAt, width, Math.max(0, height - openAt));
  layer.restore();
}

function glowHeight(scene: HTMLElement) {
  return scene.ownerDocument.defaultView?.innerHeight || scene.getBoundingClientRect().height;
}

let glowBuffer: HTMLCanvasElement | null = null;

function paintPlateGlow(context: CanvasRenderingContext2D, box: DOMRect, viewportHeight: number) {
  const cyan = viewportHeight * 0.014;
  const orange = viewportHeight * 0.022;
  const pad = Math.ceil(orange * 3);
  const width = Math.max(1, Math.ceil(box.width + pad * 2));
  const height = Math.max(1, Math.ceil(box.height + pad * 2));
  if (!glowBuffer || glowBuffer.width < width || glowBuffer.height < height) {
    glowBuffer = document.createElement("canvas");
    glowBuffer.width = width;
    glowBuffer.height = height;
  }
  const layer = glowBuffer.getContext("2d");
  if (!layer) return;
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.globalCompositeOperation = "source-over";
  layer.clearRect(0, 0, width, height);
  const halo = (color: string, blur: number) => {
    layer.save();
    layer.shadowColor = color;
    layer.shadowBlur = blur;
    layer.fillStyle = "#000000";
    layer.fillRect(pad, pad, box.width, box.height);
    layer.restore();
    layer.save();
    layer.globalCompositeOperation = "destination-out";
    layer.fillStyle = "#000000";
    layer.fillRect(pad, pad, box.width, box.height);
    layer.restore();
  };
  halo("rgba(73, 214, 222, 0.55)", cyan);
  halo("rgba(199, 126, 95, 0.28)", orange);
  context.save();
  context.shadowColor = "transparent";
  context.shadowBlur = 0;
  context.drawImage(glowBuffer, box.left - pad, box.top - pad, width, height);
  context.restore();
}

function footageIsMasked(footage: HTMLElement) {
  const image = getComputedStyle(footage).maskImage || getComputedStyle(footage).getPropertyValue("-webkit-mask-image");
  return Boolean(image && image !== "none");
}

function clearDarkGround(layer: CanvasRenderingContext2D, width: number, height: number) {
  const pixels = layer.getImageData(0, 0, width, height);
  const data = pixels.data;
  for (let index = 0; index < data.length; index += 4) {
    const tone = Math.round(0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2]);
    const gate = Math.min(1, Math.max(0, (tone / 255) * 7 - 0.85));
    data[index] = tone;
    data[index + 1] = tone;
    data[index + 2] = tone;
    data[index + 3] = Math.round(data[index + 3] * gate);
  }
  layer.putImageData(pixels, 0, 0);
}

function drawFootage(context: CanvasRenderingContext2D, media: HTMLVideoElement | HTMLImageElement, box: DOMRect) {
  const visual = media.getBoundingClientRect();
  const frame = coverFrame(media, visual);
  if (!frame) return;
  const layer = footageLayer(Math.round(box.width), Math.round(box.height));
  const layerContext = layer.getContext("2d");
  if (!layerContext) return;
  layerContext.setTransform(1, 0, 0, 1, 0, 0);
  layerContext.clearRect(0, 0, layer.width, layer.height);
  layerContext.imageSmoothingEnabled = true;
  layerContext.imageSmoothingQuality = "high";
  const toX = (value: number) => ((value - box.left) / box.width) * layer.width;
  const toY = (value: number) => ((value - box.top) / box.height) * layer.height;
  layerContext.drawImage(media, toX(frame.x), toY(frame.y), (frame.width / box.width) * layer.width, (frame.height / box.height) * layer.height);
  clearDarkGround(layerContext, layer.width, layer.height);
  context.save();
  context.beginPath();
  context.rect(box.left, box.top, box.width, box.height);
  context.clip();
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(layer, box.left, box.top, box.width, box.height);
  context.restore();
}

function paintScene(context: CanvasRenderingContext2D, canvas: HTMLCanvasElement, scene: HTMLDivElement) {
  const bounds = scene.getBoundingClientRect();
  const scaleX = canvas.width / Math.max(1, bounds.width);
  const scaleY = canvas.height / Math.max(1, bounds.height);
  context.setTransform(scaleX, 0, 0, scaleY, -bounds.left * scaleX, -bounds.top * scaleY);
  context.globalAlpha = 1;
  context.globalCompositeOperation = "source-over";
  context.filter = "none";
  context.fillStyle = "#000000";
  context.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);
  scene.querySelectorAll<HTMLCanvasElement>(".pv-step-field").forEach((field) => {
    if (field.width <= 0) return;
    context.globalAlpha = Number(getComputedStyle(field).opacity) || 0;
    context.drawImage(field, bounds.left, bounds.top, bounds.width, bounds.height);
    context.globalAlpha = 1;
  });
  paintVectors(context, scene, bounds, scaleX, scaleY, "svg.pv-diagram, svg.pv-opening");
  const windows = [...scene.querySelectorAll<HTMLElement>(".pv-window")].sort((left, right) => (
    Number(getComputedStyle(left).zIndex || 0) - Number(getComputedStyle(right).zIndex || 0)
  ));
  windows.forEach((figure) => {
    const media = figure.querySelector<HTMLVideoElement | HTMLImageElement>("video, img");
    const footage = figure.querySelector<HTMLElement>(".pv-footage");
    if (footage) {
      const plate = clipBox(footage);
      if (plate.width > 1 && plate.height > 1) paintPlateGlow(context, plate, glowHeight(scene));
    }
    if (media && footage) {
      const box = clipBox(footage);
      if (box.width >= 1 && box.height >= 1) {
        const layer = footageLayer(box.width, box.height);
        const layerContext = layer.getContext("2d");
        if (layerContext) {
          const masked = footageIsMasked(footage);
          if (!masked) {
            drawFootage(context, media, box);
          } else {
            layerContext.setTransform(1, 0, 0, 1, 0, 0);
            layerContext.clearRect(0, 0, layer.width, layer.height);
            const visual = media.getBoundingClientRect();
            const frame = coverFrame(media, visual);
            if (frame) {
              const toX = (value: number) => ((value - box.left) / box.width) * layer.width;
              const toY = (value: number) => ((value - box.top) / box.height) * layer.height;
              layerContext.imageSmoothingEnabled = true;
              layerContext.imageSmoothingQuality = "high";
              layerContext.drawImage(media, toX(frame.x), toY(frame.y), (frame.width / box.width) * layer.width, (frame.height / box.height) * layer.height);
              clearDarkGround(layerContext, layer.width, layer.height);
            }
            paintFootageMask(layerContext, footage, layer.width, layer.height);
            context.save();
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = "high";
            context.drawImage(layer, box.left, box.top, box.width, box.height);
            context.restore();
          }
          if (footage.dataset.locked === "1") {
            context.save();
            context.strokeStyle = "rgba(255, 255, 255, 0.45)";
            context.lineWidth = 1;
            context.strokeRect(box.left + 0.5, box.top + 0.5, box.width - 1, box.height - 1);
            context.restore();
          }
        }
      }
    }
    const fissure = figure.querySelector<HTMLElement>(".pv-fissure");
    if (fissure) {
      const opacity = stackedOpacity(fissure, scene);
      const bar = fissure.getBoundingClientRect();
      if (opacity > 0.02 && bar.width > 1 && bar.height > 0) {
        context.save();
        context.globalAlpha = opacity;
        context.shadowColor = "rgba(255, 255, 255, 0.95)";
        context.shadowBlur = Math.max(6, bounds.height * 0.016);
        context.fillStyle = "#ffffff";
        context.fillRect(bar.left, bar.top, bar.width, Math.max(bar.height, 1));
        context.restore();
      }
    }
    paintVectors(context, scene, bounds, scaleX, scaleY, "svg.pv-frame-svg", figure);
  });
  context.filter = "none";
  context.globalCompositeOperation = "source-over";
  context.globalAlpha = 1;
  scene.querySelectorAll<HTMLElement>(".pv-fragment, .pv-echo, .pv-name, .pv-species, .pv-line, .pv-word").forEach((element) => {
    const opacity = stackedOpacity(element, scene);
    if (opacity < 0.02) return;
    const box = element.getBoundingClientRect();
    if (element.classList.contains("pv-rule")) {
      context.globalAlpha = opacity;
      context.fillStyle = "rgba(255, 255, 255, 0.72)";
      context.fillRect(box.left, box.top, box.width, box.height);
      return;
    }
    const sweeps = [...element.querySelectorAll<HTMLElement>(":scope .pv-sweep")];
    if (sweeps.length > 0) {
      sweeps.forEach((sweep) => {
        const reveal = sweep.dataset.reveal != null && sweep.dataset.reveal !== ""
          ? Number(sweep.dataset.reveal)
          : clamp01((liveTime.current - Number(sweep.dataset.start ?? 0)) / 0.14);
        if (reveal <= 0.02) return;
        const sweepBox = sweep.getBoundingClientRect();
        const style = getComputedStyle(sweep);
        context.save();
        context.beginPath();
        context.rect(sweepBox.left, sweepBox.top, sweepBox.width * reveal, sweepBox.height);
        context.clip();
        context.globalAlpha = opacity;
        context.fillStyle = style.color === "transparent" || style.color === "rgba(0, 0, 0, 0)" ? "#ffffff" : style.color;
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        context.textBaseline = "top";
        context.letterSpacing = style.letterSpacing;
        context.fillText(sweep.innerText, sweepBox.left, sweepBox.top);
        context.restore();
      });
      return;
    }
    const clipped = visibleBox(element, scene);
    if (clipped.width < 1 || clipped.height < 1) return;
    const style = getComputedStyle(element);
    context.save();
    context.beginPath();
    context.rect(clipped.left, clipped.top, clipped.width, clipped.height);
    context.clip();
    context.globalAlpha = opacity;
    context.globalCompositeOperation = "source-over";
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    context.textBaseline = "top";
    context.letterSpacing = style.letterSpacing;
    const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.45;
    const lines = element.innerText.split("\n");
    if (element.classList.contains("pv-word")) {
      const gradient = context.createLinearGradient(box.left, box.top, box.right, box.bottom);
      gradient.addColorStop(0, "#49d7de");
      gradient.addColorStop(0.46, "#f4f4f0");
      gradient.addColorStop(1, "#c77e5f");
      context.lineJoin = "round";
      context.lineWidth = Math.max(4, Number.parseFloat(style.fontSize) * 0.11);
      context.strokeStyle = gradient;
      context.shadowColor = "rgba(73, 215, 222, 0.85)";
      context.shadowBlur = Math.max(8, Number.parseFloat(style.fontSize) * 0.16);
      lines.forEach((line, index) => context.strokeText(line, box.left, box.top + index * lineHeight));
      context.shadowColor = "rgba(199, 126, 95, 0.7)";
      context.shadowBlur = Math.max(10, Number.parseFloat(style.fontSize) * 0.22);
      lines.forEach((line, index) => context.strokeText(line, box.left, box.top + index * lineHeight));
      context.shadowBlur = 0;
      context.fillStyle = "#ffffff";
      lines.forEach((line, index) => context.fillText(line, box.left, box.top + index * lineHeight));
      context.restore();
      return;
    }
    context.fillStyle = style.color;
    lines.forEach((line, index) => {
      context.fillText(line, box.left, box.top + index * lineHeight);
    });
    context.restore();
  });
  context.globalAlpha = 1;
  context.globalCompositeOperation = "source-over";
}

function stackedOpacity(element: Element, scene: HTMLElement) {
  let opacity = 1;
  let node: Element | null = element;
  while (node && node !== scene.parentElement) {
    opacity *= Number(getComputedStyle(node).opacity);
    node = node.parentElement;
  }
  return opacity;
}

function visibleBox(element: HTMLElement, scene: HTMLElement) {
  let box = clipBox(element);
  let node = element.parentElement;
  while (node && node !== scene.parentElement) {
    const parent = clipBox(node);
    const left = Math.max(box.left, parent.left);
    const top = Math.max(box.top, parent.top);
    const right = Math.min(box.right, parent.right);
    const bottom = Math.min(box.bottom, parent.bottom);
    box = new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
    node = node.parentElement;
  }
  return box;
}

function paintVectors(context: CanvasRenderingContext2D, scene: HTMLDivElement, bounds: DOMRect, scaleX: number, scaleY: number, selector: string, root: ParentNode = scene) {
  root.querySelectorAll<SVGSVGElement>(selector).forEach((svg) => {
    const opacity = stackedOpacity(svg, scene);
    const matrix = svg.getScreenCTM();
    if (opacity < 0.02 || !matrix) return;
    context.save();
    context.setTransform(matrix.a * scaleX, matrix.b * scaleY, matrix.c * scaleX, matrix.d * scaleY, (matrix.e - bounds.left) * scaleX, (matrix.f - bounds.top) * scaleY);
    const glow = Number(svg.dataset.glow || 0);
    if (glow > 0.04) {
      context.shadowColor = `rgba(73, 214, 222, ${(0.35 + glow * 0.6).toFixed(3)})`;
      context.shadowBlur = 6 + glow * 26;
    }
    svg.querySelectorAll<SVGGeometryElement>("path, circle, rect").forEach((shape) => {
      const style = getComputedStyle(shape);
      const shapeOpacity = Number(style.opacity);
      if (!shapeOpacity || style.display === "none") return;
      context.globalAlpha = opacity * shapeOpacity;
      const cap = style.strokeLinecap;
      context.lineCap = cap === "round" || cap === "square" || cap === "butt" ? cap : "butt";
      context.lineJoin = style.strokeLinejoin === "round" || style.strokeLinejoin === "bevel" ? style.strokeLinejoin : "miter";
      const dash = shape.getAttribute("stroke-dasharray");
      context.setLineDash(dash && dash !== "none" ? dash.split(/[\s,]+/).map(Number) : []);
      context.lineDashOffset = Number(shape.getAttribute("stroke-dashoffset") || 0);
      context.strokeStyle = style.stroke;
      context.fillStyle = style.fill;
      const width = Number.parseFloat(shape.getAttribute("stroke-width") || style.strokeWidth) || 1;
      context.lineWidth = width;
      if (shape instanceof SVGPathElement) {
        const path = new Path2D(shape.getAttribute("d") || "");
        if (style.fill !== "none") context.fill(path);
        if (style.stroke !== "none") context.stroke(path);
      } else if (shape instanceof SVGRectElement) {
        const x = shape.x.baseVal.value;
        const y = shape.y.baseVal.value;
        const rectWidth = shape.width.baseVal.value;
        const rectHeight = shape.height.baseVal.value;
        if (style.fill !== "none") context.fillRect(x, y, rectWidth, rectHeight);
        if (style.stroke !== "none") context.strokeRect(x, y, rectWidth, rectHeight);
      } else if (shape instanceof SVGCircleElement) {
        context.beginPath();
        context.arc(shape.cx.baseVal.value, shape.cy.baseVal.value, shape.r.baseVal.value, 0, Math.PI * 2);
        if (style.fill !== "none") context.fill();
        if (style.stroke !== "none") context.stroke();
      }
    });
    context.restore();
  });
}

function clipBox(element: HTMLElement) {
  const box = element.getBoundingClientRect();
  const clip = getComputedStyle(element).clipPath;
  const match = /inset\(([^)]+)\)/.exec(clip);
  if (!match) return box;
  const parts = match[1].trim().split(/\s+/);
  const [top, right, bottom, left] = parts.length === 4 ? parts : parts.length === 2 ? [parts[0], parts[1], parts[0], parts[1]] : [parts[0], parts[0], parts[0], parts[0]];
  const length = (token: string, size: number) => (token.endsWith("%") ? (size * Number.parseFloat(token)) / 100 : Number.parseFloat(token));
  const insetTop = length(top, box.height);
  const insetRight = length(right, box.width);
  const insetBottom = length(bottom, box.height);
  const insetLeft = length(left, box.width);
  return new DOMRect(box.left + insetLeft, box.top + insetTop, box.width - insetLeft - insetRight, box.height - insetTop - insetBottom);
}

function coverFrame(media: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement, box: DOMRect) {
  const width = media instanceof HTMLVideoElement ? media.videoWidth : media instanceof HTMLImageElement ? media.naturalWidth : media.width;
  const height = media instanceof HTMLVideoElement ? media.videoHeight : media instanceof HTMLImageElement ? media.naturalHeight : media.height;
  if (!width || !height) return null;
  const scale = Math.max(box.width / width, box.height / height);
  const drawnWidth = width * scale;
  const drawnHeight = height * scale;
  const position = getComputedStyle(media).objectPosition.split(" ");
  const horizontal = position[0]?.endsWith("%") ? Number.parseFloat(position[0]) / 100 : 0.5;
  const vertical = position[1]?.endsWith("%") ? Number.parseFloat(position[1]) / 100 : 0.5;
  return {
    x: box.left + (box.width - drawnWidth) * horizontal,
    y: box.top + (box.height - drawnHeight) * vertical,
    width: drawnWidth,
    height: drawnHeight,
  };
}

function flicker(time: number, at: number) {
  const delta = time - at;
  if (delta < 0) return 0;
  if (delta < 0.03) return 0.12;
  if (delta < 0.055) return 1;
  if (delta < 0.08) return 0.22;
  if (delta < 0.11) return 0.9;
  return 1;
}

function sweep(time: number, start: number, duration: number) {
  return clamp01((time - start) / duration);
}

const BANDS = 9;

function assemble(time: number, at: number) {
  const linear = sweep(time, at, ARRIVE);
  return linear * linear * (3 - 2 * linear);
}

function bandMask(progress: number, index: number) {
  const stops: string[] = [];
  for (let band = 0; band < BANDS; band += 1) {
    const top = (band / BANDS) * 100;
    const span = 100 / BANDS;
    const order = ((band * 5 + index * 3) % BANDS) / BANDS;
    const local = clamp01((progress - order * 0.48) / 0.52);
    const eased = local * local * (3 - 2 * local);
    const mid = top + span * 0.5;
    const half = span * 0.5 * eased;
    stops.push(`transparent ${top.toFixed(2)}%`);
    stops.push(`transparent ${(mid - half).toFixed(2)}%`);
    stops.push(`#000 ${(mid - half).toFixed(2)}%`);
    stops.push(`#000 ${(mid + half).toFixed(2)}%`);
    stops.push(`transparent ${(mid + half).toFixed(2)}%`);
    stops.push(`transparent ${(top + span).toFixed(2)}%`);
  }
  return `linear-gradient(to bottom, ${stops.join(",")})`;
}

function applyMask(node: HTMLElement, mask: string) {
  node.style.maskImage = mask;
  node.style.setProperty("-webkit-mask-image", mask);
}

function VideoStack({ playing }: { playing: boolean }) {
  const [shown, setShown] = useState(0);
  const nodes = useRef<Array<HTMLElement | null>>([]);
  const clips = useRef<Array<HTMLElement | null>>([]);
  const fissures = useRef<Array<HTMLElement | null>>([]);
  useEffect(() => bindPlayback((time) => {
    let count = 0;
    while (count < WINDOWS.length && time >= WINDOWS[count].at) count += 1;
    setShown((current) => (current === count ? current : count));
    for (let index = 0; index < count; index += 1) {
      const node = nodes.current[index];
      if (!node) continue;
      const item = WINDOWS[index];
      const opened = assemble(time, item.at);
      const frame = node.querySelector<HTMLElement>(".pv-frame-svg");
      if (frame) {
        const open = Math.max(0, (opened - 0.74) / 0.26);
        const profile = FRAME_PULSE[item.id] ?? { every: 1, size: 0.028, glow: false };
        const hit = open > 0.2 ? beatPulse(time, profile.every) : 0;
        const bloom = 1 + hit * (profile.glow ? 3.4 : 1.6);
        frame.style.opacity = String(open);
        frame.dataset.glow = hit.toFixed(3);
        frame.style.transform = `scale(${(1 + hit * profile.size).toFixed(3)})`;
        frame.style.filter = profile.glow
          ? `drop-shadow(0 0 ${(2.4 * bloom).toFixed(2)}vh rgba(73, 214, 222, ${(0.62 + hit * 0.38).toFixed(2)})) drop-shadow(0 0 ${(3.6 * bloom).toFixed(2)}vh rgba(244, 244, 240, ${(0.28 + hit * 0.72).toFixed(2)})) drop-shadow(0 0 ${(1.8 * bloom).toFixed(2)}vh rgba(199, 126, 95, ${(0.22 + hit * 0.5).toFixed(2)}))`
          : `drop-shadow(0 0 ${(1.8 * bloom).toFixed(2)}vh rgba(73, 214, 222, ${(0.48 + hit * 0.4).toFixed(2)})) drop-shadow(0 0 ${(2.4 * bloom).toFixed(2)}vh rgba(244, 244, 240, ${(0.1 + hit * 0.42).toFixed(2)}))`;
        const beat = frame.querySelector<SVGGElement>(".pv-frame-beat");
        if (beat) beat.style.opacity = hit.toFixed(3);
      }
      const fissure = fissures.current[index];
      if (fissure) {
        const grow = clamp01(opened / 0.14);
        const fade = 1 - clamp01((opened - 0.22) / 0.42);
        fissure.style.opacity = String(grow * fade);
        fissure.style.transform = `scaleX(${grow.toFixed(3)})`;
      }
      const clip = clips.current[index];
      if (!clip) continue;
      const mask = opened > 0.985 ? "none" : bandMask(opened, index);
      applyMask(clip, mask);
      clip.dataset.locked = opened > 0.9 ? "1" : "0";
      const media = clip.querySelector<HTMLElement>("video, img");
      if (!media) continue;
      const tearing = opened < 0.72 && Math.sin(time * 62 + index * 2.4) > 0.15;
      const slide = (1 - opened) * (index % 2 === 0 ? 1 : -1);
      const kick = tearing ? (Math.sin(time * 130 + index) > 0 ? 1 : -1) : 0;
      const x = clip.clientWidth * (slide * 0.12 + kick * 0.045);
      const y = tearing ? Math.sin(time * 90 + index) * clip.clientHeight * 0.03 : 0;
      media.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${item.crop})`;
    }
  }), []);
  return (
    <>
      {WINDOWS.map((item, index) => {
        if (index >= shown) return null;
        const opened = assemble(liveTime.current, item.at);
        const mask = opened > 0.985 ? "none" : bandMask(opened, index);
        const grow = clamp01(opened / 0.14);
        const fade = 1 - clamp01((opened - 0.22) / 0.42);
        return (
          <figure
            key={item.id}
            ref={(node) => { nodes.current[index] = node; }}
            className="pv-window"
            style={{ left: item.x, top: item.y, width: item.w, aspectRatio: item.aspect, zIndex: item.z }}
          >
            <div
              className="pv-footage"
              ref={(node) => { clips.current[index] = node; }}
              data-locked={opened > 0.9 ? "1" : "0"}
              style={{ maskImage: mask, WebkitMaskImage: mask }}
            >
              {item.source.kind === "video" ? (
                <ClipVideo src={item.source.src} start={item.source.start} at={item.at} rate={item.source.rate} position={item.source.position} crop={item.crop} playing={playing} />
              ) : (
                <img src={item.source.src} alt="" style={{ objectPosition: item.source.position, transformOrigin: item.source.position, transform: `scale(${item.crop})` }} />
              )}
            </div>
            <div className="pv-fissure" ref={(node) => { fissures.current[index] = node; }} style={{ opacity: grow * fade, transform: `scaleX(${grow})` }} />
            <ClipFrame id={item.frame} open={Math.max(0, (opened - 0.74) / 0.26)} />
          </figure>
        );
      })}
    </>
  );
}

function Intro() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const apply = (time: number) => applyIntro(root.current, time);
    apply(liveTime.current);
    return bindPlayback(apply);
  }, []);
  return (
    <div ref={root} className="pv-intro">
      <div className="pv-lockup">
        <span className="pv-charge pv-charge-b" />
        <p className="pv-echo">PHYSARUM</p>
        <h1 className="pv-name">
          {"PHYSARUM".split("").map((letter, index) => (
            <span key={`${letter}-${index}`}>{letter}</span>
          ))}
        </h1>
        <p className="pv-species pv-species-echo">POLYCEPHALUM</p>
        <p className="pv-species">POLYCEPHALUM</p>
      </div>
      <div className="pv-sentences">
        <WordLine start={SENTENCE_A} step={SENTENCE_STEP} className="pv-line pv-line-a" rows={[...BEHAVIOR_ROWS]} />
      </div>
    </div>
  );
}

function applyIntro(root: HTMLDivElement | null, time: number) {
  if (!root) return;
  const titleLeave = sweep(time, TITLE_EXIT, 0.5);
  const sentenceLeave = sweep(time, TITLE_EXIT - 0.45, 0.46);
  const hidden = time >= TITLE_EXIT + 0.7;
  root.style.visibility = hidden ? "hidden" : "";
  root.style.transform = "";
  if (hidden) return;
  const reveal = sweep(time, TITLE_REVEAL, 1.2);
  const ease = reveal * reveal * (3 - 2 * reveal);
  const scale = 0.92 + ease * 0.08;
  const charge = sweep(time, TITLE_REVEAL, 0.9);
  const chargeFade = ease * (1 - sweep(time, TITLE_REVEAL + 1.1, 0.6));
  const speciesOn = sweep(time, TITLE_REVEAL + 0.4, 0.85);
  const lockup = root.querySelector<HTMLElement>(".pv-lockup");
  if (lockup) {
    const slit = 1 - ease;
    lockup.style.transform = `translate3d(${-titleLeave * 70}vw, 0, 0) scale(${scale})`;
    lockup.style.opacity = String((1 - titleLeave) * ease);
    lockup.style.clipPath = `inset(${(18 + slit * 10).toFixed(2)}% ${(slit * 48).toFixed(2)}% ${(28 + slit * 22).toFixed(2)}% 0)`;
  }
  const sentences = root.querySelector<HTMLElement>(".pv-sentences");
  if (sentences) {
    sentences.style.transform = `translate(-50%, -50%) translate3d(${-sentenceLeave * 110}vw, 0, 0)`;
    sentences.style.opacity = String(time < SENTENCE_A ? 0 : 1 - sentenceLeave);
  }
  const chargeBar = root.querySelector<HTMLElement>(".pv-charge-b");
  if (chargeBar) {
    chargeBar.style.top = `${46 - charge * 8}%`;
    chargeBar.style.width = `${charge * 34}%`;
    chargeBar.style.opacity = String(chargeFade * 0.7);
  }
  const echoLine = root.querySelector<HTMLElement>(".pv-echo");
  if (echoLine) echoLine.style.opacity = "1";
  const name = root.querySelector<HTMLElement>(".pv-name");
  if (name) name.style.letterSpacing = `${0.1 - ease * 0.04}em`;
  const speciesEcho = root.querySelector<HTMLElement>(".pv-species-echo");
  if (speciesEcho) speciesEcho.style.opacity = String(speciesOn);
  const species = root.querySelector<HTMLElement>(".pv-species:not(.pv-species-echo)");
  if (species) {
    species.style.opacity = String(speciesOn * flicker(time, 0.48));
    species.style.clipPath = `inset(0 ${(1 - speciesOn) * 100}% 0 0)`;
  }
  root.querySelectorAll<HTMLElement>(".pv-line").forEach((line) => {
    const first = line.querySelector<HTMLElement>(".pv-sweep");
    const start = first ? Number(first.dataset.start) : 0;
    line.style.display = time < start ? "none" : "";
  });
  root.querySelectorAll<HTMLElement>(".pv-sweep").forEach((span) => {
    const reveal = sweep(time, Number(span.dataset.start), 0.14);
    const mask = sweepMask(reveal);
    const lead = Math.min(100, reveal * 100);
    const sweeping = reveal > 0.001 && reveal < 0.995;
    span.style.maskImage = mask;
    span.style.setProperty("-webkit-mask-image", mask);
    span.style.color = sweeping ? "transparent" : "#ffffff";
    span.style.backgroundImage = sweeping ? `linear-gradient(90deg, rgba(255,255,255,0.72) 0%, rgba(255,255,255,0.82) ${Math.max(0, lead - 20)}%, #ffffff ${Math.max(0, lead - 7)}%, rgba(126,158,156,0.72) ${lead}%, transparent ${lead + 0.8}%)` : "";
    span.style.backgroundClip = sweeping ? "text" : "";
    span.style.setProperty("-webkit-background-clip", sweeping ? "text" : "");
    span.style.textShadow = reveal >= 0.995 ? "0 0 14px rgba(255,255,255,0.34)" : "";
  });
}

type SavePickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName?: string;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<FileSystemFileHandle>;
};

function requestSaveFile(name: string, accept: Record<string, string[]>): Promise<FileSystemFileHandle | null> {
  const options = {
    suggestedName: name,
    types: [{ description: "Video", accept }],
  };
  const views: SavePickerWindow[] = [window];
  if (window.top && window.top !== window) views.push(window.top);
  for (const view of views) {
    const openPicker = view.showSaveFilePicker;
    if (typeof openPicker !== "function") continue;
    try {
      return openPicker.call(view, options);
    } catch {
      continue;
    }
  }
  return Promise.resolve(null);
}

type ScoreBuffer = { channels: Float32Array[]; sourceRate: number; rate: number };

async function loadScore(): Promise<ScoreBuffer | null> {
  if (typeof AudioEncoder === "undefined") return null;
  try {
    const response = await fetch(SCORE);
    if (!response.ok) return null;
    const context = new AudioContext();
    const decoded = await context.decodeAudioData(await response.arrayBuffer());
    await context.close();
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index).slice());
    const sourceRate = decoded.sampleRate;
    const config = (sampleRate: number) => ({
      codec: "mp4a.40.2",
      numberOfChannels: channels.length,
      sampleRate,
      bitrate: 192_000,
    });
    const native = await AudioEncoder.isConfigSupported(config(sourceRate));
    const rate = native.supported ? sourceRate : 48_000;
    const chosen = rate === sourceRate ? native : await AudioEncoder.isConfigSupported(config(rate));
    if (!chosen.supported) return null;
    return { channels, sourceRate, rate };
  } catch {
    return null;
  }
}

function readSample(channel: Float32Array, rate: number, songSeconds: number) {
  if (songSeconds < 0) return 0;
  const index = songSeconds * rate;
  const left = Math.floor(index);
  if (left < 0 || left >= channel.length) return 0;
  const right = channel[Math.min(channel.length - 1, left + 1)];
  const mix = index - left;
  return channel[left] * (1 - mix) + right * mix;
}

function songSample(channel: Float32Array, rate: number, songSeconds: number) {
  const local = songSeconds - OPENING_NOTE_AT;
  if (local < OPENING_NOTE_SPAN) return readSample(channel, rate, OPENING_NOTE + Math.max(0, local));
  const handoff = OPENING_NOTE_AT + OPENING_NOTE_SPAN + 0.04;
  if (songSeconds < handoff) return 0;
  return readSample(channel, rate, songSeconds - SCORE_DELAY);
}

async function postClipboard(blob: Blob) {
  const response = await fetch("/lab/physarum-video/copy", {
    method: "POST",
    headers: { "content-type": "video/mp4" },
    body: blob,
  });
  if (!response.ok) throw new Error("The video could not be copied.");
}

async function writeRecording(handle: FileSystemFileHandle, blob: Blob) {
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
}

function saveRecording(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  const host = window.top?.document.body ?? document.body;
  host.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function sweepMask(amount: number) {
  const edge = amount * 124;
  const solid = Math.max(0, edge - 16);
  return `linear-gradient(90deg, #000 0%, #000 ${solid}%, transparent ${Math.min(124, edge)}%)`;
}

function WordLine({ start, step, className, rows }: { start: number; step: number; className: string; rows: string[] }) {
  let seen = 0;
  return (
    <p className={className} style={{ display: "none" }}>
      {rows.map((row) => {
        const words = row.split(/\s+/).filter(Boolean);
        const offset = seen;
        seen += words.length;
        return (
          <span key={row} className="pv-word-row">
            {words.map((word, index) => {
              const plain = word.replace(/[^a-z]/gi, "").toLowerCase();
              const strong = plain === "slime" || plain === "mold";
              return (
                <span key={`${word}-${index}`} className={strong ? "pv-sweep pv-strong" : "pv-sweep"} data-start={start + (offset + index) * step}>{word}</span>
              );
            })}
          </span>
        );
      })}
    </p>
  );
}

let clipsHeld = false;

function ClipVideo({ src, start, at, rate, position, crop, playing }: { src: string; start: number; at: number; rate: number; position: string; crop: number; playing: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video || clipsHeld) return;
    video.playbackRate = rate;
    const seek = () => {
      if (clipsHeld) return;
      video.currentTime = start;
    };
    if (video.readyState >= 1) seek();
    else video.addEventListener("loadedmetadata", seek, { once: true });
  }, [rate, start]);
  useEffect(() => {
    const video = ref.current;
    if (!video || clipsHeld) return;
    if (playing) void video.play().catch(() => undefined);
    else video.pause();
  }, [playing]);
  return <video ref={ref} src={src} muted loop playsInline data-start={start} data-at={at} data-rate={rate} data-crop={crop} style={{ objectPosition: position, transformOrigin: position, transform: `scale(${crop})` }} />;
}
