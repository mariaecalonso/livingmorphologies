"use client";

import { DEMO_BOARD } from "@/lib/demo-workflow/chapters";
import { OverviewFilm } from "@/components/demo-workflow/overview-films";
import styles from "@/components/demo-workflow/process-overview.module.css";

/** Eight chapters. Each title sits above one shared diagram box, centered on that title. */
export function ProcessOverview({ label, onSelect }: { label: string; onSelect: (chapter: number) => void }) {
  return (
    <div className={styles.overview} role="group" aria-label={label}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={styles.ground} data-bleed="steps" src="/demo/chapter-steps-membrane.png?v=3" alt="" draggable={false} />
      <div className={styles.layer}>
        <ol className={styles.columns}>
          {DEMO_BOARD.map(({ chapter, index }) => (
            <li key={chapter.id}>
              <button type="button" className={styles.columnHead} onClick={() => onSelect(index)}>
                <span className={styles.index}>{chapter.index}</span>
                <span className={styles.title}>{chapter.title}</span>
              </button>
              <div className={styles.slot}>
                <OverviewFilm id={chapter.id} />
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
