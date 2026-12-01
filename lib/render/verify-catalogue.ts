import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  IMAGE_BYTE_LIMIT,
  VIDEO_BYTE_LIMIT,
  assertMediaSize,
  associateModelRevision,
  catalogueIsWritable,
  clearModelRevision,
  deleteRender,
  detectMedia,
  importMedia,
  readCatalogue,
  reorderCategory,
  resolveMediaFile,
  updateRender,
  type CataloguePaths,
} from "@/lib/render/catalogue";
import { mediaFileResponse, parseByteRange } from "@/lib/render/media-response";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGf/9k=", "base64");

function tempPaths() {
  const root = mkdtempSync(path.join(os.tmpdir(), "render-catalogue-"));
  const paths: CataloguePaths = {
    catalogueFile: path.join(root, "catalogue.json"),
    mediaDir: path.join(root, "media"),
  };
  return { root, paths };
}

function box(type: string, payload: Buffer) {
  const out = Buffer.alloc(8 + payload.length);
  out.writeUInt32BE(out.length, 0);
  out.write(type, 4, 4, "ascii");
  payload.copy(out, 8);
  return out;
}

function mp4(brand = "isom") {
  return box("ftyp", Buffer.concat([Buffer.from(brand), Buffer.from([0, 0, 0, 1]), Buffer.from("mp41")]));
}

function webp() {
  const body = Buffer.from("WEBPVP8 ");
  const out = Buffer.alloc(12 + body.length);
  out.write("RIFF", 0, 4, "ascii");
  out.writeUInt32LE(body.length + 4, 4);
  body.copy(out, 8);
  return out;
}

function webm() {
  return Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
}

