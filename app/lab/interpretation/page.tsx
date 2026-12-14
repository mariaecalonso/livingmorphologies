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

/** Old process, consolidation, junction, and comparison addresses now live on the Archived sheet. */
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
  if (legacyInterpretation(params)) {
    const next = new URLSearchParams();
    next.set("sheet", "interpretation");
    for (const [key, value] of Object.entries(params)) {
      if (value == null) continue;
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) next.append(key, item);
    }
    redirect(`/lab/archived?${next.toString()}`);
  }
  return <ChunkLab />;
}
