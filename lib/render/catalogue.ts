import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Representation catalogue for imported renders.
 * Local next start reads and writes these files on each request.
 * A deployed server with VERCEL=1, or a directory that rejects a write, is read-only.
 * This file does not read or write the downstream pipeline.
 */

export const RENDER_CATALOGUE_CONTRACT = "skill5-render-catalogue-v1" as const;
export const IMAGE_BYTE_LIMIT = 8 * 1024 * 1024;
export const VIDEO_BYTE_LIMIT = 45 * 1024 * 1024;

const CATEGORIES = ["exterior", "interior", "details"] as const;
const PROGRAMS = ["lobby", "workspace", "gathering", "circulation"] as const;
const MEDIA_FILE_NAME = /^R\d{2,}(?:-geometry)?\.(jpg|png|webp|mp4|webm)$/;
const RENDER_ID = /^R\d{2,}$/;

export type RenderCategory = (typeof CATEGORIES)[number];
export type RenderProgram = (typeof PROGRAMS)[number];
export type RenderMime = "image/jpeg" | "image/png" | "image/webp" | "video/mp4" | "video/webm";
export type RenderExtension = "jpg" | "png" | "webp" | "mp4" | "webm";

export type RenderMediaFile = {
  file: string;
  kind: "image" | "video";
  mime: RenderMime;
};

export type RenderGeometryFile = {
  file: string;
  mime: "image/jpeg" | "image/png" | "image/webp";
};

export type RenderRecord = {
  id: string;
  title: string;
  category: RenderCategory;
  program: RenderProgram | null;
  media: RenderMediaFile;
  geometryImage: RenderGeometryFile | null;
  description: string;
  groupId: string | null;
  order: number;
  showInPresentation: boolean;
  sourceFinalModelRevisionId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RenderCatalogue = {
  contract: typeof RENDER_CATALOGUE_CONTRACT;
  updatedAt: string | null;
  renders: RenderRecord[];
};

export type CataloguePaths = {
  catalogueFile: string;
  mediaDir: string;
};

export type DetectedMedia = {
  kind: "image" | "video";
  mime: RenderMime;
  extension: RenderExtension;
};

export type RenderPatch = {
  title?: string;
  category?: RenderCategory;
  program?: RenderProgram | null;
  description?: string;
  groupId?: string | null;
  order?: number;
  showInPresentation?: boolean;
};

export class CatalogueError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "CatalogueError";
    this.status = status;
  }
}

export function defaultCataloguePaths(root = process.cwd()): CataloguePaths {
  const directory = path.join(root, "public", "rendering");
  return {
    catalogueFile: path.join(directory, "catalogue.json"),
    mediaDir: path.join(directory, "media"),
  };
}

export function emptyCatalogue(): RenderCatalogue {
  return { contract: RENDER_CATALOGUE_CONTRACT, updatedAt: null, renders: [] };
}

