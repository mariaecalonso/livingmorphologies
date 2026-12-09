/**
 * One scratch presentation with four slides.
 * Static plate, looping GIF, synchronized MP4s with final holds, and an image sequence.
 * The sealed verification files are read and are not rewritten.
 *
 *   npx --yes tsx scripts/export/system/verify-mixed-pptx.mjs
 */
import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { assembleDeck, listPackage } from "../targets/presentation-package.mjs";
import { compilePptx } from "./compile-pptx.mjs";
import { createStage } from "./stage.mjs";

const root = process.cwd();
const stage = await createStage(root, "mixed-pptx");
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
const plate = path.join(stage, "plate.png");
const stillA = path.join(stage, "still-a.png");
const stillB = path.join(stage, "still-b.png");
const holdA = path.join(stage, "hold-a.png");
const holdB = path.join(stage, "hold-b.png");
await sharp({ create: { width: 64, height: 32, channels: 3, background: "#102033" } }).png().toFile(plate);
await sharp({ create: { width: 32, height: 32, channels: 3, background: "#49d7de" } }).png().toFile(stillA);
await sharp({ create: { width: 32, height: 32, channels: 3, background: "#c77e5f" } }).png().toFile(stillB);
await sharp({ create: { width: 16, height: 16, channels: 3, background: "#ffffff" } }).png().toFile(holdA);
await sharp({ create: { width: 16, height: 16, channels: 3, background: "#dddddd" } }).png().toFile(holdB);
const gif = path.join(root, "public/assets/skill0/physarum-growth.gif");
const gifB = path.join(root, "public/assets/skill0/void-growth-2.gif");
const plan = path.join(root, "exports/verify/cluster-placement-slide/plan.mp4");
const perspective = path.join(root, "exports/verify/cluster-placement-slide/perspective.mp4");
const gifCopy = path.join(stage, "loop.gif");
const gifCopyB = path.join(stage, "loop-b.gif");
const planCopy = path.join(stage, "plan.mp4");
const perspectiveCopy = path.join(stage, "perspective.mp4");
await copyFile(gif, gifCopy);
await copyFile(gifB, gifCopyB);
await copyFile(plan, planCopy);
await copyFile(perspective, perspectiveCopy);

const slides = [
  { page: "Static", backgroundStatus: "current", background: plate, media: [], pictures: [], videos: [] },
  { page: "Loops", backgroundStatus: "current", background: plate, media: [], pictures: [
    { file: gifCopy, name: "Research loop", left: 40, top: 40, width: 120, height: 120 },
    { file: gifCopyB, name: "Generative loop", left: 200, top: 40, width: 120, height: 120 },
  ], videos: [] },
  { page: "Films", backgroundStatus: "current", background: plate, media: [], pictures: [], videos: [
    { file: planCopy, name: "Plan", left: 40, top: 30, width: 200, height: 160, holdFrame: holdA, holdName: "Plan hold", holdAtSeconds: 3 },
    { file: perspectiveCopy, name: "Perspective", left: 280, top: 30, width: 200, height: 160, holdFrame: holdB, holdName: "Perspective hold", holdAtSeconds: 3 },
  ] },
  { page: "Sequence", backgroundStatus: "current", background: plate, media: [], pictures: [
    { file: stillA, name: "Frame A", left: 80, top: 40, width: 160, height: 160, shows: [{ startMs: 0, endMs: 2500 }] },
    { file: stillB, name: "Frame B", left: 80, top: 40, width: 160, height: 160, shows: [{ startMs: 2500, endMs: null }] },
  ], videos: [] },
];
const compiled = await compilePptx({ slides, outputDir: stage, assemble: assembleDeck });
if (!compiled.ok) throw new Error(compiled.reason);
const packages = [];
for (const file of compiled.written) {
  const entries = await listPackage(file);
  packages.push({ file: path.basename(file), media: entries.filter((entry) => /media|\/image|gif|png|mp4/i.test(entry.name)).map((entry) => entry.name) });
}
console.log(JSON.stringify({ slides: compiled.written.length, packages }, null, 2));
