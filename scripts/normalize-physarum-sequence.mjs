import sharp from "sharp";
import fs from "fs";
import path from "path";

const src = process.argv[2];
const dst = process.argv[3];
/** Half-res of the 7404×2160 presentation canvas; same aspect. */
const W = 3840;
const H = 1120;

if (!src || !dst) {
  console.error("Usage: node scripts/normalize-physarum-sequence.mjs <srcDir> <dstDir>");
  process.exit(1);
}

fs.mkdirSync(dst, { recursive: true });

/** Newest file wins for each 01–13 id. */
const byId = new Map();
for (const file of fs.readdirSync(src).filter((f) => /^\d{2}_/.test(f))) {
  const id = file.slice(0, 2);
  const full = path.join(src, file);
  const stamp = fs.statSync(full).mtimeMs;
  const prev = byId.get(id);
  if (!prev || stamp > prev.stamp) byId.set(id, { file, stamp });
}

const ids = [...byId.keys()].sort();
if (ids.length !== 13) {
  console.error("Expected 13 frames, found", ids.join(","));
  process.exit(1);
}

const frames = [];
for (const id of ids) {
  const file = byId.get(id).file;
  const input = path.join(src, file);
  const m = await sharp(input).metadata();
  const iw = m.width || 1;
  const ih = m.height || 1;
  const scale = Math.max(W / iw, H / ih);
  const tw = Math.round(iw * scale);
  const th = Math.round(ih * scale);
  const left = Math.round((W - tw) / 2);
  const top = Math.round((H - th) / 2);
  await sharp(input)
    .resize(W, H, { fit: "cover", position: "centre", kernel: sharp.kernel.lanczos3 })
    .jpeg({ quality: 92, mozjpeg: true })
    .toFile(path.join(dst, `${id}.jpg`));
  frames.push({
    id,
    source: file,
    file: `${id}.jpg`,
    content: { left, top, width: tw, height: th },
  });
  console.log(id, file.slice(0, 48), `${iw}x${ih}`, "->", `${W}x${H}`);
}

fs.writeFileSync(
  path.join(dst, "manifest.json"),
  JSON.stringify(
    {
      canvas: { width: 7404, height: 2160 },
      render: { width: W, height: H },
      fit: "cover",
      durationSeconds: 30,
      frames,
    },
    null,
    2,
  ),
);
console.log("wrote", frames.length, "frames");