export function catalogueIsWritable(paths: CataloguePaths = defaultCataloguePaths(), env: NodeJS.ProcessEnv = process.env) {
  if (env.VERCEL === "1") return false;
  const probe = path.join(paths.mediaDir, `.write-probe-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    mkdirSync(paths.mediaDir, { recursive: true });
    writeFileSync(probe, "");
    rmSync(probe, { force: true });
    return true;
  } catch {
    try {
      rmSync(probe, { force: true });
    } catch {
      return false;
    }
    return false;
  }
}

export function readCatalogue(file: string): RenderCatalogue {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!isCatalogue(parsed)) throw new CatalogueError("The render catalogue file is not the current contract.", 500);
    return parsed;
  } catch (error) {
    if (error instanceof CatalogueError) throw error;
    if (isMissingFile(error)) return emptyCatalogue();
    throw new CatalogueError("The render catalogue could not be read.", 500);
  }
}

export function detectMedia(bytes: Uint8Array): DetectedMedia {
  if (bytes.byteLength < 12) throw new CatalogueError("The file is not a JPEG, PNG, WebP, MP4, or WebM.", 415);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: "image", mime: "image/jpeg", extension: "jpg" };
  }
  if (png(bytes)) return { kind: "image", mime: "image/png", extension: "png" };
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return { kind: "image", mime: "image/webp", extension: "webp" };
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return { kind: "video", mime: "video/webm", extension: "webm" };
  }
  if (ascii(bytes, 4, 4) === "ftyp") {
    if (ascii(bytes, 8, 4) === "qt  ") throw new CatalogueError("QuickTime files are not stored. Export an MP4.", 415);
    return { kind: "video", mime: "video/mp4", extension: "mp4" };
  }
  throw new CatalogueError("The file is not a JPEG, PNG, WebP, MP4, or WebM.", 415);
}

export function assertMediaSize(kind: "image" | "video", byteLength: number) {
  const limit = kind === "image" ? IMAGE_BYTE_LIMIT : VIDEO_BYTE_LIMIT;
  if (byteLength > limit) {
    throw new CatalogueError(kind === "image" ? "Images must be 8 MB or smaller." : "Videos must be 45 MB or smaller.", 413);
  }
}

export function resolveMediaFile(mediaDir: string, fileName: string) {
  if (!MEDIA_FILE_NAME.test(fileName)) throw new CatalogueError("The media file name is not valid.", 400);
  const root = path.resolve(mediaDir);
  const full = path.resolve(root, fileName);
  const relative = path.relative(root, full);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new CatalogueError("The media file path is not valid.", 400);
  return full;
}

export function staticMediaUrl(fileName: string, version: string) {
  const url = new URL(`/rendering/media/${fileName}`, "http://catalogue.local");
  url.searchParams.set("v", version);
  return `${url.pathname}${url.search}`;
}

export async function importMedia(input: {
  id?: string | null;
  bytes: Uint8Array;
  title?: string;
  category?: RenderCategory;
  program?: RenderProgram | null;
  description?: string;
  groupId?: string | null;
  showInPresentation?: boolean;
  order?: number;
  geometry?: Uint8Array | null;
}, paths: CataloguePaths = defaultCataloguePaths()) {
  if (input.bytes.byteLength > VIDEO_BYTE_LIMIT) throw new CatalogueError("Media must be 45 MB or smaller.", 413);
  const detected = detectMedia(input.bytes);
  assertMediaSize(detected.kind, input.bytes.byteLength);
  const geometry = input.geometry ? detectGeometry(input.geometry) : null;
  return withCatalogueLock(() => {
    const catalogue = readCatalogue(paths.catalogueFile);
    const now = new Date().toISOString();
    const replacing = input.id != null && input.id !== "";
    if (replacing && !RENDER_ID.test(input.id ?? "")) throw new CatalogueError("That render id is not valid.", 400);
    const current = replacing ? requireRecord(catalogue, input.id ?? "") : null;
    const id = current?.id ?? nextRenderId(catalogue.renders.map((item) => item.id));
    const category = input.category ?? current?.category;
    if (!category) throw new CatalogueError("A render needs a category.", 400);
    const program = resolveProgram(category, input.program === undefined ? current?.program ?? null : input.program);
    const title = input.title === undefined ? current?.title : cleanTitle(input.title);
    if (!title) throw new CatalogueError("A render needs a title.", 400);
    const previousFile = current?.media.file ?? null;
    const previousGeometry = current?.geometryImage?.file ?? null;
    const file = `${id}.${detected.extension}`;
    const record: RenderRecord = {
      id,
      title,
      category,
      program,
      media: { file, kind: detected.kind, mime: detected.mime },
      geometryImage: geometry
        ? { file: `${id}-geometry.${geometry.extension}`, mime: geometry.mime }
        : current?.geometryImage ?? null,
      description: input.description === undefined ? current?.description ?? "" : cleanDescription(input.description),
      groupId: input.groupId === undefined ? current?.groupId ?? null : cleanGroup(input.groupId),
      order: input.order === undefined ? current?.order ?? nextOrder(catalogue, category) : cleanOrder(input.order),
      showInPresentation: input.showInPresentation === undefined ? current?.showInPresentation ?? true : input.showInPresentation,
      sourceFinalModelRevisionId: current?.sourceFinalModelRevisionId ?? null,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    if (current && current.category !== category) record.order = input.order === undefined ? nextOrder(catalogue, category) : cleanOrder(input.order);
    const renders = current
      ? catalogue.renders.map((item) => item.id === id ? record : item)
      : [...catalogue.renders, record];
    mkdirSync(paths.mediaDir, { recursive: true });
    const mediaPath = resolveMediaFile(paths.mediaDir, file);
    writeFileSync(mediaPath, input.bytes);
    if (geometry) writeFileSync(resolveMediaFile(paths.mediaDir, `${id}-geometry.${geometry.extension}`), input.geometry ?? new Uint8Array());
    const stored = writeCatalogue({ contract: RENDER_CATALOGUE_CONTRACT, updatedAt: now, renders }, paths.catalogueFile);
    if (previousFile && previousFile !== file) rmSync(resolveMediaFile(paths.mediaDir, previousFile), { force: true });
    if (geometry && previousGeometry && previousGeometry !== record.geometryImage?.file) {
      rmSync(resolveMediaFile(paths.mediaDir, previousGeometry), { force: true });
    }
    return { catalogue: stored, record, created: !current };
  });
}

export async function updateRender(id: string, patch: RenderPatch, paths: CataloguePaths = defaultCataloguePaths()) {
  return withCatalogueLock(() => {
    const catalogue = readCatalogue(paths.catalogueFile);
    const current = requireRecord(catalogue, id);
    const category = patch.category ?? current.category;
    const program = resolveProgram(category, patch.program === undefined ? current.program : patch.program);
    const now = new Date().toISOString();
    const record: RenderRecord = {
      ...current,
      title: patch.title === undefined ? current.title : cleanTitle(patch.title),
      category,
      program,
      description: patch.description === undefined ? current.description : cleanDescription(patch.description),
      groupId: patch.groupId === undefined ? current.groupId : cleanGroup(patch.groupId),
      order: patch.order === undefined ? current.order : cleanOrder(patch.order),
      showInPresentation: patch.showInPresentation === undefined ? current.showInPresentation : patch.showInPresentation,
      updatedAt: now,
    };
    if (!record.title) throw new CatalogueError("A render needs a title.", 400);
    if (current.category !== category && patch.order === undefined) record.order = nextOrder(catalogue, category);
    const stored = writeCatalogue({
      contract: RENDER_CATALOGUE_CONTRACT,
      updatedAt: now,
      renders: catalogue.renders.map((item) => item.id === id ? record : item),
    }, paths.catalogueFile);
    return { catalogue: stored, record };
  });
}

export async function reorderCategory(category: RenderCategory, ids: readonly string[], paths: CataloguePaths = defaultCataloguePaths()) {
  if (!isCategory(category)) throw new CatalogueError("That category is not in the catalogue.", 400);
  return withCatalogueLock(() => {
    const catalogue = readCatalogue(paths.catalogueFile);
    const members = catalogue.renders.filter((item) => item.category === category).map((item) => item.id);
    if (ids.length !== members.length || ids.some((id, index) => ids.indexOf(id) !== index) || members.some((id) => !ids.includes(id))) {
      throw new CatalogueError("The order has to name each render in that category once.", 400);
    }
    const now = new Date().toISOString();
    const rank = new Map(ids.map((id, index) => [id, index]));
    const renders = catalogue.renders.map((item) => item.category === category ? { ...item, order: rank.get(item.id) ?? item.order, updatedAt: now } : item);
    const stored = writeCatalogue({ contract: RENDER_CATALOGUE_CONTRACT, updatedAt: now, renders }, paths.catalogueFile);
    return { catalogue: stored };
  });
}

/** Copies a live model revision the caller already resolved. A null id is refused. The text is not a geometry check. */
export async function associateModelRevision(id: string, liveModelRevisionId: string | null, paths: CataloguePaths = defaultCataloguePaths()) {
  if (!liveModelRevisionId) {
    throw new CatalogueError("No Final Enclosed Model revision is available. The media stays unlinked.", 409);
  }
  return withCatalogueLock(() => {
    const catalogue = readCatalogue(paths.catalogueFile);
    const current = requireRecord(catalogue, id);
    const now = new Date().toISOString();
    const record: RenderRecord = { ...current, sourceFinalModelRevisionId: liveModelRevisionId, updatedAt: now };
    const stored = writeCatalogue({
      contract: RENDER_CATALOGUE_CONTRACT,
      updatedAt: now,
      renders: catalogue.renders.map((item) => item.id === id ? record : item),
    }, paths.catalogueFile);
    return { catalogue: stored, record };
  });
}

export async function clearModelRevision(id: string, paths: CataloguePaths = defaultCataloguePaths()) {
  return withCatalogueLock(() => {
    const catalogue = readCatalogue(paths.catalogueFile);
    const current = requireRecord(catalogue, id);
    const now = new Date().toISOString();
    const record: RenderRecord = { ...current, sourceFinalModelRevisionId: null, updatedAt: now };
    const stored = writeCatalogue({
      contract: RENDER_CATALOGUE_CONTRACT,
      updatedAt: now,
      renders: catalogue.renders.map((item) => item.id === id ? record : item),
    }, paths.catalogueFile);
    return { catalogue: stored, record };
  });
}

export async function deleteRender(id: string, paths: CataloguePaths = defaultCataloguePaths()) {
  return withCatalogueLock(() => {
    const catalogue = readCatalogue(paths.catalogueFile);
    const current = requireRecord(catalogue, id);
    const now = new Date().toISOString();
    const stored = writeCatalogue({
      contract: RENDER_CATALOGUE_CONTRACT,
      updatedAt: now,
      renders: catalogue.renders.filter((item) => item.id !== id),
    }, paths.catalogueFile);
    rmSync(resolveMediaFile(paths.mediaDir, current.media.file), { force: true });
    if (current.geometryImage) rmSync(resolveMediaFile(paths.mediaDir, current.geometryImage.file), { force: true });
    return { catalogue: stored };
  });
}

let chain: Promise<unknown> = Promise.resolve();

function withCatalogueLock<T>(task: () => T): Promise<T> {
  const run = chain.then(task);
  chain = run.then(() => undefined, () => undefined);
  return run;
}

function writeCatalogue(catalogue: RenderCatalogue, file: string) {
  if (!isCatalogue(catalogue)) throw new CatalogueError("The render catalogue could not be saved.", 500);
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(catalogue, null, 2)}\n`, "utf8");
  rmSync(file, { force: true });
  renameSync(temporary, file);
  return catalogue;
}

