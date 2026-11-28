import { HomeLabDemo } from "@/components/home-lab-demo";
import { HomeResults } from "@/components/home-results";
import { HomeSite } from "@/components/home-site";
import type { LabDemoMedia } from "@/lib/home-lab-demo-chapters";
import type { HomeResultPreview, HomeResultSkill } from "@/lib/home-results";

function Heading({ title }: { title: string }) {
  return (
    <header className="home-section-heading">
      <h2 className="home-overview-title">{title}</h2>
    </header>
  );
}

/** Results, Site, and Lab Demo. Mounted only when WEBSITE_SECTIONS_ARCHIVED is false. */
export function HomeArchivedSections({
  plates,
  demo,
}: {
  plates: Partial<Record<HomeResultSkill["id"], readonly HomeResultPreview[]>>;
  demo: LabDemoMedia;
}) {
  return (
    <>
      <section className="home-overview" id="results" data-rail-target="results">
        <Heading title="Results" />
        <HomeResults plates={plates} />
      </section>
      <section className="home-overview" id="site" data-rail-target="site">
        <Heading title="Site" />
        <HomeSite />
      </section>
      <section className="home-overview" id="lab-demo" data-rail-target="lab-demo">
        <Heading title="Lab Demo" />
        <HomeLabDemo src={demo.src} poster={demo.poster} />
      </section>
    </>
  );
}
