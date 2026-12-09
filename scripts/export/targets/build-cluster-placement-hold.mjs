/**
 * Builds the Cluster Placement hold slide from the existing verification media.
 * Does not record the reconstruction again and does not change the accepted files.
 */
import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { FRAME } from "../capture.mjs";
import { PNG_SCALE } from "./presentation.mjs";
import {
  assembleDeck,
  pointsForBox,
  restoreShapeImages,
  sha256,
  verifyEmbeddedImage,
} from "./presentation-package.mjs";
import { videoQualityProfile } from "./video-quality.mjs";

const sourceDir = path.resolve("exports/verify/cluster-placement-slide");
const out = path.resolve("exports/verify/cluster-placement-hold");
const deck = path.join(out, "cluster-placement.pptx");
await mkdir(out, { recursive: true });

const boxes = {
  plan: { x: 338.64, y: 67.09, w: 604.84, h: 471.91 },
  perspective: { x: 963.81, y: 67.09, w: 604.84, h: 471.91 },
};
const videos = [
  {
    file: path.join(sourceDir, "plan.mp4"),
    name: "Placement plan",
    holdName: "Hold plan",
    holdFrame: path.join(out, "plan-final.png"),
    holdAtSeconds: 30,
    ...pointsForBox(boxes.plan),
  },
  {
    file: path.join(sourceDir, "perspective.mp4"),
    name: "Placement perspective",
    holdName: "Hold perspective",
    holdFrame: path.join(out, "perspective-final.png"),
    holdAtSeconds: 30,
    ...pointsForBox(boxes.perspective),
  },
];

const assembled = await assembleDeck({
  deck,
  background: path.join(sourceDir, "background.png"),
  videos,
  trailingBlankSlide: true,
});
const restored = await restoreShapeImages(deck, [
  { name: "Background", file: path.join(sourceDir, "background.png") },
  { name: "Hold plan", file: path.join(out, "plan-final.png") },
  { name: "Hold perspective", file: path.join(out, "perspective-final.png") },
]);
const image = await verifyEmbeddedImage(deck, restored.find((item) => item.name === "Background").entry, {
  width: FRAME.width * PNG_SCALE,
  height: FRAME.height * PNG_SCALE,
  source: path.join(sourceDir, "background.png"),
});
const holds = [];
for (const item of restored.filter((entry) => entry.name.startsWith("Hold"))) {
  const check = await verifyEmbeddedImage(deck, item.entry, {
    width: 2420,
    height: 1888,
    source: item.name === "Hold plan" ? path.join(out, "plan-final.png") : path.join(out, "perspective-final.png"),
  });
  holds.push(check);
}
const slide = await readFile(`${deck}.slide.xml`, "utf8");
const delays = [...slide.matchAll(/delay="(\d+)"/g)].map((match) => match[1]);
await writeFile(path.join(out, "assembly.json"), `${JSON.stringify({
  assembled,
  restored,
  image,
  holds,
  delays,
  quality: videoQualityProfile(),
  sha256: sha256(await readFile(deck)),
}, null, 2)}\n`);
console.log(JSON.stringify({ image: { ok: image.matchesSource && image.matchesDimensions, bytes: image.bytes }, holds: holds.map((item) => ({ entry: item.entry, ok: item.matchesSource && item.matchesDimensions })), delays }, null, 2));
