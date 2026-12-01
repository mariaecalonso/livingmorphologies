import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";

export type ByteRange = { start: number; end: number };

/** One byte range, inclusive, as a native video element sends it. */
export function parseByteRange(header: string | null, size: number): ByteRange | null | "unsatisfiable" {
  if (header == null || header.trim() === "") return null;
  const headerValue = header.trim();
  if (!headerValue.toLowerCase().startsWith("bytes=")) return "unsatisfiable";
  const body = headerValue.slice("bytes=".length).split(",")[0]?.trim() ?? "";
  const match = /^(\d*)-(\d*)$/.exec(body);
  if (!match || size <= 0) return "unsatisfiable";
  const startText = match[1] ?? "";
  const endText = match[2] ?? "";
  if (startText === "" && endText === "") return "unsatisfiable";
  if (startText === "") {
    const suffix = Number(endText);
    if (!Number.isInteger(suffix) || suffix <= 0) return "unsatisfiable";
    const length = Math.min(suffix, size);
    return { start: size - length, end: size - 1 };
  }
  const start = Number(startText);
  const end = endText === "" ? size - 1 : Number(endText);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

export function mediaFileResponse(filePath: string, mime: string, rangeHeader: string | null) {
  const size = statSync(filePath).size;
  const range = parseByteRange(rangeHeader, size);
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "Content-Type": mime,
    "X-Content-Type-Options": "nosniff",
  });
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  headers.set("Content-Length", String(end - start + 1));
  if (range) headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  const node = createReadStream(filePath, { start, end });
  return new Response(Readable.toWeb(node) as ReadableStream<Uint8Array>, {
    status: range ? 206 : 200,
    headers,
  });
}
