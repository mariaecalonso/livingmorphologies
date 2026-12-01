import { Suspense } from "react";
import { RenderPresentation, RenderStudio } from "@/components/render/render-lab";
import { labWorkspace } from "@/lib/site-map";

const workspace = labWorkspace("rendering");

export const metadata = {
  title: `${workspace.label} -+ Living Morphologies`,
};

export default async function RenderingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return (
    <Suspense fallback={null}>
      {params.mode === "present" ? <RenderPresentation /> : <RenderStudio />}
    </Suspense>
  );
}
