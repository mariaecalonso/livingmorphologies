import { redirect } from "next/navigation";
import { ChunkLab } from "@/components/interpretation/chunk-lab";
import { labWorkspace } from "@/lib/site-map";

const workspace = labWorkspace("interpretation");

export const metadata = {
  title: `${workspace.label} -+ Living Morphologies`,
};

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/** Old process, consolidation, junction, and comparison addresses. */
function legacyInterpretation(params: Record<string, string | string[] | undefined>) {
  const view = first(params.view);
  const study = first(params.study);
  return view === "consolidation" || study === "junction" || study === "compare";
}

export default async function ArchitecturalInterpretationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  // This branch's Archived sheet has no interpretation sheet. Unknown sheets
  // rewrite to compatibility, so these addresses stay on Chunk Lab.
  if (legacyInterpretation(params)) redirect("/lab/interpretation");
  return <ChunkLab />;
}
