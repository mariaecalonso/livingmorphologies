"use client";

import { HYBRID_CONNECTION_BOARDS, SiteSheet } from "@/components/demo-workflow/context-chapter";
import type { ChapterContent } from "@/components/demo-workflow/demo-chapter";
import { NetworkVoidProcess } from "@/components/site/network-void-process";
import styles from "@/components/demo-workflow/context-chapter.module.css";

/** Chapter 06. Hybrid connection pages, then cluster placement and the void study. */
export const CONNECTION_CONTENT: ChapterContent = {
  visuals: [],
  details: [],
  boards: [
    ...HYBRID_CONNECTION_BOARDS,
    { layout: styles.sheet, details: [<SiteSheet key="placement" sheet="placement" />] },
    {
      layout: styles.sheet,
      details: [
        <div key="void" className={styles.host} data-part="site">
          <NetworkVoidProcess />
        </div>,
      ],
    },
  ],
};
