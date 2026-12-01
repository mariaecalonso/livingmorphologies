import { readFileSync } from "node:fs";
import {
  buildExhibitionLayouts,
  evaluateLayout,
  layoutStats,
  prepareClusters,
  recommendLayout,
  uniformSizeStudy,
  type FootprintFile,
} from "../lib/experiments/cluster-exhibition-layout";

const file = JSON.parse(readFileSync("data/experiments/cluster-exhibition-layout/footprints.json", "utf8")) as FootprintFile;
const clusters = prepareClusters(file);
const layouts = buildExhibitionLayouts(clusters);
for (const layout of layouts) {
  const stats = layoutStats(layout, clusters);
  const warnings = evaluateLayout(layout, clusters);
  console.log("\n==", layout.title, "==");
  console.log(layout.summary);
  console.log("sheets", stats.sheetCount, "util", `${Math.round(stats.utilization * 100)}%`, "area in2", (stats.sheetArea / (25.4 * 25.4)).toFixed(0));
  for (const sheet of stats.sheets) {
    console.log(" ", sheet.widthIn, "x", sheet.heightIn, "in", `${Math.round(sheet.utilization * 100)}%`);
  }
  console.log("warnings", warnings.length);
  for (const warning of warnings.slice(0, 8)) console.log(" -", warning.kind, warning.message);
}
console.log("\nUNIFORM");
for (const row of uniformSizeStudy(clusters)) {
  console.log(row.sizeId, "sheets", row.sheets, "util", row.utilization === null ? "-" : `${Math.round(row.utilization * 100)}%`, "unfit", row.unfit.join(", ") || "none");
}
console.log("\nRECOMMEND");
console.log(recommendLayout(layouts, clusters));
