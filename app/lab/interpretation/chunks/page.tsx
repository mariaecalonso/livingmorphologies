import { ChunkLab } from "@/components/interpretation/chunk-lab";
import { labWorkspace } from "@/lib/site-map";

const workspace = labWorkspace("interpretation");

export const metadata = {
  title: `${workspace.label} -+ Living Morphologies`,
};

/** Alias of the Architectural Interpretation stage. The stage bar opens /lab/interpretation. */
export default function InterpretationChunksPage() {
  return <ChunkLab />;
}
