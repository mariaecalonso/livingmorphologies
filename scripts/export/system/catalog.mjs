/**
 * The export catalogue is built from the live project.
 * Page lists come from the chapter source. Rendering order comes from the
 * catalogue and the authored beat list. Presentation records come from the
 * inventory audit. A record whose type has no producer is kept and marked
 * unsupported. It is not dropped.
 */
import { access, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DEMO_CHAPTERS } from "../../../lib/demo-workflow/chapters.ts";
import { buildWorkflowPages } from "../registry.mjs";
import { buildDesignersNotesPages, DESIGNERS_NOTES_SOURCE } from "../designers-notes-registry.mjs";
import { sheetHoldMs } from "../playback.mjs";
import { hashJson } from "./fingerprint.mjs";
import { loadPhysarumFilm } from "./physarum-film.mjs";
import { bindMedia } from "./bind-media.mjs";
import { dependenciesForSheet } from "./sheet-dependencies.mjs";
import { PRODUCERS, producerCatalogue, producerForKind } from "./producers.mjs";
import { FINAL_VIEW_SOURCE, readFinalViewSpreads } from "./spreads.mjs";
import { loadRenderingSequence } from "../targets/rendering-sequence.mjs";
import { DEFAULT_VIDEO_QUALITY, videoQualityProfile } from "../targets/video-quality.mjs";

const VERIFIED = {
  "wf-film-research": {
    producer: "embed-gif",
    artifact: "exports/verify/workflow-overview-slide/workflow-overview.pptx",
    manifest: "exports/verify/workflow-overview-slide/manifest.json",
    parameters: { embed: "original-bytes", loop: true, hold: "loop", slide: "24:7" },
    dependencies: [
      { path: "public/assets/skill0/physarum-growth.gif", role: "media" },
      { path: "components/demo-workflow/overview-films.tsx", role: "component" },
    ],
  },
  "wf-film-generative": {
    producer: "embed-gif",
    artifact: "exports/verify/workflow-overview-slide/workflow-overview.pptx",
    manifest: "exports/verify/workflow-overview-slide/manifest.json",
    parameters: { embed: "original-bytes", loop: true, hold: "loop", slide: "24:7" },
    dependencies: [
      { path: "public/assets/skill0/void-growth-2.gif", role: "media" },
      { path: "components/demo-workflow/overview-films.tsx", role: "component" },
    ],
  },
  "06-placement": {
    producer: "mp4-final-hold",
    artifact: "exports/verify/cluster-placement-hold/cluster-placement.pptx",
    manifest: "exports/verify/cluster-placement-hold/manifest.json",
    parameters: {
      embed: "original-bytes",
      loop: false,
      hold: "final-frame-overlay",
      quality: DEFAULT_VIDEO_QUALITY,
      qualityProfile: videoQualityProfile().id,
    },
    dependencies: [
      { path: "lib/demo-workflow/placement-reconstruction.ts", role: "animation-parameters" },
      { path: "components/demo-workflow/use-placement-reconstruction.ts", role: "component" },
      { path: "scripts/export/targets/video-quality.mjs", role: "quality" },
    ],
  },
  "08-renders": {
    producer: "image-sequence",
    artifact: "exports/verify/rendering-slide/rendering.pptx",
    manifest: "exports/verify/rendering-slide/manifest.json",
    parameters: { embed: "original-bytes", loop: false, hold: "final-image", fit: "contain", slide: "24:7" },
    dependencies: [
      { path: "public/rendering/catalogue.json", role: "data-revision" },
      { path: "components/demo-workflow/rendering-playback.tsx", role: "beat-list" },
      { path: "components/render/render-lab.tsx", role: "framing" },
    ],
  },
};

const KNOWN_MEDIA_CONTRACT = "living-morphologies-known-media-v1";
const KNOWN_KINDS = new Set(["gif", "webgl-sequence", "canvas-loop", "svg", "video", "simulation", "interactive", "slideshow"]);
const KNOWN_METHODS = new Set(["gif", "mp4", "image-sequence"]);

