"use client";

import { DEMO_BOARD } from "@/lib/demo-workflow/chapters";
import { OverviewGraphic } from "@/components/demo-workflow/overview-plates";
import styles from "@/components/demo-workflow/process-overview.module.css";

type Step = { label: string; graphic?: string };

/**
 * Eight chapters, centered. The named steps sit under each title.
 * A graphic sits under a step only where one is stored. Later architectural steps stay unlabeled by a plate.
 */
const COLUMNS: readonly { id: string; index: string; title: string; steps: readonly Step[] }[] = [
  {
    id: "research",
    index: "01",
    title: "Research + System Definition",
    steps: [
      { label: "Typology Analysis", graphic: "typology" },
      { label: "System Selection", graphic: "organism" },
    ],
  },
  {
    id: "generative",
    index: "02",
    title: "Generative Development",
    steps: [
      { label: "Physarum Generation", graphic: "generation" },
      { label: "Optimization", graphic: "pareto" },
    ],
  },
  {
    id: "vertical",
    index: "03",
    title: "Vertical Propagation",
    steps: [
      { label: "Vertical Propagation", graphic: "vertical" },
      { label: "Initial Cluster Logic", graphic: "cluster" },
    ],
  },
  {
    id: "context",
    index: "04",
    title: "Design Context",
    steps: [
      { label: "Design Context", graphic: "wind" },
    ],
  },
  {
    id: "strategy",
    index: "05",
    title: "Site Strategy",
    steps: [
      { label: "Site Strategy" },
      { label: "Zoning" },
    ],
  },
  {
    id: "connection",
    index: "06",
    title: "Cluster Connection",
    steps: [
      { label: "Hybrid Cluster", graphic: "hybrid" },
      { label: "Cluster Placement" },
    ],
  },
  {
    id: "interpretation",
    index: "07",
    title: "Architectural Interpretation",
    steps: [
      { label: "Architectural Interpretation" },
    ],
  },
  {
    id: "product",
    index: "08",
    title: "Final Product",
    steps: [
      { label: "Drawings" },
      { label: "Renders" },
    ],
  },
];

export function ProcessOverview({ label, onSelect }: { label: string; onSelect: (chapter: number) => void }) {
  const chapterIndex = (chapterId: string) => DEMO_BOARD.find((item) => item.chapter.id === chapterId)?.index ?? 0;
  return (
    <div className={styles.overview} role="group" aria-label={label}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={styles.ground} data-bleed="steps" src="/demo/chapter-steps-membrane.png?v=3" alt="" draggable={false} />
      <div className={styles.layer}>
        <ol className={styles.columns}>
          {COLUMNS.map((column) => (
            <li key={column.id}>
              <button type="button" className={styles.columnHead} onClick={() => onSelect(chapterIndex(column.id))}>
                <span className={styles.index}>{column.index}</span>
                <span className={styles.title}>{column.title}</span>
              </button>
              <ol className={styles.columnSteps}>
                {column.steps.map((step) => (
                  <li key={step.label}>
                    <span>{step.label}</span>
                    {step.graphic ? (
                      <div className={styles.graphic}>
                        <OverviewGraphic id={step.graphic} />
                      </div>
                    ) : null}
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
