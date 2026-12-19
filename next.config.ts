import type { NextConfig } from "next";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import selection from "./data/skill3/final-selection.json";

type SelectedRow = {
  archetypeId: string;
  candidateId: number;
  continuationId: string;
};

const selected = selection.selections as SelectedRow[];

/** Files the Lab reads at request time. Historical archives stay excluded. */
function productionDataFiles() {
  const files = [
    "data/skill2/pareto-catalog/selections.json",
    "data/skill3/process-replay/vertical-void-351-N24.json",
  ];
  for (const row of selected) {
    const mesh = `${row.archetypeId}-${row.candidateId}-${row.continuationId}.json`;
    files.push(
      `data/experiments/carved-mass-solidified/${mesh}`,
      `data/experiments/carved-mass-solidified/metrics/${mesh}`,
      `data/semantic-runs/${row.archetypeId}/z0/${row.candidateId}.bin`,
      `data/semantic-runs/${row.archetypeId}/z0/${row.candidateId}.json`,
      `data/semantic-catalogs/${row.archetypeId}/catalog.json`,
    );
  }
  return files;
}

/** Every solidified file except the 15 selected meshes and their metric records. */
function excludedSolidified() {
  const root = path.join(process.cwd(), "data", "experiments", "carved-mass-solidified");
  const keep = new Set(selected.map((row) => `${row.archetypeId}-${row.candidateId}-${row.continuationId}.json`));
  const excluded: string[] = [];
  if (!existsSync(root)) return excluded;
  for (const name of readdirSync(root)) {
    if (name === "metrics" || keep.has(name)) continue;
    const full = path.join(root, name);
    const suffix = statSync(full).isDirectory() ? "/**" : "";
    excluded.push(`data/experiments/carved-mass-solidified/${name}${suffix}`);
  }
  const metrics = path.join(root, "metrics");
  if (!existsSync(metrics)) return excluded;
  for (const name of readdirSync(metrics)) {
    if (!keep.has(name)) excluded.push(`data/experiments/carved-mass-solidified/metrics/${name}`);
  }
  return excluded;
}

const productionData = productionDataFiles();

const selectedDrawings = new Set(
  selected.map((row) => `data/skill2/pareto-catalog/${row.archetypeId}/drawings/${row.candidateId}.png`),
);

/** Pareto drawings other than the fifteen selected candidates. The catalog route still reads the rest. */
const unselectedParetoDrawings = listFiles("data/skill2/pareto-catalog").filter(
  (file) => file.includes("/drawings/") && file.endsWith(".png") && !selectedDrawings.has(file),
);

/** Catalog plates and previews. The fifteen catalog.json records stay with the selected meshes. */
const semanticCatalogMedia = listFiles("data/semantic-catalogs").filter((file) => !file.endsWith("/catalog.json"));

/** Pose archive drawings. The fifteen run.json files stay. The evolution catalog route still reads the drawings. */
const poseArchiveDrawings = listFiles("data/evolution").filter(
  (file) => file.includes("/archive/") && file.endsWith(".png"),
);

/**
 * Experimental carved-mass files, unselected Pareto drawings, semantic catalog plates, and pose archive drawings.
 * Form, Cap, and Choose read the selected solidified meshes, semantic z0 snapshots, catalog.json, and the fifteen pose run.json files.
 * The carved-mass dataset route keeps its own files.
 */
const verticalArchiveExcludes = [
  ...listFiles("data/experiments/carved-mass"),
  ...unselectedParetoDrawings,
  ...semanticCatalogMedia,
  ...poseArchiveDrawings,
];

function relative(full: string) {
  return path.relative(process.cwd(), full).replace(/\\/g, "/");
}

function listFiles(directory: string) {
  const root = path.join(process.cwd(), directory);
  const files: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else files.push(relative(full));
    }
  };
  walk(root);
  return files;
}

/** Stored Vertical Void 351 N24 generation replay. This folder has no other continuations. */
const generationFiles = listFiles("data/experiments/process-generation/vertical-void-351/N24");

/** Stored Vertical Void 351 N24 formation readings. The other archetypes have none. */
const formFiles = listFiles("data/experiments/process-form/vertical-void-351/N24");

/** Official open, capped, and the one adapted reading used by Form, Cap, Choose, and the catalogue. */
function officialHybridFiles() {
  const files: string[] = [];
  for (const row of selected) {
    const folder = `${row.archetypeId}-${row.candidateId}`;
    const name = `${row.continuationId}.json`;
    files.push(
      `data/experiments/criteria-hybrid/${folder}/${name}`,
      `data/experiments/criteria-hybrid-capped/${folder}/${name}`,
    );
    if (row.archetypeId === "inserted-horizontal-plate") {
      files.push(`data/experiments/criteria-hybrid-ihp-adapted/${folder}/${name}`);
    }
  }
  return files;
}

