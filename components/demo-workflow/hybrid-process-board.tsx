"use client";

import type { ReactNode } from "react";
import { CompatibilityFilteringDiagram, CompatibilityTestingDiagram } from "@/components/demo-workflow/compatibility-logic-page";
import { HybridState } from "@/components/hybrid/hybrid-state";
import { HybridMethodDrawing, HybridMethodSource } from "@/components/hybrid/final-cluster-method";
import styles from "@/components/demo-workflow/hybrid-process-board.module.css";

function Frame({ index, title, sentence, children }: { index?: string; title: string; sentence?: string; children: ReactNode }) {
  return (
    <section className={styles.frame}>
      <header>
        <p>{index ? <b>{index}</b> : null}{title}</p>
        {sentence ? <span>{sentence}</span> : null}
      </header>
      <div className={styles.drawing}>{children}</div>
    </section>
  );
}

/** Chapter 06 Hybrid Process. 01 morphologies, 02 compositions, 03 compatibility tests, 04 gap, 05 SOM field, 06 tree. */
export function HybridProcessBoard() {
  return (
    <HybridState>
      <HybridMethodSource>
        <div className={styles.board} data-hybrid-process="1">
          <Frame index="01" title="Morphologies" sentence="Available modules. Labels mark program. Forms stay in the soft white Process look.">
            <HybridMethodDrawing which="morphologies" />
          </Frame>
          <Frame index="02" title="Compositions" sentence="A program pool. A module may repeat once. An offer must exist.">
            <HybridMethodDrawing which="compositions" />
          </Frame>
          <Frame index="03" title="Compatibility">
            <div className={styles.stack} data-fit="compatibility">
              <Frame title="Testing">
                <CompatibilityTestingDiagram flow="down" />
              </Frame>
              <Frame title="Filtering">
                <CompatibilityFilteringDiagram flow="down" />
              </Frame>
            </div>
          </Frame>
          <div className={styles.stack}>
            <Frame index="04" title="Compatibility informed gap" sentence="Solid morphologies close across the gap. The hybrid connector follows that proximity, from 17 to 4.4.">
              <HybridMethodDrawing which="compatibility" />
            </Frame>
            <Frame index="05" title="SOM-inspired parameter" sentence="Columns move from one parent toward the other. Rows raise the transformation. Production tests H08, H13, and H18.">
              <HybridMethodDrawing which="som" />
            </Frame>
          </div>
          <Frame index="06" title="Tree" sentence="Assembly arrangements. These biases are not stored clusters.">
            <HybridMethodDrawing which="tree" flow="down" />
          </Frame>
        </div>
      </HybridMethodSource>
    </HybridState>
  );
}
