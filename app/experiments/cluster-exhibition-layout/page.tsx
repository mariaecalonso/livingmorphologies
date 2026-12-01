import { readFileSync } from "node:fs";
import path from "node:path";
import { ClusterExhibitionLayout } from "@/components/experiments/cluster-exhibition-layout";
import {
  buildExhibitionLayouts,
  exhibitionCache,
  prepareClusters,
  recommendLayout,
  uniformSizeStudy,
  type FootprintFile,
} from "@/lib/experiments/cluster-exhibition-layout";
import "./exhibition.css";

export const metadata = {
  title: "Cluster Exhibition Layout — Living Morphologies",
};

export const dynamic = "force-dynamic";

export default function ClusterExhibitionLayoutPage() {
  const model = exhibitionCache(() => {
    const file = JSON.parse(readFileSync(path.join(process.cwd(), "data", "experiments", "cluster-exhibition-layout", "footprints.json"), "utf8")) as FootprintFile;
    const clusters = prepareClusters(file);
    const layouts = buildExhibitionLayouts(clusters);
    return {
      clusters,
      layouts,
      study: uniformSizeStudy(clusters),
      recommendation: recommendLayout(layouts, clusters),
      scaleMmPerUnit: file.scaleMmPerUnit,
      previousExportMmPerUnit: file.previousExportMmPerUnit,
    };
  });
  return <ClusterExhibitionLayout model={model} />;
}
