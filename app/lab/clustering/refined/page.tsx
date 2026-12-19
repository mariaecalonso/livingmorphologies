import { RefineSheet } from "@/components/clustering/lab-sheets";
import { labWorkspace } from "@/lib/site-map";

const workspace = labWorkspace("clustering");

/** Refine stays at this route. It is no longer an Initial Cluster navigation tab. */
export const metadata = {
  title: `Refine -+ ${workspace.label} -+ Living Morphologies`,
};

export default function RefinedClusteringPage() {
  return <RefineSheet />;
}
