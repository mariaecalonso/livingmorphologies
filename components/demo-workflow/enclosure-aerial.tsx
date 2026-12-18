"use client";

import { EnclosureView } from "@/components/enclosure/enclosure-view";
import { DEFAULT_ENCLOSURE_LAYERS, type EnclosureLayerState } from "@/components/enclosure/enclosure-layers";
import styles from "@/components/demo-workflow/approach-chapter.module.css";
import "@/app/lab/site/site-interface.css";
import "@/app/lab/site/enclosure-workbench.css";

const AERIAL_LAYERS: EnclosureLayerState = {
  ...DEFAULT_ENCLOSURE_LAYERS,
  showSolid: false,
  showVoid: false,
  showGrowth: false,
  showEnclosure: true,
  showSite: true,
};

/** Kept for the aerial study. Chapter 07 no longer opens on this page. */
export function EnclosureAerial() {
  return (
    <div className={`site-view ${styles.aerial}`} data-sheet="enclosure" data-enclosure-layout="workbench">
      <EnclosureView layers={AERIAL_LAYERS} onLayersChange={() => undefined} presentation="aerial" />
    </div>
  );
}