function detectGeometry(bytes: Uint8Array): { mime: RenderGeometryFile["mime"]; extension: "jpg" | "png" | "webp" } {
  if (bytes.byteLength > VIDEO_BYTE_LIMIT) throw new CatalogueError("Media must be 45 MB or smaller.", 413);
  const detected = detectMedia(bytes);
  assertMediaSize("image", bytes.byteLength);
  if (detected.extension === "jpg") return { mime: "image/jpeg", extension: "jpg" };
  if (detected.extension === "png") return { mime: "image/png", extension: "png" };
  if (detected.extension === "webp") return { mime: "image/webp", extension: "webp" };
  throw new CatalogueError("The geometry still has to be a JPEG, PNG, or WebP.", 415);
}

function requireRecord(catalogue: RenderCatalogue, id: string) {
  if (!RENDER_ID.test(id)) throw new CatalogueError("That render id is not valid.", 400);
  const found = catalogue.renders.find((item) => item.id === id);
  if (!found) throw new CatalogueError("That render is not in the catalogue.", 404);
  return found;
}

function nextRenderId(ids: readonly string[]) {
  let max = 0;
  for (const id of ids) {
    const match = /^R(\d+)$/.exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `R${String(max + 1).padStart(2, "0")}`;
}

function nextOrder(catalogue: RenderCatalogue, category: RenderCategory) {
  const orders = catalogue.renders.filter((item) => item.category === category).map((item) => item.order);
  return orders.length === 0 ? 0 : Math.max(...orders) + 1;
}

function resolveProgram(category: RenderCategory, program: RenderProgram | null) {
  if (!isCategory(category)) throw new CatalogueError("That category is not in the catalogue.", 400);
  if (category !== "interior") return null;
  if (!isProgram(program)) throw new CatalogueError("An interior view needs a program: Lobby, Workspace, Gathering, or Circulation.", 400);
  return program;
}

function cleanTitle(value: string) {
  if (typeof value !== "string") throw new CatalogueError("A render needs a title.", 400);
  const title = value.trim();
  if (title.length > 160) throw new CatalogueError("The title is too long.", 400);
  return title;
}

function cleanDescription(value: string) {
  if (typeof value !== "string") throw new CatalogueError("The description has to be text.", 400);
  const description = value.trim();
  if (description.length > 2000) throw new CatalogueError("The description is too long.", 400);
  return description;
}

function cleanGroup(value: string | null) {
  if (value == null) return null;
  if (typeof value !== "string") throw new CatalogueError("The view group has to be text.", 400);
  const group = value.trim();
  if (group.length > 80) throw new CatalogueError("The view group name is too long.", 400);
  return group.length === 0 ? null : group;
}

function cleanOrder(value: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100000) {
    throw new CatalogueError("The display order has to be a whole number.", 400);
  }
  return value;
}

