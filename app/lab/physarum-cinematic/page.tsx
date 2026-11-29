import { CinematicStage } from "./cinematic-stage";
import "./cinematic.css";

export const metadata = {
  title: "INTRODUCTION - Living Morphologies",
};

/** Full-screen cinematic master video. Ordered-sequence compositor stays available in ordered-sequence-stage.tsx. */
export default function CinematicIntroPage() {
  return <CinematicStage />;
}
