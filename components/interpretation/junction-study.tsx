"use client";

import { useEffect, useState } from "react";
import { JunctionFrames, type JunctionPayload } from "@/components/interpretation/junction-frames";
import styles from "./junction-study.module.css";

export function JunctionStudy() {
  const [study, setStudy] = useState<JunctionPayload | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    void fetch("/api/interpretation/junction-study", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json() as JunctionPayload & { error?: string };
        if (!response.ok) throw new Error(body.error || "The junction study could not be built.");
        if (live) setStudy(body);
      })
      .catch((caught: unknown) => {
        if (live) setError(caught instanceof Error ? caught.message : "The junction study could not be built.");
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className={styles.host}>
      <div className={styles.frame}>
        <header className={styles.bar}>
          <span className={styles.label}>Junction study</span>
          <span className={styles.note}>Experimental. A07 and the pipeline records stay unchanged.</span>
          <a href="/lab/archived?sheet=interpretation">Back to Architectural Interpretation</a>
        </header>
        {error ? <p className={styles.wait}>{error}</p> : null}
        {!error && !study ? <p className={styles.wait}>Building the junction from the posed pair</p> : null}
        {study ? (
          <>
            <p className={styles.reason}>{study.reason}</p>
            <JunctionFrames study={study} />
            <p className={styles.metrics}>
              Seam samples {study.metrics.seamVertices}. Widest seam gap {study.metrics.seamGapFt} ft after the junction, {study.metrics.seamGapAfterSofteningFt} ft after softening.
              Silhouette shift {study.metrics.silhouetteDeltaFt.junction.join(" / ")} ft at the junction, {study.metrics.silhouetteDeltaFt.softened.join(" / ")} ft after softening.
              Vertices outside the contact band move {study.metrics.outsideBandMaxMoveFt} ft.
              Strong creases away from the contact move {study.metrics.featureMoveFt.outsideContact.join(" / ")} ft. Inside the contact they move {study.metrics.featureMoveFt.insideContact.join(" / ")} ft.
              Both meshes are closed, so there is no open boundary to shorten. Ground contact shifts {study.metrics.groundShiftFt.join(" / ")} ft.
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
}