async function main() {
  assert.equal(detectMedia(PNG).mime, "image/png");
  assert.equal(detectMedia(JPEG).mime, "image/jpeg");
  assert.equal(detectMedia(webp()).extension, "webp");
  assert.equal(detectMedia(webm()).mime, "video/webm");
  assert.equal(detectMedia(mp4()).mime, "video/mp4");
  assert.throws(() => detectMedia(mp4("qt  ")), /QuickTime/);
  assert.throws(() => detectMedia(Buffer.from("<html></html>!!")), /JPEG, PNG, WebP, MP4, or WebM/);
  assert.throws(() => assertMediaSize("image", IMAGE_BYTE_LIMIT + 1), /8 MB/);
  assert.throws(() => assertMediaSize("video", VIDEO_BYTE_LIMIT + 1), /45 MB/);
  assert.doesNotThrow(() => detectMedia(mp4()));

  const oversized = Buffer.concat([mp4(), Buffer.alloc(VIDEO_BYTE_LIMIT)]);
  const { root, paths } = tempPaths();
  try {
    await assert.rejects(importMedia({ bytes: oversized, title: "Too large", category: "exterior" }, paths), /45 MB/);
    assert.equal(existsSync(paths.catalogueFile), false);

    const blocked = path.join(root, "blocked");
    writeFileSync(blocked, "x");
    assert.equal(catalogueIsWritable({ catalogueFile: paths.catalogueFile, mediaDir: path.join(blocked, "media") }, process.env), false);
    const absent = path.join(root, "absent");
    assert.equal(catalogueIsWritable({ catalogueFile: path.join(absent, "catalogue.json"), mediaDir: path.join(absent, "media") }, { ...process.env, VERCEL: "1" }), false);
    assert.equal(existsSync(absent), false);

    assert.throws(() => resolveMediaFile(paths.mediaDir, "../catalogue.json"), /not valid/);
    assert.throws(() => resolveMediaFile(paths.mediaDir, "R01.exe"), /not valid/);
    const safe = resolveMediaFile(paths.mediaDir, "R01.png");
    assert.equal(path.basename(safe), "R01.png");
    assert.equal(path.dirname(path.resolve(safe)), path.resolve(paths.mediaDir));

    const created = await importMedia({
      bytes: PNG,
      title: "North court",
      category: "exterior",
      description: "Morning",
      groupId: "court",
      geometry: JPEG,
    }, paths);
    assert.equal(created.created, true);
    assert.equal(created.record.id, "R01");
    assert.equal(created.record.media.file, "R01.png");
    assert.equal(created.record.geometryImage?.file, "R01-geometry.jpg");
    assert.equal(created.record.program, null);
    assert.equal(created.record.sourceFinalModelRevisionId, null);
    assert.equal(readFileSync(path.join(paths.mediaDir, "R01.png")).equals(PNG), true);

    await assert.rejects(importMedia({ bytes: PNG, title: "Lobby", category: "interior" }, paths), /program/);
    const interior = await importMedia({ bytes: JPEG, title: "Lobby", category: "interior", program: "lobby", showInPresentation: false }, paths);
    assert.equal(interior.record.id, "R02");
    assert.equal(interior.record.showInPresentation, false);

    const replaced = await importMedia({ id: "R01", bytes: JPEG, category: "details" }, paths);
    assert.equal(replaced.created, false);
    assert.equal(replaced.record.id, "R01");
    assert.equal(replaced.record.media.file, "R01.jpg");
    assert.equal(replaced.record.media.kind, "image");
    assert.equal(replaced.record.category, "details");
    assert.equal(existsSync(path.join(paths.mediaDir, "R01.png")), false);
    assert.equal(readFileSync(path.join(paths.mediaDir, "R01.jpg")).equals(JPEG), true);
    assert.equal(existsSync(path.join(paths.mediaDir, "R01-geometry.jpg")), true);

    const renamed = await updateRender("R02", { title: "Entry lobby", program: "gathering" }, paths);
    assert.equal(renamed.record.title, "Entry lobby");
    assert.equal(renamed.record.program, "gathering");
    const cleared = await updateRender("R02", { category: "details" }, paths);
    assert.equal(cleared.record.program, null);

    await assert.rejects(associateModelRevision("R01", null, paths), /unlinked/);
    assert.equal(readCatalogue(paths.catalogueFile).renders.find((item) => item.id === "R01")?.sourceFinalModelRevisionId, null);
    const linked = await associateModelRevision("R01", "M04", paths);
    assert.equal(linked.record.sourceFinalModelRevisionId, "M04");
    const unlinked = await clearModelRevision("R01", paths);
    assert.equal(unlinked.record.sourceFinalModelRevisionId, null);

    await importMedia({ bytes: webm(), title: "Stair", category: "interior", program: "circulation" }, paths);
    const order = await reorderCategory("interior", ["R03"], paths);
    assert.equal(order.catalogue.renders.find((item) => item.id === "R03")?.order, 0);
    await assert.rejects(reorderCategory("interior", ["R01", "R03"], paths), /once/);

    const video = await importMedia({ bytes: mp4(), title: "Approach", category: "exterior" }, paths);
    const videoPath = path.join(paths.mediaDir, video.record.media.file);
    const full = mediaFileResponse(videoPath, "video/mp4", null);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    assert.equal(Number(full.headers.get("content-length")), readFileSync(videoPath).length);
    const partial = mediaFileResponse(videoPath, "video/mp4", "bytes=0-7");
    assert.equal(partial.status, 206);
    assert.match(partial.headers.get("content-range") ?? "", /^bytes 0-7\/\d+$/);
    const partialBytes = Buffer.from(await partial.arrayBuffer());
    assert.equal(partialBytes.equals(readFileSync(videoPath).subarray(0, 8)), true);
    const tail = mediaFileResponse(videoPath, "video/mp4", "bytes=-4");
    assert.equal(tail.status, 206);
    assert.equal(Buffer.from(await tail.arrayBuffer()).length, 4);
    const open = parseByteRange("bytes=4-", 20);
    assert.deepEqual(open, { start: 4, end: 19 });
    assert.equal(mediaFileResponse(videoPath, "video/mp4", "bytes=80-90").status, 416);

    await deleteRender(video.record.id, paths);
    await deleteRender("R01", paths);
    await deleteRender("R02", paths);
    await deleteRender("R03", paths);
    assert.deepEqual(readCatalogue(paths.catalogueFile).renders, []);
    assert.equal(existsSync(path.join(paths.mediaDir, "R01.jpg")), false);
    assert.equal(existsSync(path.join(paths.mediaDir, "R01-geometry.jpg")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log("render catalogue verified");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