function isCatalogue(value: unknown): value is RenderCatalogue {
  if (!isObject(value) || value.contract !== RENDER_CATALOGUE_CONTRACT || !Array.isArray(value.renders)) return false;
  if (value.updatedAt != null && typeof value.updatedAt !== "string") return false;
  return value.renders.every(isRender);
}

function isRender(value: unknown): value is RenderRecord {
  if (!isObject(value)) return false;
  const item = value as RenderRecord;
  return typeof item.id === "string" && RENDER_ID.test(item.id)
    && typeof item.title === "string"
    && isCategory(item.category)
    && (item.program == null || isProgram(item.program))
    && (item.category === "interior" ? isProgram(item.program) : item.program == null)
    && isMedia(item.media, item.id, false)
    && (item.geometryImage == null || isGeometry(item.geometryImage, item.id))
    && typeof item.description === "string"
    && (item.groupId == null || typeof item.groupId === "string")
    && typeof item.order === "number"
    && typeof item.showInPresentation === "boolean"
    && (item.sourceFinalModelRevisionId == null || typeof item.sourceFinalModelRevisionId === "string")
    && typeof item.createdAt === "string"
    && typeof item.updatedAt === "string";
}

function isMedia(value: unknown, id: string, geometry: boolean): value is RenderMediaFile {
  if (!isObject(value) || typeof value.file !== "string" || !MEDIA_FILE_NAME.test(value.file)) return false;
  if (!value.file.startsWith(geometry ? `${id}-geometry.` : `${id}.`)) return false;
  return (value.kind === "image" || value.kind === "video") && typeof value.mime === "string" && mimeMatches(value.file, value.mime, value.kind);
}