const hybridFiles = officialHybridFiles();

/** All stored open readings. This tree is served only by the criteria-hybrid route. */
const openFiles = listFiles("data/experiments/criteria-hybrid");

const officialCappedAndAdapted = hybridFiles.filter(
  (file) => !file.startsWith("data/experiments/criteria-hybrid/"),
);

/** Files inside one reading tree that the Lab does not serve. */
function excludedExcept(directory: string, keep: Set<string>) {
  return listFiles(directory).filter((file) => !keep.has(file));
}

const hybridKeep = new Set(hybridFiles);
const keptOffSharedFunctions = [...generationFiles, ...formFiles, ...hybridFiles, ...openFiles];
const presentationMedia = [
  "app/lab/physarum-video/clips/**",
  "public/physarum-forage.mp4",
  "public/physarum-opening-recording.mp4",
  "public/physarum-detail.mp4",
  "public/physarum-organism-intro-candidate.mp4",
  "public/physarum-organism-intro.mp4",
  "public/physarum-organism-intro-revision.mp4",
];
const keptOffTracedRoutes = [...keptOffSharedFunctions, ...presentationMedia];

const nextConfig: NextConfig = {
  serverExternalPackages: ["manifold-3d"],
  experimental: {
    // Hobby default is 2 vCPU / 8 GB. A separate webpack worker was SIGKILL’d there
    // (5bebb5de and 98b3cdd2). Compile in-process under the 6 GB heap instead.
    webpackBuildWorker: false,
    webpackMemoryOptimizations: true,
    cpus: 1,
  },
  webpack: (config, { isServer, dev, webpack }) => {
    config.parallelism = 1;
    if (!dev) {
      config.cache = false;
      if (config.optimization) config.optimization.minimize = true;
    }
    if (!isServer) {
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(/^node:/, (resource: { request: string }) => {
          resource.request = resource.request.replace(/^node:/, "");
        }),
      );
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        module: false,
        path: false,
        url: false,
      };
    }
    return config;
  },
  agentRules: false,
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  devIndicators: false,
  // Unset in normal dev and start. An isolated production check can set LM_NEXT_DIST_DIR.
  distDir: process.env.LM_NEXT_DIST_DIR || ".next",
  typescript: {
    ignoreBuildErrors: process.env.LM_NEXT_DIST_DIR === ".next-render-audit",
  },
  outputFileTracingIncludes: {
    "/api/rendering/catalogue": ["public/rendering/catalogue.json"],
    "/api/rendering/media/[id]": ["public/rendering/catalogue.json"],
    "/lab/vertical": productionData,
    "/api/vertical/[[...path]]": productionData,
    "/api/vertical/z0": productionData,
    "/api/skill4/handoff": productionData,
    "/api/vertical/process-generation": generationFiles,
    "/api/vertical/process-form": formFiles,
    "/api/vertical/experiments/criteria-hybrid": [...openFiles, ...officialCappedAndAdapted],
    "/api/documentation/catalogue": [
      "data/skill5/evaluated-slices.json",
      "data/skill5/drawings.json",
      "data/drawing/**",
      "data/interpretation/smoothed-morphology.json",
      "data/interpretation/spaces-draft.json",
      "data/interpretation/room-locations.json",
      "data/interpretation/lab/chunks.json",
      "data/interpretation/lab/boundary-config.json",
      "data/skill5/cluster-assemblies.json",
    ],
    "/api/slicing/evaluated-slices": [
      "data/skill5/evaluated-slices.json",
      "data/interpretation/smoothed-morphology.json",
      "data/interpretation/spaces-draft.json",
      "data/skill5/cluster-assemblies.json",
    ],
    "/api/slicing/evaluated-slices/[sliceId]": [
      "data/skill5/evaluated-slices.json",
      "data/skill5/drawings.json",
      "data/interpretation/smoothed-morphology.json",
      "data/interpretation/spaces-draft.json",
      "data/skill5/cluster-assemblies.json",
    ],
    "/api/drawing/records": ["data/skill5/drawings.json", "data/skill5/drawing-artifacts/**", "data/skill5/drawing-overlays/**"],
    "/api/drawing/sheet": ["data/skill5/drawings.json", "data/skill5/drawing-artifacts/**", "data/skill5/drawing-overlays/**", "data/skill5/evaluated-slices.json"],
    "/api/interpretation/lab": [
      "data/interpretation/lab/chunks.json",
      "data/interpretation/lab/boundary-config.json",
      "data/interpretation/lab/building-footprints.json",
      "data/interpretation/lab/chunk-1-final/manifest.json",
      "data/interpretation/lab/chunk-2-final/manifest.json",
      "data/interpretation/lab/chunk-3-final/manifest.json",
      "data/skill5/cluster-assemblies.json",
    ],
    "/api/interpretation/lab/mesh": [
      "data/interpretation/lab/chunks.json",
      "data/interpretation/lab/boundary-config.json",
      "data/skill5/cluster-assemblies.json",
    ],
    "/api/enclosure/bodies": [
      "data/skill5/cluster-assemblies.json",
      "data/skill5/.enclosure-cache/display-bodies-v13-fidelity.json.gz",
      "data/skill5/.enclosure-cache/display-bodies-v13-fidelity.key",
      "data/skill5/.enclosure-cache/display-bodies-v13-fidelity-void.json.gz",
      "data/skill5/.enclosure-cache/display-bodies-v13-fidelity-void.key",
      "data/skill5/.enclosure-cache/habitable-void-mesh-v1.json",
    ],
    "/api/enclosure/substrate": [
      "data/skill5/cluster-assemblies.json",
      "data/skill5/.enclosure-cache/substrate-packed-v1.json.gz",
      "data/skill5/.enclosure-cache/substrate-packed-v1.key",
      "data/skill5/.enclosure-cache/test-substrate-v1.json",
      "data/skill5/.enclosure-cache/program-openness-v1.json",
      "data/skill5/.enclosure-cache/surface-span-v1.json",
      "data/skill5/.enclosure-cache/habitable-void-mesh-v1.json",
    ],
    "/api/demo/interpretation-process": [
      "data/skill5/cluster-assemblies.json",
      "data/skill5/herald-site.json",
      "data/skill5/.void-cache/098f48dc5827c19f42f836eccc256976d0cd0564.json",
      "data/skill5/.void-cache/pose-76e5e96f15f6be6cabef9435648d78450203ea9b.json",
    ],
    "/api/slicing/preview": [
      "data/skill5/evaluated-slices.json",
      "data/skill5/cluster-assemblies.json",
    ],
    "/api/slicing/evaluate": [
      "data/skill5/cluster-assemblies.json",
    ],
    "/api/demo/interpretation-drawings": [
      "data/skill5/cluster-assemblies.json",
    ],
    "/api/skill4/final-clusters": ["data/skill4/final-clusters-catalog.json"],
    "/api/skill4/display-still": ["data/skill4/final-clusters-catalog.json", "data/skill4/display-stills/**"],
    "/api/skill4/finished-mesh": ["data/skill4/final-clusters-catalog.json"],
  },
  outputFileTracingExcludes: {
    "*": [
      "data/**/*.png",
      "public/demo/**",
      "public/skill4/**",
      "public/shared-catalog/**",
      "public/assets/**",
      "public/references/**",
      "exports/**",
      "tmp/**",
      "config/**",
      "data/filament-cache/**",
      "data/analysis/**",
      "data/semantic-catalogs/**/previews/**",
      "data/semantic-catalogs/**/plates/**",
      "data/experiments/carved-mass/**",
      "data/experiments/criteria-hybrid-capped-audit/**",
      "data/experiments/criteria-hybrid-ihp-adapted-audit/**",
      ...excludedExcept("data/experiments/criteria-hybrid-capped", hybridKeep),
      ...excludedExcept("data/experiments/criteria-hybrid-ihp-adapted", hybridKeep),
      "data/experiments/criteria-hybrid-shrinkwrapped/**",
      "data/experiments/criteria-hybrid-shrinkwrapped-audit/**",
      "data/experiments/criteria-hybrid-thickened/**",
      "data/experiments/criteria-hybrid-thickened-audit/**",
      "data/skill2/pareto-catalog/*/**",
      "data/skill3/published-lobby/**",
      // Finished shell stays in Git for local work. Production delivery is the
      // gzip copy under public/enclosure-final-v1, not a serverless bundle.
      "data/skill5/.enclosure-cache/final-display-shell-v1/**",
      "data/interpretation/**",
      "data/skill4/final-clusters/**",
      "data/interpretation/smoothed-parts/**",
      ...excludedSolidified(),
    ],
    "/lab/vertical": [...keptOffTracedRoutes, ...verticalArchiveExcludes],
    "/api/vertical/[[...path]]": [...keptOffTracedRoutes, ...verticalArchiveExcludes],
    "/api/vertical/z0": [...keptOffTracedRoutes, ...verticalArchiveExcludes],
    "/api/vertical/z0/field": keptOffTracedRoutes,
    "/api/evolution": keptOffTracedRoutes,
    "/api/filament": keptOffTracedRoutes,
    "/api/vertical/catalogue-readiness": openFiles,
    "/api/skill4/handoff": openFiles,
    "/api/vertical/process-generation": openFiles,
    "/api/vertical/process-form": openFiles,
    "/api/vertical/experiments/criteria-hybrid": [...generationFiles, ...formFiles],
  },
};

export default nextConfig;
