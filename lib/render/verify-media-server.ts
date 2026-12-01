import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
const base = process.env.BASE_URL;
if (!base) throw new Error("Set BASE_URL to the next start server.");

const root = process.cwd();
const mediaDir = path.join(root, "public", "rendering", "media");
const catalogueFile = path.join(root, "public", "rendering", "catalogue.json");
const pipelineFile = path.join(root, "data", "skill5", "downstream-pipeline.json");
const pipelineBefore = createHash("sha256").update(readFileSync(pipelineFile)).digest("hex");
const mediaBefore = readdirSync(mediaDir).sort();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGf/9k=", "base64");

const created: string[] = [];

function syntheticMp4() {
  const payload = Buffer.concat([Buffer.from("isom"), Buffer.from([0, 0, 0, 1]), Buffer.from("mp41")]);
  const head = Buffer.alloc(8 + payload.length);
  head.writeUInt32BE(head.length, 0);
  head.write("ftyp", 4, 4, "ascii");
  payload.copy(head, 8);
  return Buffer.concat([head, Buffer.alloc(4096, 7)]);
}

async function upload(bytes: Buffer, name: string, type: string, fields: Record<string, string>) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], name, { type }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  const response = await fetch(`${base}/api/rendering/media`, { method: "POST", body: form });
  const body = await response.json() as { record?: { id: string; media: { file: string; mime: string } }; error?: string; created?: boolean };
  return { response, body };
}

async function main() {
  const catalogue = await fetch(`${base}/api/rendering/catalogue`);
  assert.equal(catalogue.status, 200);
  assert.equal(catalogue.headers.get("x-render-catalogue-writable"), "true");
  const image = await upload(PNG, "court.png", "image/png", { title: "Audit court", category: "exterior", description: "Audit still" });
  assert.equal(image.response.status, 201, image.body.error);
  const imageId = image.body.record?.id ?? "";
  created.push(imageId);
  const imageFile = image.body.record?.media.file ?? "";
  const videoBytes = syntheticMp4();
  const video = await upload(videoBytes, "approach.mp4", "video/mp4", { title: "Audit approach", category: "exterior" });
  assert.equal(video.response.status, 201, video.body.error);
  const videoId = video.body.record?.id ?? "";
  created.push(videoId);

  const staticImage = await fetch(`${base}/rendering/media/${imageFile}`);
  assert.equal(staticImage.status, 404);
  const staticVideo = await fetch(`${base}/rendering/media/${video.body.record?.media.file}`);
  assert.equal(staticVideo.status, 404);

  const imageBody = await fetch(`${base}/api/rendering/media/${imageId}`);
  assert.equal(imageBody.status, 200);
  assert.equal(imageBody.headers.get("content-type"), "image/png");
  assert.equal(Buffer.from(await imageBody.arrayBuffer()).equals(PNG), true);

  const ranged = await fetch(`${base}/api/rendering/media/${videoId}`, { headers: { Range: "bytes=0-15" } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("accept-ranges"), "bytes");
  assert.match(ranged.headers.get("content-range") ?? "", /^bytes 0-15\/\d+$/);
  const rangedBytes = Buffer.from(await ranged.arrayBuffer());
  assert.equal(rangedBytes.length, 16);
  assert.equal(rangedBytes.equals(videoBytes.subarray(0, 16)), true);
  const open = await fetch(`${base}/api/rendering/media/${videoId}`, { headers: { Range: "bytes=20-" } });
  assert.equal(open.status, 206);
  assert.equal(Buffer.from(await open.arrayBuffer()).length, videoBytes.length - 20);

  const replaced = await upload(JPEG, "court.jpg", "image/jpeg", { id: imageId, title: "Audit court replaced" });
  assert.equal(replaced.response.status, 200, replaced.body.error);
  assert.equal(replaced.body.record?.id, imageId);
  assert.equal(replaced.body.record?.media.mime, "image/jpeg");
  const replacedBody = await fetch(`${base}/api/rendering/media/${imageId}`);
  assert.equal(Buffer.from(await replacedBody.arrayBuffer()).equals(JPEG), true);
  assert.equal((await fetch(`${base}/rendering/media/${replaced.body.record?.media.file}`)).status, 404);

  const linked = await fetch(`${base}/api/rendering/catalogue`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "associate", id: imageId, sourceFinalModelRevisionId: "M99" }),
  });
  assert.equal(linked.status, 409);
  const afterLink = await fetch(`${base}/api/rendering/catalogue`);
  const listed = await afterLink.json() as { renders: { id: string; sourceFinalModelRevisionId: string | null }[] };
  assert.equal(listed.renders.find((item) => item.id === imageId)?.sourceFinalModelRevisionId, null);
  assert.equal(createHash("sha256").update(readFileSync(pipelineFile)).digest("hex"), pipelineBefore);
}

async function cleanup() {
  for (const id of created) {
    await fetch(`${base}/api/rendering/media/${id}`, { method: "DELETE" });
  }
  const catalogue = JSON.parse(readFileSync(catalogueFile, "utf8")) as { renders: { id: string }[] };
  for (const id of created) assert.equal(catalogue.renders.some((item) => item.id === id), false);
  assert.deepEqual(readdirSync(mediaDir).sort(), mediaBefore);
}

main().then(cleanup).catch(async (error: unknown) => {
  console.error(error);
  await cleanup().catch((cleanupError: unknown) => console.error(cleanupError));
  process.exitCode = 1;
});
