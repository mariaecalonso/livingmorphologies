"use client";

import type { ChapterContent } from "@/components/demo-workflow/demo-chapter";
import { EnclosureView } from "@/components/enclosure/enclosure-view";
import { DEFAULT_ENCLOSURE_LAYERS, type EnclosureLayerState } from "@/components/enclosure/enclosure-layers";
import { InterpretationProcessBoard } from "@/components/demo-workflow/interpretation-process-board";
import { InterpretationDrawingPlayback, InterpretationSlicingPlayback } from "@/components/demo-workflow/interpretation-lab-playback";
import { RenderingPlayback } from "@/components/demo-workflow/rendering-playback";
import hostStyles from "@/components/demo-workflow/context-chapter.module.css";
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

function EnclosureAerial() {
  return (
    <div className={`site-view ${styles.aerial}`} data-sheet="enclosure" data-enclosure-layout="workbench">
      <EnclosureView layers={AERIAL_LAYERS} onLayersChange={() => undefined} presentation="aerial" />
    </div>
  );
}

/** Chapter 07. The enclosure opens from the air, the process selects the south chunk, slicing cuts it, then the drawings are drafted. */
export const INTERPRETATION_CONTENT: ChapterContent = {
  visuals: [],
  details: [],
  boards: [
    {
      layout: styles.sheet,
      details: [
        <div key="enclosure" className={hostStyles.host} data-part="enclosure-aerial">
          <EnclosureAerial />
        </div>,
      ],
    },
    {
      layout: styles.process,
      details: [
        <div key="interpretation" className={hostStyles.host} data-part="interpretation-process">
          <InterpretationProcessBoard />
        </div>,
      ],
    },
    {
      layout: styles.process,
      details: [
        <InterpretationSlicingPlayback key="slicing" />,
      ],
    },
    {
      layout: styles.process,
      details: [
        <InterpretationDrawingPlayback key="drawings" />,
      ],
    },
  ],
};

/** Chapter 08. The Rendering lab presentation walks the stored catalogue. */
export const PRODUCT_CONTENT: ChapterContent = {
  visuals: [],
  details: [],
  boards: [
    {
      layout: styles.sheet,
      details: [
        <RenderingPlayback key="rendering" />,
      ],
    },
  ],
};
