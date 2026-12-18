"use client";

import dynamic from "next/dynamic";
import type { ChapterContent } from "@/components/demo-workflow/demo-chapter";
import { InterpretationProcessBoard } from "@/components/demo-workflow/interpretation-process-board";
import { RenderingPlayback } from "@/components/demo-workflow/rendering-playback";
import hostStyles from "@/components/demo-workflow/context-chapter.module.css";
import styles from "@/components/demo-workflow/approach-chapter.module.css";

const InterpretationLabPlayback = dynamic(
  () => import("@/components/demo-workflow/interpretation-chapter-playback").then((mod) => mod.InterpretationLabPlayback),
  { ssr: false, loading: () => <p className={hostStyles.title}>Opening Architectural Interpretation</p> },
);

const SavedChunkDrawingPlayback = dynamic(
  () => import("@/components/demo-workflow/interpretation-chapter-playback").then((mod) => mod.SavedChunkDrawingPlayback),
  { ssr: false, loading: () => <p className={hostStyles.title}>Opening the saved chunk drawings</p> },
);

/** Chapter 07. Process, then the Interpretation Lab, then the saved chunk drawings. The aerial page stays in enclosure-aerial.tsx. */
export const INTERPRETATION_CONTENT: ChapterContent = {
  visuals: [],
  details: [],
  boards: [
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
        <InterpretationLabPlayback key="lab" />,
      ],
    },
    {
      layout: styles.process,
      details: [
        <SavedChunkDrawingPlayback key="drawings" />,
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
