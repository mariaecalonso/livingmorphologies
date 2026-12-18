/**
 * Active Lab screens for a later capture. Archived and superseded routes stay
 * in the registry and are not capture targets.
 *
 *   npx --yes tsx scripts/academic/lab-capture-registry.mjs --out <file>
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CINEMATIC_STAGE_ARCHIVED,
  CLIENT_LAB,
  CLUSTER_ARCHIVE,
  GROWTH_STAGE_ARCHIVED,
  SLICING_STAGE_ARCHIVED,
  LAB_WORKSPACES,
  PRESENTATION_DIAGRAMS,
  PROGRAM_CLUSTER_2_ARCHIVED,
} from "../../lib/site-map.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outFlag = process.argv.indexOf("--out");
const outFile = outFlag >= 0 ? path.resolve(process.argv[outFlag + 1]) : path.join(root, "scripts/academic/lab-capture-registry.json");

const states = {
  physarum: ["Translation board", "Run field", "Catalog selection"],
  optimization: ["Process playback", "Pareto catalog"],
  vertical: ["Process propagation", "Catalogue", "Final morphology spread"],
  clustering: ["Initial cluster", "Engines", "Catalog", "Refined mesh"],
  site: ["Site analysis layers", "Strategy volume", "Zoning volume"],
  hybrid: ["Process", "Production catalog", "Method"],
  "cluster-integration": ["Cluster placement reconstruction", "Habitable void", "Integrated massing"],
  interpretation: ["Floors and program", "Circulation", "Envelope and openings", "Structure", "Transform"],
  enclosure: ["Primary enclosure display"],
  slicing: ["Horizontal", "Longitudinal", "Transverse"],
  drawing: ["Current drawing sheet"],
  rendering: ["Presentation catalogue sequence"],
};

const active = [
  ...LAB_WORKSPACES.filter((workspace) => !(SLICING_STAGE_ARCHIVED && workspace.id === "slicing")).map((workspace) => ({
    id: workspace.id,
    label: workspace.label,
    status: "active",
    href: workspace.href,
    tabs: workspace.tabs.map((tab) => ({ href: tab.href, label: tab.label, results: Boolean(tab.results) })),
    states: states[workspace.id] ?? [],
    capture: "planned",
  })),
  {
    id: "client",
    label: CLIENT_LAB.label,
    status: "active",
    href: CLIENT_LAB.href,
    tabs: [],
    states: ["Client brief"],
    capture: "planned",
  },
];

const archived = [
  ...(SLICING_STAGE_ARCHIVED ? [{
    id: "slicing",
    label: "Slicing",
    status: "archived",
    href: "/lab/slicing",
    capture: "not-a-submission-target",
    note: "Off the stage bar. Route, saved slices, and drawing dependencies stay.",
  }] : []),
  {
    id: "presentation-diagrams",
    label: PRESENTATION_DIAGRAMS.label,
    status: "withdrawn",
    href: PRESENTATION_DIAGRAMS.href,
    capture: "not-a-submission-target",
    note: "Empty page. Redirects to Rendering. Not on the stage bar.",
  },
  {
    id: "program-cluster-2",
    label: CLUSTER_ARCHIVE.label,
    status: PROGRAM_CLUSTER_2_ARCHIVED ? "archived" : "active",
    href: CLUSTER_ARCHIVE.href,
    tabs: CLUSTER_ARCHIVE.tabs.map((tab) => ({ href: tab.href, label: tab.label })),
    capture: "not-a-submission-target",
  },
  {
    id: "hybrid-legacy-catalog",
    label: "Hybrid legacy catalog",
    status: "superseded",
    href: "/lab/hybrid/legacy/catalog",
    capture: "not-a-submission-target",
  },
  {
    id: "hybrid-legacy-final-catalog",
    label: "Hybrid legacy final catalog",
    status: "superseded",
    href: "/lab/hybrid/legacy/final-catalog",
    capture: "not-a-submission-target",
  },
  {
    id: "cinematic",
    label: "Cinematic intro",
    status: CINEMATIC_STAGE_ARCHIVED ? "archived" : "active",
    href: "/lab/physarum-cinematic",
    capture: "not-a-submission-target",
  },
  {
    id: "growth",
    label: "GROWTH",
    status: GROWTH_STAGE_ARCHIVED ? "archived" : "active",
    href: "/lab/physarum-study",
    capture: "not-a-submission-target",
  },
];

const registry = {
  contract: "living-morphologies-lab-capture-registry-v1",
  generatedAt: new Date().toISOString(),
  note: "Shared discovery list. The research exporter and the academic package can both read it. Capturing a row does not regenerate research data.",
  proportion: "24:7",
  active,
  archived,
};
await mkdir(path.dirname(outFile), { recursive: true });
await writeFile(outFile, `${JSON.stringify(registry, null, 2)}\n`);
console.log(JSON.stringify({ active: active.length, archived: archived.length, tabs: active.reduce((sum, item) => sum + item.tabs.length, 0) }));
console.log(outFile);
