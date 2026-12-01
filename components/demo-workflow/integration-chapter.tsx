"use client";

import { HYBRID_CONNECTION_BOARDS, SiteSheet } from "@/components/demo-workflow/context-chapter";
import type { ChapterContent } from "@/components/demo-workflow/demo-chapter";
import { VoidEnclosureSheet } from "@/components/demo-workflow/void-enclosure-page";
import styles from "@/components/demo-workflow/context-chapter.module.css";

/** Chapter 06. Hybrid process, simulation, catalog, cluster placement, then void and enclosure. */
export const CONNECTION_CONTENT: ChapterContent = {
  visuals: [],
  details: [],
  boards: [
    ...HYBRID_CONNECTION_BOARDS,
    { layout: styles.sheet, details: [<SiteSheet key="placement" sheet="placement" />] },
    { layout: styles.sheet, details: [<VoidEnclosureSheet key="void-enclosure" />] },
  ],
};
