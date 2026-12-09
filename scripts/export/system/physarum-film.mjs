/**
 * The Physarum film is the clip list and clock in the authored stage.
 * It is not one media file.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { BEAT, VIDEOS_AT } from "../../../app/lab/physarum-video/physarum-video-graphics.tsx";

const STAGE = "app/lab/physarum-video/physarum-video-stage.tsx";

export async function loadPhysarumFilm(root) {
  const source = await readFile(path.join(root, STAGE), "utf8");
  const block = source.slice(source.indexOf("const CLIPS = ["), source.indexOf("const FRAME_PULSE"));
  if (!block.includes("const CLIPS")) throw new Error("The Physarum stage has no CLIPS list.");
  const clips = [...block.matchAll(/\{\s*id:\s*"([^"]+)",\s*delay:\s*([0-9.]+),[\s\S]*?kind:\s*"([^"]+)"/g)].map((match) => ({
    id: match[1],
    delay: Number(match[2]),
    kind: match[3],
  }));
  if (!clips.length) throw new Error("The Physarum clip list could not be read.");
  const arrive = Number(source.match(/const ARRIVE = ([0-9.]+)/)?.[1]);
  if (!Number.isFinite(arrive)) throw new Error("The Physarum arrival time could not be read.");
  const timed = clips.map((clip, index) => ({
    ...clip,
    at: VIDEOS_AT + BEAT * 2 + index * (BEAT / 2),
  }));
  const exportEnd = VIDEOS_AT + 3.05 + arrive + 6;
  return {
    source: STAGE,
    graphics: "app/lab/physarum-video/physarum-video-graphics.tsx",
    clips: timed,
    filmEndSeconds: exportEnd,
    hold: "last-frame",
    loop: false,
  };
}