function isGeometry(value: unknown, id: string): value is RenderGeometryFile {
  if (!isObject(value) || typeof value.file !== "string" || typeof value.mime !== "string") return false;
  return value.file.startsWith(`${id}-geometry.`) && MEDIA_FILE_NAME.test(value.file) && value.mime.startsWith("image/") && mimeMatches(value.file, value.mime, "image");
}

function mimeMatches(fileName: string, mime: string, kind: "image" | "video") {
  const extension = fileName.slice(fileName.lastIndexOf(".") + 1);
  const expected: Record<string, RenderMime> = {
    jpg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    mp4: "video/mp4",
    webm: "video/webm",
  };
  return expected[extension] === mime && (kind === "video" ? mime.startsWith("video/") : mime.startsWith("image/"));
}

function isCategory(value: unknown): value is RenderCategory {
  return typeof value === "string" && (CATEGORIES as readonly string[]).includes(value);
}

function isProgram(value: unknown): value is RenderProgram {
  return typeof value === "string" && (PROGRAMS as readonly string[]).includes(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function png(bytes: Uint8Array) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return signature.every((byte, index) => bytes[index] === byte);
}

function ascii(bytes: Uint8Array, start: number, length: number) {
  return String.fromCharCode(...bytes.slice(start, start + length));
}

function isMissingFile(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
