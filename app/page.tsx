import { HomePage } from "@/components/home-page";
import type { LabDemoMedia } from "@/lib/home-lab-demo-chapters";
import { WEBSITE_SECTIONS_ARCHIVED } from "@/lib/site-map";

export const metadata = {
  title: "Home · Living Morphologies",
};

export default async function Home() {
  if (WEBSITE_SECTIONS_ARCHIVED) return <HomePage />;
  const { HomeArchivedSections } = await import("@/components/home-archived-sections");
  const { loadHomeResultPlates } = await import("@/lib/home-result-plates");
  const { default: presentation } = await import("@/public/demo/home/presentation.json");
  return (
    <HomePage
      archived={(
        <HomeArchivedSections
          plates={loadHomeResultPlates()}
          demo={presentation.labDemo as LabDemoMedia}
        />
      )}
    />
  );
}
