/**
 * Publish or revert one reformed chunk label into the refined A07 parts.
 * Run: npx tsx scripts/publish-reformed.ts publish --chunk public-lobby --label B
 *      npx tsx scripts/publish-reformed.ts revert
 *      npx tsx scripts/publish-reformed.ts status
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readSmoothedMorphology, type SmoothedMorphology } from "@/lib/interpretation/smoothed-morphology";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { evaluateSlice } from "@/lib/slicing/evaluate";
import { loadA07Preview } from "@/lib/slicing/preview-source";

const ROOT = process.cwd();
const PARTS = path.join(ROOT, "data", "interpretation", "smoothed-parts");
const ORIGINAL = path.join(ROOT, "data", "interpretation", "smoothed-parts-original");
const MORPH = path.join(ROOT, "data", "interpretation", "smoothed-morphology.json");
const BACKUP = path.join(ROOT, "data", "interpretation", "backups", "pre-reformation");
const MORPH_BACKUP = path.join(BACKUP, "smoothed-morphology.json");
const SLICES = path.join(ROOT, "data", "skill5", "evaluated-slices.json");
const SLICES_BACKUP = path.join(BACKUP, "evaluated-slices.json");

type Catalogue = SmoothedMorphology;
type Member = { id: string; zone: string; faces: number; order: number };
type ComponentRecord = { number?: number; occupancyIds?: string[]; file?: string };

function option(flag: string) {
  const index = process.argv.indexOf(flag);
  const value = index >= 0 ? process.argv[index + 1] : "";
  if (!value || value.startsWith("--")) throw new Error(`Pass ${flag}.`);
  return value;
}

function segment(value: string, name: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(value)) throw new Error(`${name} is not a plain folder name.`);
  return value;
}

function copyIfMissing(source: string, destination: string, label: string) {
  if (existsSync(destination)) {
    console.log(`${label} already exists. Left it.`);
    return;
  }
  mkdirSync(path.dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true });
  console.log(`Backed up ${label}.`);
}

function ensureBackup() {
  if (!existsSync(PARTS)) throw new Error("The refined parts folder is missing.");
  if (!existsSync(MORPH)) throw new Error("The smoothed morphology is missing.");
  if (!existsSync(SLICES)) throw new Error("The evaluated slices are missing.");
  copyIfMissing(PARTS, ORIGINAL, "smoothed-parts-original");
  copyIfMissing(MORPH, MORPH_BACKUP, "backups/pre-reformation/smoothed-morphology.json");
  copyIfMissing(SLICES, SLICES_BACKUP, "backups/pre-reformation/evaluated-slices.json");
}

function readCatalogue(): Catalogue {
  const document = readSmoothedMorphology();
  if (!document) throw new Error("The smoothed morphology is missing.");
  return document;
}

function writeCatalogue(document: Catalogue) {
  const temporary = `${MORPH}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(document)}\n`, "utf8");
  rmSync(MORPH, { force: true });
  renameSync(temporary, MORPH);
}

function refOf(message: string) {
  return message.match(/Ref ([0-9a-fA-F]{10})\s*\.?\s*$/)?.[1] ?? "none";
}

function originalFaces(id: string) {
  const file = path.join(existsSync(ORIGINAL) ? ORIGINAL : PARTS, `${id}.json`);
  if (!existsSync(file)) throw new Error(`The original part for ${id} is missing.`);
  const body = JSON.parse(readFileSync(file, "utf8")) as { indices?: string };
  if (!body.indices) throw new Error(`The original part for ${id} has no triangles.`);
  return Math.floor(Buffer.from(body.indices, "base64").byteLength / 4) / 3;
}

function leadOf(members: Member[]) {
  const counts = new Map<string, number>();
  for (const member of members) counts.set(member.zone, (counts.get(member.zone) ?? 0) + 1);
  let most = 0;
  for (const count of counts.values()) most = Math.max(most, count);
  const zones = new Set([...counts].filter(([, count]) => count === most).map(([zone]) => zone));
  const pool = members.filter((member) => zones.has(member.zone));
  pool.sort((a, b) => b.faces - a.faces || a.order - b.order || a.id.localeCompare(b.id));
  return pool[0];
}

function insideDir(directory: string, file: string) {
  const resolved = path.resolve(directory, file);
  const relative = path.relative(directory, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`${file} is outside the label folder.`);
  return resolved;
}

function readObj(file: string) {
  const text = readFileSync(file, "utf8");
  const coordinates: number[] = [];
  const corners: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("v ")) {
      const [, x, y, z] = line.split(/\s+/);
      const point = [Number(x), Number(y), Number(z)];
      if (point.some((value) => !Number.isFinite(value))) throw new Error(`${path.basename(file)} has a non-finite vertex.`);
      coordinates.push(point[0], point[1], point[2]);
    } else if (line.startsWith("f ")) {
      const indexes = line.split(/\s+/).slice(1).map((token) => {
        const value = Number(token.split("/")[0]);
        if (!Number.isInteger(value) || value === 0) throw new Error(`${path.basename(file)} has a bad face index.`);
        return value < 0 ? coordinates.length / 3 + value : value - 1;
      });
      for (let index = 1; index < indexes.length - 1; index += 1) corners.push(indexes[0], indexes[index], indexes[index + 1]);
    }
  }
  if (coordinates.length < 9 || corners.length < 3) throw new Error(`${path.basename(file)} has no triangles.`);
  return { positions: Float32Array.from(coordinates), indices: Uint32Array.from(corners) };
}

function writePart(id: string, positions: Float32Array, indices: Uint32Array) {
  const file = path.join(PARTS, `${id}.json`);
  writeFileSync(file, JSON.stringify({
    positions: Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).toString("base64"),
    indices: Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).toString("base64"),
  }));
}

function replaceRef(document: Catalogue) {
  const stripped = document.message.replace(/\s*Ref [0-9a-fA-F]{10}\s*\.?\s*$/, "");
  const hash = createHash("sha1").update(JSON.stringify({ ...document, message: stripped })).digest("hex").slice(0, 10);
  document.message = `${stripped} Ref ${hash}.`;
  return hash;
}

function readComponents(chunk: string, label: string) {
  const directory = path.join(ROOT, "data", "interpretation", "reformed", chunk, label);
  const file = path.join(directory, "components.json");
  if (!existsSync(file)) throw new Error(`No reformed components at ${path.relative(ROOT, file)}.`);
  const body = JSON.parse(readFileSync(file, "utf8")) as { components?: ComponentRecord[] };
  if (!Array.isArray(body.components) || body.components.length === 0) throw new Error("components.json has no components.");
  return { directory, components: body.components };
}

function publish(chunk: string, label: string) {
  ensureBackup();
  const assembly = selectedClusterAssembly();
  if (!assembly || assembly.assemblyId !== "A07") throw new Error("Publishing needs the selected assembly A07.");
  const zones = new Map(assembly.occupancy.map((record) => [record.occupancyId, record.zoneId]));
  const { directory, components } = readComponents(chunk, label);
  const document = readCatalogue();
  const known = new Set(document.parts.map((part) => part.id));
  const claimed = new Set<string>();
  const published: { lead: string; members: string[]; positions: Float32Array; indices: Uint32Array }[] = [];
  for (const component of components) {
    const ids = component.occupancyIds ?? [];
    if (!component.file) throw new Error(`Component ${component.number ?? "?"} has no OBJ.`);
    if (ids.length === 0) throw new Error(`Component ${component.number ?? component.file} has no members.`);
    const members = ids.map((id, order) => {
      if (claimed.has(id)) throw new Error(`${id} is in more than one component.`);
      claimed.add(id);
      if (!known.has(id)) throw new Error(`${id} is not in the refined catalogue.`);
      const zone = zones.get(id);
      if (!zone) throw new Error(`${id} is not on A07.`);
      return { id, zone, faces: originalFaces(id), order };
    });
    const lead = leadOf(members);
    const mesh = readObj(insideDir(directory, component.file));
    published.push({ lead: lead.id, members: members.map((member) => member.id), positions: mesh.positions, indices: mesh.indices });
    console.log(`component ${String(component.number ?? published.length).padStart(2, "0")} lead ${lead.id} zone ${lead.zone} faces ${lead.faces} members ${members.map((member) => member.id).join(", ")}`);
  }
  for (const item of published) writePart(item.lead, item.positions, item.indices);
  const fused = new Map<string, string>();
  for (const item of published) for (const id of item.members) if (id !== item.lead) fused.set(id, item.lead);
  for (const part of document.parts) {
    if (fused.has(part.id)) part.fusedInto = fused.get(part.id);
    else if (claimed.has(part.id)) delete part.fusedInto;
  }
  const hash = replaceRef(document);
  writeCatalogue(document);
  console.log(`ref ${hash}`);
  verify(published.map((item) => item.lead));
}

function verify(leads: string[]) {
  let model;
  try {
    model = loadA07Preview();
  } catch (caught) {
    console.log(`loadA07Preview threw: ${caught instanceof Error ? caught.message : caught}`);
    return;
  }
  const clusters = model.elements.filter((element) => element.solidKind === "cluster").length;
  const slabs = model.elements.length - clusters;
  console.log(`elements ${model.elements.length} (${clusters} clusters, ${slabs} slab pieces)`);
  const wanted = new Set(leads);
  for (const element of model.elements) {
    if (!wanted.has(element.id)) continue;
    const rooms = model.rooms.filter((room) => room.zoneIds.includes(element.zoneId)).map((room) => room.roomId);
    console.log([
      element.id,
      `zone ${element.zoneId}`,
      `room ${rooms.join(", ") || "none"}`,
      `bounds (${element.bounds.minX.toFixed(2)}, ${element.bounds.minY.toFixed(2)}, ${element.bounds.minZ.toFixed(2)}) to (${element.bounds.maxX.toFixed(2)}, ${element.bounds.maxY.toFixed(2)}, ${element.bounds.maxZ.toFixed(2)})`,
      `triangles ${element.indices.length / 3}`,
    ].join(" · "));
    const scope = { scope: "selected-chunks" as const, elementIds: [element.id] };
    try {
      const horizontal = evaluateSlice(model, scope, { type: "horizontal", offsetFt: 4, rotationY: 0 }, false);
      const tally = count(horizontal.contours, element.id);
      console.log(`  horizontal 4 ft · closed ${tally.closed} · open ${tally.open}`);
    } catch (caught) {
      console.log(`  horizontal 4 ft threw: ${caught instanceof Error ? caught.message : caught}`);
    }
    const centerZ = (element.bounds.minZ + element.bounds.maxZ) / 2;
    try {
      const vertical = evaluateSlice(model, scope, { type: "vertical", offsetFt: centerZ - model.anchor.z, rotationY: 0 }, false);
      const tally = count(vertical.contours, element.id);
      console.log(`  vertical center z ${centerZ.toFixed(2)} · closed ${tally.closed} · open ${tally.open}`);
    } catch (caught) {
      console.log(`  vertical center threw: ${caught instanceof Error ? caught.message : caught}`);
    }
  }
}

function count(contours: { sources: string[]; closed: boolean }[], id: string) {
  let closed = 0;
  let open = 0;
  for (const contour of contours) {
    if (!contour.sources.includes(id)) continue;
    if (contour.closed) closed += 1;
    else open += 1;
  }
  return { closed, open };
}

function revert() {
  if (!existsSync(ORIGINAL) || !existsSync(MORPH_BACKUP)) throw new Error("The pre-reformation backup is missing.");
  rmSync(PARTS, { recursive: true, force: true });
  cpSync(ORIGINAL, PARTS, { recursive: true });
  cpSync(MORPH_BACKUP, MORPH);
  if (existsSync(SLICES_BACKUP)) cpSync(SLICES_BACKUP, SLICES);
  console.log("Restored the refined parts and the smoothed morphology.");
  if (existsSync(SLICES_BACKUP)) console.log("Restored the evaluated slices.");
  status();
}

function status() {
  const document = readCatalogue();
  const fused = document.parts.filter((part) => part.fusedInto);
  const leads = [...new Set(fused.map((part) => part.fusedInto as string))].sort();
  console.log(`ref ${refOf(document.message)}`);
  console.log(`leads ${leads.length ? leads.join(", ") : "(none)"}`);
  if (fused.length === 0) console.log("fused (none)");
  for (const part of fused) console.log(`fused ${part.id} -> ${part.fusedInto}`);
}

function main() {
  const command = process.argv[2];
  if (command === "publish") publish(segment(option("--chunk"), "chunk"), segment(option("--label"), "label"));
  else if (command === "revert") revert();
  else if (command === "status") status();
  else throw new Error("Use publish, revert, or status.");
}

main();
