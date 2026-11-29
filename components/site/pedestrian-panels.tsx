"use client";

import { AnalysisColumnFrame, siteRecord, type SiteFinding, type SiteObservation } from "./site-inputs";
import { PEDESTRIAN_SOURCES, type PedestrianStudy } from "@/lib/skill5/pedestrian";
import type { PedestrianReading } from "./pedestrian-reading";

export function PedestrianResults({
  reading,
  study,
  inputs,
  onRetain,
  onRemove,
  onLive,
}: {
  reading: PedestrianReading;
  study: PedestrianStudy;
  inputs: readonly SiteObservation[];
  onRetain: (finding: SiteFinding) => void;
  onRemove?: (id: string) => void;
  onLive: (findings: readonly SiteFinding[]) => void;
}) {
  const studyName = "Pedestrian Mobility";
  const countyRoutes = study.stations.filter((station) => station.routeFeet !== null);
  const accessFindings = [...study.waterfrontAccess, ...study.cityAccess].map((contact) => siteRecord({
    id: `pedestrian:access:${contact.label}`,
    study: studyName,
    kind: "access",
    title: contact.label,
    quantities: [{ id: "gap", value: contact.gapFeet, unit: "ft" }],
    geometry: {
      type: "segment",
      from: { role: "sidewalk", x: contact.walkX, z: contact.walkZ },
      to: { role: "parcel-edge", x: contact.boundaryX, z: contact.boundaryZ },
    },
    settings: [
      { id: "mode", value: "Parcel contacts" },
      { id: "sidewalk", value: contact.name },
      { id: "side", value: contact.side },
    ],
    source: {
      name: "Miami-Dade DTPW sidewalk inventory",
      retrieved: PEDESTRIAN_SOURCES.retrieved,
      detail: `Miami-Dade DTPW sidewalk inventory, retrieved ${PEDESTRIAN_SOURCES.retrieved}. The gap is the measured distance to the parcel boundary.`,
    },
    reliability: "Unverified. A gap is not a built path or a confirmed entrance.",
    gaps: ["The sidewalk feature id is not stored on the contact."],
  }));
  const networkFinding = siteRecord({
    id: "pedestrian:network:county",
    study: studyName,
    kind: "network",
    title: "County sidewalk network",
    quantities: [
      { id: "length", value: study.countyFeet, unit: "ft" },
      { id: "sidewalks", value: study.countyCount, unit: "count" },
      { id: "routes", value: countyRoutes.length, unit: "count" },
    ],
    geometry: { type: "none", reason: "The county total is the length of many sidewalks. It is not one path." },
    settings: [{ id: "mode", value: "County sidewalk network" }],
    source: {
      name: "Miami-Dade DTPW sidewalk inventory",
      retrieved: PEDESTRIAN_SOURCES.retrieved,
      detail: `Miami-Dade DTPW sidewalk inventory, retrieved ${PEDESTRIAN_SOURCES.retrieved}.`,
    },
    reliability: "County lines are verified. The total is not a route to one station.",
    gaps: ["No single path is stored for the county total."],
  });
  const findings = [networkFinding, ...accessFindings];
  return (
    <AnalysisColumnFrame title="Pedestrian Mobility : Results" findings={findings} gap={null} inputs={inputs} onRetain={onRetain} onRemove={onRemove} onLive={onLive}>
      <div className="site-walk-results">
        <div className="site-view-bars site-walk-qual">
          <p>Estimated from mapped streets and sidewalk contacts. Not a pedestrian count or a confirmed entrance.</p>
          {reading.indicators.map((item) => (
            <div key={item.id}>
              <span>{item.label}</span>
              <i><b style={{ width: `${Math.round(item.score * 100)}%` }} /></i>
              <strong>{item.rating}</strong>
            </div>
          ))}
        </div>
        <section className="site-walk-takeaways">
          <h3>Key takeaways</h3>
          <ul>
            {reading.takeaways.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </section>
      </div>
    </AnalysisColumnFrame>
  );
}
