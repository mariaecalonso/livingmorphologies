import { NextResponse } from "next/server";
import { FINAL_SHELL_CONTRACT } from "@/lib/enclosure/final-display-shell";
import {
  ensureLocalFinalPart,
  FINAL_PART_NAMES,
  readFinalDisplayShellBinary,
  readFinalMeta,
  warmLocalFinalParts,
  writeFinalDisplayShellFromForm,
} from "@/lib/enclosure/final-display-shell-server";
import { readFileSync } from "node:fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Keep gzip bytes in process memory — avoids OneDrive re-reads. Cleared on POST. */
const partRam = new Map<string, { bytes: Buffer; gzip: boolean; mtime: number }>();

function clearPartRam() {
  partRam.clear();
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const part = url.searchParams.get("part");
  if (part) {
    const allowed = new Set<string>(FINAL_PART_NAMES);
    if (!allowed.has(part)) {
      return NextResponse.json({ error: "Unknown part." }, { status: 400 });
    }
    const ensured = ensureLocalFinalPart(part);
    if (!ensured) {
      return NextResponse.json({ error: "Part missing." }, { status: 404 });
    }
    let hit = partRam.get(part);
    const { statSync } = await import("node:fs");
    const mtime = statSync(ensured.file).mtimeMs;
    if (!hit || hit.mtime !== mtime || hit.gzip !== ensured.gzip) {
      hit = { bytes: readFileSync(ensured.file), gzip: ensured.gzip, mtime };
      partRam.set(part, hit);
    }
    /**
     * Never set Content-Encoding — let the browser fetch raw gzip bytes and
     * decompress in JS. Auto Content-Encoding made large part downloads hang.
     */
    const headers: Record<string, string> = {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "private, max-age=3600",
      "Content-Length": String(hit.bytes.byteLength),
      "X-LM-Shell-Gzip": hit.gzip ? "1" : "0",
    };
    return new NextResponse(new Uint8Array(hit.bytes), { status: 200, headers });
  }

  const meta = readFinalMeta();
  if (!meta) {
    return NextResponse.json({ error: "No finished enclosure shell saved yet." }, { status: 404 });
  }
  if (meta.contract !== FINAL_SHELL_CONTRACT) {
    return NextResponse.json({ error: "Saved shell is stale." }, { status: 404 });
  }
  void warmLocalFinalParts();
  return NextResponse.json({
    ok: true,
    meta,
    parts: [...FINAL_PART_NAMES],
  });
}

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    await writeFinalDisplayShellFromForm(form);
    clearPartRam();
    return NextResponse.json({ ok: true });
  } catch (reason) {
    return NextResponse.json(
      { error: reason instanceof Error ? reason.message : "Could not save finished enclosure." },
      { status: 500 },
    );
  }
}

/** Kept for local scripts / verification. */
export function __readFinalForTest() {
  return readFinalDisplayShellBinary();
}
