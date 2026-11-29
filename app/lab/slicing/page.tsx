import { SlicingLab } from "@/components/slicing/slicing-lab";
import { labWorkspace } from "@/lib/site-map";

const workspace = labWorkspace("slicing");

export const metadata = {
  title: `${workspace.label} -+ Living Morphologies`,
};

export default function SlicingPage() {
  return <SlicingLab />;
}
