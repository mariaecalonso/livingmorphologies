import { ProcessStage } from "@/components/interpretation/process-stage";
import { ConsolidationView } from "@/components/interpretation/consolidation-view";
import { FormComparison } from "@/components/interpretation/form-comparison";
import { JunctionStudy } from "@/components/interpretation/junction-study";
import { labWorkspace } from "@/lib/site-map";

const workspace = labWorkspace("interpretation");

export const metadata = {
  title: `${workspace.label} -+ Living Morphologies`,
};

export default async function ArchitecturalInterpretationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  if (params.view === "consolidation") return <ConsolidationView />;
  if (params.study === "junction") return <JunctionStudy />;
  if (params.study === "compare") return <FormComparison />;
  return <ProcessStage />;
}
