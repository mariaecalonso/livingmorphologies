import { PreviewSheet } from "@/components/drawing/preview-sheet";
import { DownstreamLab } from "@/components/pipeline/downstream-lab";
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
  const framed = params.wall === "1" || params.frame === "1";
  return (
    <DownstreamLab stage="drawing">
      <PreviewSheet sliceId={slice} drawingId={drawing} framed={framed} />
    </DownstreamLab>
  );
}
