/**
 * Point chunk 1 Connect at stage-3b-connect-v2.obj.
 * Re-reads chunks.json and edits only that stage.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(process.cwd(), "data", "interpretation", "lab");
const chunksPath = join(dir, "chunks.json");
const backup = join(dir, "chunks.backup-before-connect-v2.json");
const fresh = readFileSync(chunksPath, "utf8");
const start = fresh.indexOf('"id": "chunk-1"');
const end = fresh.indexOf('"id": "chunk-2"');
if (start < 0 || end < start) throw new Error("chunk bounds missing");
const region = fresh.slice(start, end);
const from = '"mesh": "data/interpretation/lab/chunk-1-v4/stage-3b-connect-c2.obj"';
const hits = region.split(from).length - 1;
if (hits !== 1) throw new Error(`chunk 1 connect mesh path occurred ${hits} times`);
const captionFrom = '"caption": "C5 kept except at the joints. Joints are closed. Passages are not cut yet."';
if (!region.includes(captionFrom)) throw new Error("chunk 1 Connect caption changed; mesh was not edited");
const next = region
  .replace(from, '"mesh": "data/interpretation/lab/chunk-1-v4/stage-3b-connect-v2.obj"')
  .replace(captionFrom, '"caption": "Fused groups polished as wholes. Skin is smooth, joints stay thick. Passages are not cut yet."');
writeFileSync(backup, fresh);
writeFileSync(chunksPath, fresh.slice(0, start) + next + fresh.slice(end));
console.log("chunk 1 Connect points at stage-3b-connect-v2.obj");
