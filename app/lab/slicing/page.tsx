import { SlicingLab } from "@/components/slicing/slicing-lab";
import { labWorkspace } from "@/lib/site-map";

const workspace = labWorkspace("slicing");

export const metadata = {
  title: `${workspace.label} -+ Living Morphologies`,
};

export default async function SlicingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const model = typeof params.model === "string" ? params.model : undefined;
  return <SlicingLab initialModel={model} />;
}
