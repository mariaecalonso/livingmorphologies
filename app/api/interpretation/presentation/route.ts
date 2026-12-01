import { createReadStream, readFileSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
const MANIFEST = path.join(process.cwd(), "data", "interpretation", "presentation", "a07-consolidation.json");

type Manifest = {
  floor: { id: string; file: string };
  parts: { id: string; files: string[]; wrapFiles?: string[] }[];
  junction?: { file: string; files?: string[] };
};

function readManifest(): Manifest {
  return JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
}

const ALTERNATES = new Set([
  ...[1, 2, 3, 4].map((number) => `data/interpretation/reformed/zone-z20-z22-z25-z27/base/component-0${number}.obj`),
  ...[1, 2, 3, 4].map((number) => `data/interpretation/reformed/public-lobby/B/component-0${number}.obj`),
]);

function allowedFile(manifest: Manifest, file: string) {
  if (file === manifest.floor.file || file === manifest.junction?.file || manifest.junction?.files?.includes(file) || ALTERNATES.has(file)) return true;
  return manifest.parts.some((part) => part.files.includes(file) || part.wrapFiles?.includes(file));
}

function pack(positions: Float32Array, indices: Uint32Array) {
  const out = Buffer.alloc(8 + positions.byteLength + indices.byteLength);
  out.writeUInt32LE(positions.length / 3, 0);
  out.writeUInt32LE(indices.length, 4);
  Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).copy(out, 8);
  Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).copy(out, 8 + positions.byteLength);
  return out;
}

function meshFromJson(file: string) {
  const body = JSON.parse(readFileSync(file, "utf8")) as { positions: string; indices: string };
  const positions = Buffer.from(body.positions, "base64");
  const indices = Buffer.from(body.indices, "base64");
  return pack(
    new Float32Array(positions.buffer, positions.byteOffset, positions.byteLength / 4),
    new Uint32Array(indices.buffer, indices.byteOffset, indices.byteLength / 4),
  );
}

function meshFromObj(file: string) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("v ")) {
      const part = line.split(/\s+/);
      positions.push(Number(part[1]), Number(part[2]), Number(part[3]));
    } else if (line.startsWith("f ")) {
      const part = line.trim().split(/\s+/);
      const corner = (token: string) => Number(token.split("/")[0]) - 1;
      indices.push(corner(part[1]), corner(part[2]), corner(part[3]));
    }
  }
  return pack(Float32Array.from(positions), Uint32Array.from(indices));
}

const cache = new Map<string, Buffer>();
/** Larger bins are streamed from disk. Caching them, then copying into a Uint8Array, exhausts the process. */
const MAX_CACHED_BYTES = 64 * 1024 * 1024;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const file = url.searchParams.get("file");
  if (!file) return NextResponse.json(readManifest(), { headers });
  const manifest = readManifest();
  if (!allowedFile(manifest, file) || file.includes("..")) {
    return NextResponse.json({ error: "That file is not in the presentation manifest." }, { status: 404, headers });
  }
  const absolute = path.resolve(process.cwd(), file);
  const root = path.resolve(process.cwd(), "data", "interpretation");
  const relative = path.relative(root, absolute);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return NextResponse.json({ error: "That file is outside the presentation sources." }, { status: 404, headers });
  }
  if (absolute.endsWith(".bin")) {
    const size = statSync(absolute).size;
    if (size > MAX_CACHED_BYTES) {
      const stream = Readable.toWeb(createReadStream(absolute)) as ReadableStream;
      return new NextResponse(stream, {
        headers: {
          ...headers,
          "Content-Type": "application/octet-stream",
          "Content-Length": String(size),
        },
      });
    }
  }
  let packed = cache.get(absolute);
  if (!packed) {
    packed = absolute.endsWith(".bin")
      ? readFileSync(absolute)
      : absolute.endsWith(".json") ? meshFromJson(absolute) : meshFromObj(absolute);
    if (packed.byteLength <= MAX_CACHED_BYTES) cache.set(absolute, packed);
  }
  return new NextResponse(new Uint8Array(packed), {
    headers: { ...headers, "Content-Type": "application/octet-stream", "Content-Length": String(packed.byteLength) },
  });
}
