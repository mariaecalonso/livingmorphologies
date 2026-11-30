import { DrawingPresentation } from "@/components/drawing/drawing-presentation";
import { DrawingStudio } from "@/components/drawing/drawing-studio";
import { labWorkspace } from "@/lib/site-map";

const workspace = labWorkspace("drawing");

export const metadata = {
  title: `${workspace.label} -+ Living Morphologies`,
};

export default async function DrawingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const slice = typeof params.slice === "string" ? params.slice : undefined;
  const drawing = typeof params.drawing === "string" ? params.drawing : undefined;
  if (params.mode === "present") return <DrawingPresentation initialDrawingId={drawing} />;
  return <DrawingStudio initialSliceId={slice} initialDrawingId={drawing} />;
}
