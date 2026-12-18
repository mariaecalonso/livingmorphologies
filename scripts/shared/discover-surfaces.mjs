/**
 * Surface list for both export systems.
 * Designer's Notes remains in the inventory as withdrawn when DESIGNERS_NOTES_WITHDRAWN.
 * activeCaptureTargets is the website capture set and does not include withdrawn notes.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  CINEMATIC_STAGE_ARCHIVED,
  CLIENT_LAB,
  CLUSTER_ARCHIVE,
  DESIGNERS_NOTES_WITHDRAWN,
  GROWTH_STAGE_ARCHIVED,
  SLICING_STAGE_ARCHIVED,
  HOME_RAIL,
  LAB_WORKSPACES,
  PRESENTATION_DIAGRAMS,
  PROGRAM_CLUSTER_2_ARCHIVED,
  WEBSITE_SECTIONS_ARCHIVED,
} from "../../lib/site-map.ts";
import { buildWorkflowPages } from "../export/registry.mjs";
import { buildDesignersNotesPages } from "../export/designers-notes-registry.mjs";
import { readFinalViewSpreads } from "../export/system/spreads.mjs";

const BUTTON = /<button\b[^>]*>\s*([A-Za-z][^<{]{1,40}?)\s*<\/button>/g;

export async function discoverSurfaces(root) {
  const siteMap = await readFile(path.join(root, "lib/site-map.ts"), "utf8");
  const archivedHome = objectsIn(siteMap, "HOME_RAIL_ARCHIVED").map((item) => ({
    ...item,
    family: "home",
    status: WEBSITE_SECTIONS_ARCHIVED ? "archived" : "active",
  }));
  const home = HOME_RAIL.map((item) => ({
    id: item.id,
    label: item.label,
    route: item.href,
    family: "home",
    status: "active",
  }));
  const workflowPages = buildWorkflowPages();
  const spreads = await readFinalViewSpreads(root);
  const workflow = workflowPages.map((page) => ({
    id: `${page.folder}/${page.title}`,
    label: page.title,
    route: page.route,
    family: "workflow",
    status: "active",
    chapter: page.chapter,
  }));
  if (spreads.ok) {
    const finalView = workflowPages.find((page) => page.title === "Final View");
    for (const spread of spreads.spreads) {
      workflow.push({
        id: `final-view/${spread.label}`,
        label: spread.label,
        route: finalView?.route ?? "/#demo-workflow",
        family: "workflow",
        status: "active",
        parent: "Final View",
      });
    }
  }
  let notes = [];
  let notesError = null;
  try {
    notes = (await buildDesignersNotesPages(root)).map((page) => ({
      id: page.id,
      label: page.title,
      route: page.route,
      family: "designers-notes",
      status: DESIGNERS_NOTES_WITHDRAWN ? "withdrawn" : "active",
      academicStatement: page.id === "notes-01" ? "student-authored" : "candidate",
    }));
  } catch (error) {
    notesError = error instanceof Error ? error.message : String(error);
  }
  const known = new Set();
  const labs = [];
  for (const workspace of LAB_WORKSPACES) {
    const tabs = workspace.tabs.length ? workspace.tabs : [{ href: workspace.href, label: workspace.label }];
    for (const tab of tabs) {
      known.add(routePath(tab.href));
      labs.push({
        id: `${workspace.id}/${tab.label}`,
        label: `${workspace.label} / ${tab.label}`,
        route: tab.href,
        family: "lab",
        status: workspace.id === "slicing" && SLICING_STAGE_ARCHIVED ? "archived" : "active",
        workspace: workspace.id,
        states: await buttonStates(root, tab.href),
      });
    }
  }
  known.add(routePath(CLIENT_LAB.href));
  labs.push({ id: "client", label: CLIENT_LAB.label, route: CLIENT_LAB.href, family: "lab", status: "active", states: [] });
  known.add(routePath(PRESENTATION_DIAGRAMS.href));
  labs.push({
    id: "presentation-diagrams",
    label: PRESENTATION_DIAGRAMS.label,
    route: PRESENTATION_DIAGRAMS.href,
    family: "lab",
    status: "withdrawn",
    states: [],
  });
  for (const tab of CLUSTER_ARCHIVE.tabs) {
    known.add(routePath(tab.href));
    labs.push({
      id: `archived/${tab.label}`,
      label: tab.label,
      route: tab.href,
      family: "lab",
      status: PROGRAM_CLUSTER_2_ARCHIVED ? "archived" : "active",
    });
  }
  const legacy = [
    { id: "hybrid-legacy-catalog", route: "/lab/hybrid/legacy/catalog", status: "superseded" },
    { id: "hybrid-legacy-final", route: "/lab/hybrid/legacy/final-catalog", status: "superseded" },
    { id: "cinematic", route: "/lab/physarum-cinematic", status: CINEMATIC_STAGE_ARCHIVED ? "archived" : "active" },
    { id: "growth", route: "/lab/physarum-study", status: GROWTH_STAGE_ARCHIVED ? "archived" : "active" },
  ];
  for (const item of legacy) {
    known.add(routePath(item.route));
    labs.push({ ...item, label: item.id, family: "lab" });
  }
  for (const route of await labPageRoutes(root)) {
    if (known.has(route)) continue;
    labs.push({ id: route, label: route, route, family: "lab", status: route.includes("/legacy/") ? "superseded" : "experimental" });
  }
  const surfaces = [...home, ...archivedHome, ...workflow, ...notes, ...labs];
  return {
    contract: "living-morphologies-surface-discovery-v1",
    generatedAt: new Date().toISOString(),
    notesError,
    spreadDiscovery: spreads.ok ? "complete" : spreads.reason,
    counts: countBy(surfaces, "family"),
    statusCounts: countBy(surfaces, "status"),
    surfaces,
  };
}

export function activeCaptureTargets(discovery) {
  return discovery.surfaces.filter((item) => item.status === "active" || item.status === "active-presentation");
}

async function labPageRoutes(root) {
  const base = path.join(root, "app", "lab");
  const routes = [];
  async function walk(dir) {
    let entries = [];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name === "page.tsx") {
        const route = `/${path.relative(path.join(root, "app"), dir).replace(/\\/g, "/")}`;
        routes.push(route);
      }
    }
  }
  await walk(base);
  return routes;
}

async function buttonStates(root, href) {
  const route = routePath(href);
  const pageFile = path.join(root, "app", `${route === "/" ? "" : route.slice(1)}`, "page.tsx");
  let source = "";
  try { source = await readFile(pageFile, "utf8"); } catch { return []; }
  const imported = source.match(/from ["']@\/components\/([^"']+)["']/);
  const extra = imported ? path.join(root, "components", `${imported[1]}.tsx`) : "";
  const texts = [...labels(source)];
  if (extra) {
    try { texts.push(...labels(await readFile(extra, "utf8"))); } catch { /* the page is the state source */ }
  }
  return [...new Set(texts)].slice(0, 12);
}

function labels(source) {
  return [...source.matchAll(BUTTON)].map((match) => match[1].replace(/\s+/g, " ").trim());
}

function objectsIn(source, constName) {
  const block = source.split(`const ${constName}`)[1]?.split("];")[0] ?? "";
  const found = [];
  for (const match of block.matchAll(/href:\s*"([^"]+)"[\s\S]*?id:\s*"([^"]+)"[\s\S]*?label:\s*"([^"]+)"/g)) {
    found.push({ id: match[2], route: match[1], label: match[3] });
  }
  return found;
}

function routePath(href) {
  return href.split("?")[0].split("#")[0] || "/";
}

function countBy(items, key) {
  const counts = {};
  for (const item of items) counts[item[key]] = (counts[item[key]] ?? 0) + 1;
  return counts;
}
