import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import JSZip from "jszip";

const root = "C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models";
const bambu = "C:/Program Files/Bambu Studio/bambu-studio.exe";
const settings = `${root}/B-4-plates-1-96/slice-preview/p1s-machine.json;${root}/B-4-plates-1-96/slice-preview/p1s-process.json`;
const filament = `${root}/B-4-plates-1-96/slice-preview/p1s-pla.json`;

const configs = [
  { id: "A", folder: "A-4-plates-1-64", cols: 2, rows: 2, names: ["Southwest", "Southeast", "Northwest", "Northeast"] },
  { id: "C", folder: "C-6-plates-1-64", cols: 2, rows: 3, names: ["Southwest", "Southeast", "West", "East", "Northwest", "Northeast"] },
  { id: "D", folder: "D-9-plates-1-64", cols: 3, rows: 3, names: ["Southwest", "South", "Southeast", "West", "Center", "East", "Northwest", "North", "Northeast"] },
];

function tilesOf(config) {
  const tiles = [];
  for (let row = 0; row < config.rows; row += 1) {
    for (let col = 0; col < config.cols; col += 1) {
      tiles.push({ file: `tile-r${row}-c${col}.stl`, name: config.names[tiles.length] });
    }
  }
  return tiles;
}

function shift(config, tiles) {
  const dir = `${root}/${config.folder}/bed`;
  mkdirSync(dir, { recursive: true });
  return tiles.map((tile) => {
    const data = readFileSync(`${root}/${config.folder}/${tile.file}`);
    const out = Buffer.from(data);
    const count = out.readUInt32LE(80);
    for (let i = 0; i < count; i += 1) {
      const at = 84 + i * 50;
      for (let v = 0; v < 3; v += 1) {
        const p = at + 12 + v * 12;
        out.writeFloatLE(out.readFloatLE(p) + 20, p);
        out.writeFloatLE(out.readFloatLE(p + 4) + 12, p + 4);
      }
    }
    const bed = `${dir}/${tile.file.replace(".stl", "-bed.stl")}`;
    writeFileSync(bed, out);
    return bed;
  });
}

function exportProject(config, beds) {
  const result = spawnSync(bambu, [
    "--orient", "0", "--arrange", "1", "--avoid-extrusion-cali-region", "--ensure-on-bed",
    "--load-settings", settings, "--load-filaments", filament,
    "--export-3mf", `Bambu-P1S-${config.id}.3mf`,
    "--outputdir", `${root}/${config.folder}`,
    ...beds,
  ], { encoding: "utf8" });
  if (result.status !== 0) {
    console.log(result.stdout);
    console.log(result.stderr);
    throw new Error(`${config.id} export failed`);
  }
}

async function orderPlates(config, tiles) {
  const file = `${root}/${config.folder}/Bambu-P1S-${config.id}.3mf`;
  const zip = await JSZip.loadAsync(readFileSync(file));
  let cfg = await zip.file("Metadata/model_settings.config").async("string");
  let model = await zip.file("3D/3dmodel.model").async("string");
  const objects = [...cfg.matchAll(/<object id="(\d+)">[\s\S]*?<metadata key="name" value="([^"]+)"/g)].map((match) => ({ id: match[1], name: match[2] }));
  const plates = [...cfg.matchAll(/<plate>[\s\S]*?<\/plate>/g)].map((match) => match[0]);
  const ordered = plates.map((block) => {
    const id = Number(block.match(/plater_id" value="(\d+)"/)[1]);
    const objectId = block.match(/object_id" value="(\d+)"/)[1];
    const object = objects.find((item) => item.id === objectId);
    return { id, objectId, name: object.name, block };
  }).sort((a, b) => a.id - b.id);
  console.log("object names", objects.map((item) => item.name.split("/").pop()).join(" | "));
  if (ordered.length !== tiles.length) throw new Error(`${config.id} produced ${ordered.length} plates for ${tiles.length} tiles`);
  const transformOf = {};
  for (const match of model.matchAll(/<item objectid="(\d+)"[^>]*transform="([^"]+)"/g)) transformOf[match[1]] = match[2];
  const slot = ordered.map((plate) => transformOf[plate.objectId]);
  for (let index = 0; index < tiles.length; index += 1) {
    const wanted = `${tiles[index].file.replace(".stl", "-bed.stl")}`;
    const object = objects.find((item) => item.name.endsWith(wanted));
    if (!object) throw new Error(`${config.id} missing ${wanted}`);
    model = model.replace(new RegExp(`(<item objectid="${object.id}"[^>]*transform=")[^"]+(")`), `$1${slot[index]}$2`);
  }
  const renamed = ordered.map((plate, index) => {
    let block = plate.block;
    block = block.replace(/plater_id" value="\d+"/, `plater_id" value="${index + 1}"`);
    block = block.replace(/plater_name" value="[^"]*"/, `plater_name" value="${tiles[index].name}"`);
    block = block.replace(/object_id" value="\d+"/, `object_id" value="${objects.find((item) => item.name.endsWith(tiles[index].file.replace(".stl", "-bed.stl"))).id}"`);
    block = block.replace(/plate_no_light_\d+/g, `plate_no_light_${index + 1}`);
    block = block.replace(/plate_\d+/g, `plate_${index + 1}`);
    block = block.replace(/top_\d+/g, `top_${index + 1}`);
    block = block.replace(/pick_\d+/g, `pick_${index + 1}`);
    return block;
  });
  cfg = cfg.replace(/<plate>[\s\S]*<\/plate>/, renamed.join("\n"));
  for (const tile of tiles) {
    cfg = cfg.replaceAll(`value="${objects.find((item) => item.name.endsWith(tile.file.replace(".stl", "-bed.stl"))).name}"`, `value="${tile.name}"`);
  }
  const previousPlate = {};
  ordered.forEach((plate, index) => { previousPlate[plate.name] = index + 1; });
  const pngs = Object.keys(zip.files).filter((name) => name.startsWith("Metadata/") && name.endsWith(".png"));
  const held = new Map();
  for (const name of pngs) held.set(name, await zip.file(name).async("nodebuffer"));
  for (const name of pngs) zip.remove(name);
  for (const [name, data] of held) {
    const match = name.match(/(plate_no_light_|plate_|top_|pick_)(\d+)/);
    if (!match) continue;
    const oldIndex = Number(match[2]);
    const oldObject = ordered[oldIndex - 1].name;
    const newIndex = tiles.findIndex((tile) => oldObject.endsWith(tile.file.replace(".stl", "-bed.stl"))) + 1;
    if (!newIndex) continue;
    zip.file(name.replace(match[0], `${match[1]}${newIndex}`), data);
  }
  zip.file("Metadata/model_settings.config", cfg);
  zip.file("3D/3dmodel.model", model);
  writeFileSync(file, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  console.log(config.id, "plates", tiles.map((tile, index) => `${index + 1} ${tile.name}`).join(" | "));
}

for (const config of configs) {
  const tiles = tilesOf(config);
  const beds = shift(config, tiles);
  console.log("export", config.id);
  exportProject(config, beds);
  await orderPlates(config, tiles);
}
console.log("projects written");
