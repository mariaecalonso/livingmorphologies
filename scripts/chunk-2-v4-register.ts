/**
 * Replaces only the chunk-2 object in chunks.json.
 * Reads the file again on every call. Does not write any other chunk.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = join(process.cwd(), "data", "interpretation", "lab", "chunks.json");
const backup = join(process.cwd(), "data", "interpretation", "lab", "chunks.backup-before-chunk-2-v4.json");

export function ensureChunkBackup() {
  if (!existsSync(backup)) copyFileSync(file, backup);
}

function spanOfChunk(raw: string, id: string) {
  const marker = `"id": "${id}"`;
  const at = raw.indexOf(marker);
  if (at < 0) throw new Error(`${id} is not in chunks.json`);
  let start = at;
  while (start > 0 && raw[start] !== "{") start -= 1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i += 1) {
    const char = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") {
      inString = true;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return { start, end: i + 1 };
    }
  }
  throw new Error(`Could not find the end of ${id}`);
}

function stringifyChunk(value: unknown, crlf: boolean) {
  const lines = JSON.stringify(value, null, 2).split("\n");
  const newline = crlf ? "\r\n" : "\n";
  return lines.map((line, index) => (index === 0 ? line : `    ${line}`)).join(newline);
}

export function updateChunk2(build: (current: Record<string, unknown>) => Record<string, unknown>) {
  const raw = readFileSync(file, "utf8");
  const crlf = raw.includes("\r\n");
  const data = JSON.parse(raw) as { chunks: Record<string, unknown>[] };
  const index = data.chunks.findIndex((chunk) => chunk.id === "chunk-2");
  if (index < 0) throw new Error("chunk-2 is missing from chunks.json");
  const next = build(data.chunks[index]);
  if (next.id !== "chunk-2") throw new Error("refusing to write a record that is not chunk-2");
  const { start, end } = spanOfChunk(raw, "chunk-2");
  const previous = JSON.parse(raw.slice(start, end)) as { id?: string };
  if (previous.id !== "chunk-2") throw new Error("the located span is not chunk-2");
  const inserted = stringifyChunk(next, crlf);
  const updated = raw.slice(0, start) + inserted + raw.slice(end);
  if (updated.slice(0, start) !== raw.slice(0, start) || updated.slice(start + inserted.length) !== raw.slice(end)) {
    throw new Error("chunk-2 edit would change bytes outside that record");
  }
  const check = JSON.parse(updated) as { chunks: { id: string }[] };
  const before = data.chunks.map((chunk) => String(chunk.id)).join("|");
  const after = check.chunks.map((chunk) => chunk.id).join("|");
  if (before !== after) throw new Error("the chunk list changed");
  writeFileSync(file, updated);
}

export function chunk2Boundary() {
  const data = JSON.parse(readFileSync(file, "utf8")) as {
    chunks: { id: string; stages?: { id: string; boundary?: unknown }[] }[];
  };
  const chunk = data.chunks.find((item) => item.id === "chunk-1");
  const stage = chunk?.stages?.find((item) => item.boundary && typeof item.boundary === "object");
  return stage?.boundary ?? null;
}
