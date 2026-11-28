"use client";

import { PendingFrame } from "@/components/clustering/clustering-workspace";
import type { ChapterContent } from "@/components/demo-workflow/demo-chapter";
import styles from "@/components/demo-workflow/approach-chapter.module.css";

/** Chapter 07. No interpretation presentation is stored. The Lab reading stays in the Lab. */
export const INTERPRETATION_CONTENT: ChapterContent = {
  visuals: [],
  details: [],
  boards: [
    {
      layout: styles.sheet,
      details: [
        <PendingFrame
          key="interpretation"
          frame
          kicker="Chapter 07"
          title="Architectural Interpretation"
          body="No interpretation presentation is stored. The Current Integrated Architectural Model is not generated."
        />,
      ],
    },
  ],
};

/** Chapter 08. No final drawings or renders are stored. */
export const PRODUCT_CONTENT: ChapterContent = {
  visuals: [],
  details: [],
  boards: [
    {
      layout: styles.sheet,
      details: [
        <PendingFrame
          key="product"
          frame
          kicker="Chapter 08"
          title="Final Product"
          body="No drawings or renders are stored."
        />,
      ],
    },
  ],
};
