import { createReadStream } from "fs";
import { stat } from "fs/promises";
import path from "path";
import { Readable } from "stream";

export const runtime = "nodejs";

const CLIPS: Record<string, { file: string; type: string }> = {
  project: { file: "project.mp4", type: "video/mp4" },
  recorda: { file: "record-a.mp4", type: "video/mp4" },
  recordb: { file: "record-b.mp4", type: "video/mp4" },
  recordc: { file: "record-c.mp4", type: "video/mp4" },
  network: { file: "network.gif", type: "image/gif" },
  front: { file: "front.gif", type: "image/gif" },
  recording: { file: "recording-190909.mp4", type: "video/mp4" },
  score: { file: "score.mp3", type: "audio/mpeg" },
  /** Only the film stretch (file 1.7s–24.3s), not the full commercial track. */
  "score-used": { file: "score-used.mp3", type: "audio/mpeg" },
};

export async function GET(request: Request) {
  const url = new URL(request.url);
  const clip = url.searchParams.get("clip");
  const entry = clip ? CLIPS[clip] : undefined;
  if (!entry) return new Response(null, { status: 404 });
  const file = path.join(process.cwd(), "app", "lab", "physarum-video", "clips", entry.file);
  let size = 0;
  try {
    size = (await stat(file)).size;
  } catch {
    return new Response(null, { status: 404 });
  }
  const asDownload = url.searchParams.has("download") || clip === "score-used";
  const downloadName = clip === "score-used" ? "physarum-video-score-used.mp3" : entry.file;
  const range = request.headers.get("range");
  if (!range || !range.startsWith("bytes=")) {
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
      headers: {
        "content-type": entry.type,
        "content-length": String(size),
        "accept-ranges": "bytes",
        "cache-control": asDownload ? "no-store" : "public, max-age=3600",
        ...(asDownload
          ? { "content-disposition": `attachment; filename="${downloadName}"` }
          : {}),
      },
    });
  }
  const [startText, endText] = range.replace("bytes=", "").split("-");
  const start = Number(startText);
  const end = endText ? Number(endText) : size - 1;
  if (!Number.isFinite(start) || start < 0 || start >= size || end < start || end >= size) {
    return new Response(null, { status: 416 });
  }
  return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, {
    status: 206,
    headers: {
      "content-type": entry.type,
      "content-length": String(end - start + 1),
      "content-range": `bytes ${start}-${end}/${size}`,
      "accept-ranges": "bytes",
      "cache-control": "public, max-age=3600",
    },
  });
}