export async function buildCatalog(root) {
  const inventory = JSON.parse(await readFile(`${root}/exports/assets/inventory.json`, "utf8"));
  const pages = buildWorkflowPages();
  const media = inventory.presentationMedia?.items ?? [];
  const notes = [];
  const assets = [];

  const chapterDigest = hashJson(DEMO_CHAPTERS.map((chapter) => ({
    id: chapter.id,
    index: chapter.index ?? null,
    title: chapter.title,
    video: Boolean(chapter.video),
    pages: (chapter.pages ?? []).map((page) => ({ name: page.name, holdMs: page.holdMs ?? null })),
  })));
  const holdDigest = hashJson(pages.map((page) => ({ title: page.title, holdMs: sheetHoldMs(page.title) })));
  const spreads = await readFinalViewSpreads(root);
  const spreadDigest = hashJson(spreads.ok ? spreads.spreads : { error: spreads.reason });
  let selection = { selections: [] };
  try {
    selection = JSON.parse(await readFile(`${root}/data/skill3/final-selection.json`, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    notes.push("The Final View selection file is missing, so mounted geometry cannot be fingerprinted.");
  }

  for (const page of pages) {
    for (const family of ["pdf", "png"]) assets.push(await sheetAsset(root, inventory, page, family, chapterDigest, holdDigest, selection));
    if (page.id === "vertical" && page.title === "Final View") {
      if (spreads.ok) {
        for (const [index, spread] of spreads.spreads.entries()) {
          for (const family of ["pdf", "png"]) {
            assets.push(await sheetAsset(
              root,
              inventory,
              { ...page, title: `${page.title} — ${spread.label}` },
              family,
              chapterDigest,
              holdDigest,
              selection,
              {
                spread: spread.label,
                spreadIndex: index,
                spreadIds: spread.ids,
                digest: spreadDigest,
              },
            ));
          }
        }
      } else {
        for (const family of ["pdf", "png"]) {
          const base = await sheetAsset(root, inventory, page, family, chapterDigest, holdDigest, selection);
          assets.push({
            ...base,
            id: `${family}:${page.chapter}/Final View spreads`,
            title: "Final View spreads",
            page: "Final View spreads",
            coverage: "partial",
            reason: spreads.reason,
          });
        }
      }
    }
  }

  const notesPages = await buildDesignersNotesPages(root);
  const notesDigest = hashJson(notesPages.map((page) => ({
    id: page.id,
    title: page.title,
    route: page.route,
    kind: page.comparisonKind ?? null,
    plates: page.plates,
  })));
  for (const page of notesPages) {
    for (const family of ["pdf", "png"]) assets.push(await notesSheetAsset(root, page, family, notesDigest));
  }
  notes.push("Designer's Notes is a sibling sequence. Its captures are not Workflow chapters and are not members of the Workflow compile.");

  let renderingDerived = null;
  try {
    const sequence = await loadRenderingSequence(root);
    renderingDerived = hashJson({
      leadMs: sequence.leadMs,
      durationMs: sequence.durationMs,
      beats: sequence.beatCount,
      images: sequence.images.map((item) => ({
        id: item.id,
        file: item.media.file,
        order: item.order,
        category: item.category,
        showInPresentation: item.showInPresentation,
      })),
      spans: sequence.spans,
    });
  } catch (error) {
    notes.push(`The rendering sequence could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }

  let physarumFilm = null;
  try {
    const film = await loadPhysarumFilm(root);
    physarumFilm = { ...film, digest: hashJson(film.clips.map((clip) => ({ id: clip.id, at: clip.at, kind: clip.kind, end: film.filmEndSeconds }))) };
  } catch (error) {
    notes.push(`The Physarum sequence could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  const knownMedia = await loadKnownMedia();
  for (const item of media) {
    const known = knownMedia.records[item.id];
    if (!known) throw new Error(`No portable media record for ${item.id}.`);
    const verified = VERIFIED[item.id];
    const kindKnown = KNOWN_KINDS.has(item.kind);
    const methodKnown = KNOWN_METHODS.has(item.exportMethod);
    const dependencies = verified ? verified.dependencies.map((entry) => ({ ...entry })) : fileDependencies(item);
    const availableProducer = verified?.producer ?? producerForKind(item.kind);
    if (item.id === "08-renders" && renderingDerived) {
      dependencies.push({ path: "derived:rendering-sequence", role: "derived", sha256: renderingDerived });
    }
    const binding = verified ? null : bindMedia(item, item.id === "video-physarum" ? physarumFilm : null);
    let support = "unsupported";
    let coverage = "partial";
    let reason = unsupportedReason(item, kindKnown, methodKnown, availableProducer);
    if (verified && (item.id !== "08-renders" || renderingDerived)) {
      support = "verified";
      coverage = "complete";
      reason = known.note;
    } else if (verified && !renderingDerived) {
      reason = "The rendering sequence could not be derived from the catalogue and the beat list.";
    } else if (known.blocker) {
      support = "unsupported";
      coverage = "partial";
      reason = known.note;
      if (binding) dependencies.splice(0, dependencies.length, ...binding.dependencies);
    } else if (binding) {
      support = "bound";
      coverage = "partial";
      reason = known.note;
      dependencies.splice(0, dependencies.length, ...binding.dependencies);
    }
    assets.push({
      id: `media:${item.id}`,
      family: familyFor(item, verified),
      title: item.page,
      chapter: item.chapter,
      page: item.page,
      mediaId: item.id,
      kind: item.kind,
      exportMethod: item.exportMethod,
      source: item.source ?? null,
      support,
      coverage,
      producer: verified?.producer ?? binding?.producer ?? null,
      availableProducer,
      parameters: verified?.parameters ?? binding?.parameters ?? {
        loop: Boolean(item.loop),
        hold: item.powerpoint?.hold ?? null,
        exportMethod: item.exportMethod,
      },
      dependencies,
      artifact: verified?.artifact ?? null,
      manifest: verified?.manifest ?? null,
      quality: verified?.parameters?.quality ?? null,
      componentReadiness: known.componentReadiness,
      playbackVerification: known.playbackVerification,
      artifactValidity: verified?.artifact ? "unchecked" : "no-deliverable",
      reason,
    });
  }

  const workflowSheet = (asset) => asset.parameters?.sequence !== "designers-notes";
  const memberIds = assets.filter((asset) => workflowSheet(asset) && (asset.family === "pdf" || asset.family === "png" || asset.id.startsWith("media:"))).map((asset) => asset.id);
  assets.push({
    id: "compiled:workflow-pdf",
    family: "compiled-pdf",
    title: "Workflow PDF",
    support: "implemented",
    coverage: "partial",
    producer: "compile-pdf",
    parameters: { members: "current pdf sheets", order: "registry then discovered spreads", bookmarks: true },
    dependencies: [{ path: "lib/demo-workflow/chapters.ts", role: "chapter-structure" }],
    members: assets.filter((asset) => asset.family === "pdf" && workflowSheet(asset)).map((asset) => asset.id),
    reason: "A compiled PDF is current only when every member sheet is current.",
  });
  assets.push({
    id: "compiled:designers-notes-pdf",
    family: "compiled-pdf",
    title: "Designer's Notes PDF",
    support: "implemented",
    coverage: "partial",
    producer: "compile-pdf",
    parameters: { members: "statement and one capture per decision", order: "statement then decisions 01–08", bookmarks: true, sequence: "designers-notes" },
    dependencies: [{ path: DESIGNERS_NOTES_SOURCE, role: "content" }],
    members: assets.filter((asset) => asset.family === "pdf" && asset.parameters?.sequence === "designers-notes" && asset.parameters?.compile === true).map((asset) => asset.id),
    reason: "The compiled notes document contains the statement once and each decision once. It does not repeat an interactive sheet, and it is not part of the Workflow document.",
  });
  assets.push({
    id: "compiled:workflow-pptx",
    family: "compiled-pptx",
    title: "Workflow PowerPoint",
    support: "implemented",
    coverage: "partial",
    producer: "compile-pptx",
    parameters: { members: "current png backgrounds and verified media", order: "sheet order", playback: "existing slide assembler" },
    dependencies: [{ path: "scripts/export/targets/presentation-package.mjs", role: "component" }],
    members: memberIds,
    reason: "The deck is assembled only from current backgrounds and current media. A missing or unverified member stops the build.",
  });

  const inventoryPages = (inventory.chapters ?? []).flatMap((chapter) => (chapter.pages ?? []).map((page) => `${chapter.chapter}/${page.title}`));
  const spreadPages = assets.filter((asset) => asset.family === "pdf" && asset.parameters?.spread).map((asset) => `${asset.chapter}/${asset.page}`);
  const registryPages = pages.map((page) => `${page.chapter}/${page.title}`);
  const coveredPages = [...registryPages, ...spreadPages];
  const inventoryOnly = inventoryPages.filter((page) => !coveredPages.includes(page));
  const registryOnly = coveredPages.filter((page) => !inventoryPages.includes(page));
  if (inventoryOnly.length || registryOnly.length) {
    notes.push("The inventory page list and the covered sheet list differ. Sheet identity follows the chapter source plus the discovered Final View spreads.");
  }
  notes.push("Presentation media are discovered from the inventory audit. A graphic added in a component and not recorded there is outside this catalogue.");
  notes.push(spreads.ok
    ? "Final View spreads are discovered from the catalogue row source and are part of sheet coverage."
    : "Final View spreads could not be discovered, so those mounted pages stay explicitly uncertain.");

  return {
    assets,
    notes,
    structure: {
      registryPages: registryPages.length,
      inventoryPages: inventoryPages.length,
      inventoryOnly,
      registryOnly,
      mediaRecords: media.length,
      finalViewSpreads: spreads.ok ? spreads.spreads.map((item) => item.label) : [],
      finalViewSpreadDiscovery: spreads.ok ? "discovered" : "uncertain",
      designersNotes: notesPages.map((page) => page.id),
      chapterDigest,
      holdDigest,
      spreadDigest,
    },
    producers: producerCatalogue(),
  };
}

async function notesSheetAsset(root, page, family, digest) {
  const dependencies = [
    { path: DESIGNERS_NOTES_SOURCE, role: "content" },
    { path: "components/designers-notes/designers-notes.tsx", role: "component" },
    { path: "derived:designers-notes", role: "derived", sha256: digest },
  ];
  const gaps = [];
  for (const plate of page.plates ?? []) {
    const relative = `public${plate}`;
    try {
      await access(`${root}/${relative}`);
      dependencies.push({ path: relative, role: "media" });
    } catch {
      gaps.push(plate);
    }
  }
  return {
    id: `${family}:${page.chapter}/${page.title}`,
    family,
    title: page.title,
    chapter: page.chapter,
    page: page.title,
    kind: family,
    support: "implemented",
    coverage: gaps.length ? "partial" : "complete",
    producer: family === "pdf" ? "designers-notes-pdfs" : "designers-notes-pngs",
    parameters: {
      format: family,
      sequence: "designers-notes",
      compile: page.compile === true,
      notesId: page.id,
      frame: "1920x560",
      scale: family === "png" ? 4 : 1,
      comparisonKind: page.comparisonKind ?? null,
    },
    dependencies,
    reason: gaps.length
      ? `A comparison image is missing: ${gaps.join(", ")}`
      : "Designer's Notes sheet. It is not a Workflow chapter. No receipt is current until a verified export is promoted.",
  };
}

async function sheetAsset(root, inventory, page, family, chapterDigest, holdDigest, selection, spread) {
  const resolved = await dependenciesForSheet(root, inventory, page, spread ? { label: spread.spread, ids: spread.spreadIds } : null, selection);
  const dependencies = [
    { path: "lib/demo-workflow/chapters.ts", role: "chapter-structure" },
    { path: "scripts/export/playback.mjs", role: "hold" },
    { path: "derived:chapter-structure", role: "derived", sha256: chapterDigest },
    { path: "derived:sheet-holds", role: "derived", sha256: holdDigest },
    ...resolved.dependencies,
  ];
  if (spread) {
    dependencies.push(
      { path: FINAL_VIEW_SOURCE, role: "component" },
      { path: "data/skill3/final-selection.json", role: "data-revision" },
      { path: "derived:final-view-spreads", role: "derived", sha256: spread.digest },
    );
  }
  return {
    id: `${family}:${page.chapter}/${page.title}`,
    family,
    title: page.title,
    chapter: page.chapter,
    page: page.title,
    kind: family,
    support: "implemented",
    coverage: resolved.coverage,
    producer: family === "pdf" ? "workflow-pdfs" : "workflow-pngs",
    parameters: {
      format: family,
      holdMs: sheetHoldMs(page.title),
      scale: family === "png" ? 4 : 1,
      frame: "1920x560",
      ...(spread ? { spread: spread.spread, spreadIndex: spread.spreadIndex, spreadIds: spread.spreadIds } : {}),
    },
    dependencies,
    reason: resolved.gaps.length
      ? `Dependency coverage is incomplete: ${resolved.gaps.join(", ")}`
      : "The page component, resolved data files, and mounted geometry are fingerprinted. No receipt is current until a verified export is promoted.",
  };
}

async function loadKnownMedia() {
  const file = fileURLToPath(new URL("./known-media.json", import.meta.url));
  const parsed = JSON.parse(await readFile(file, "utf8"));
  if (parsed.contract !== KNOWN_MEDIA_CONTRACT) throw new Error("The known media record is not the current contract.");
  return parsed;
}

function familyFor(item, verified) {
  if (verified?.producer === "image-sequence" || item.exportMethod === "image-sequence") return "image-sequence";
  if (item.exportMethod === "gif" || item.kind === "gif") return "gif";
  if (item.exportMethod === "mp4" || item.kind === "video") return "mp4";
  return item.exportMethod || item.kind || "unknown";
}

function fileDependencies(item) {
  const dependencies = [];
  const component = String(item.sourceComponent ?? "").split(" ")[0];
  if (component.startsWith("components/") || component.startsWith("lib/") || component.startsWith("app/")) {
    dependencies.push({ path: component, role: "component" });
  }
  const source = String(item.source ?? "");
  if (/^(public|components|lib|app|data)\//.test(source) && !source.includes(" ")) {
    dependencies.push({ path: source, role: "media" });
  }
  return dependencies;
}

function unsupportedReason(item, kindKnown, methodKnown, availableProducer) {
  const shared = availableProducer ? ` Shared producer ${availableProducer} is ${PRODUCERS[availableProducer]?.status ?? "unregistered"}. This page is not bound to it.` : "";
  if (!kindKnown) return `The asset type "${item.kind}" is not a known export type.${shared}`;
  if (!methodKnown) return `The export method "${item.exportMethod}" has no producer.${shared}`;
  if ((item.kind === "video" || item.kind === "gif") && !/^(public|components|lib|app|data)\/\S+\.(gif|mp4|webm|png)$/.test(String(item.source ?? ""))) {
    return `The source is not one media file, so original-file retrieval does not cover it.${shared}`;
  }
  return `No verified page export exists for ${item.kind} exported as ${item.exportMethod}.${shared}`;
}
