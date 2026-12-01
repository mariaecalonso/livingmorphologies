import { PRESENTATION_DIAGRAMS } from "@/lib/site-map";
import "./presentation-diagrams.css";

export const metadata = {
  title: `${PRESENTATION_DIAGRAMS.label} -+ Living Morphologies`,
};

export default function PresentationDiagramsPage() {
  return (
    <main className="presentation-diagrams">
      <h1>{PRESENTATION_DIAGRAMS.label}</h1>
    </main>
  );
}
