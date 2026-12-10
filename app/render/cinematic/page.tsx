import { Suspense } from "react";
import { CinematicShot } from "@/components/render/cinematic-shot";

export default function CinematicRenderPage() {
  return (
    <Suspense fallback={null}>
      <CinematicShot />
    </Suspense>
  );
}
