"use client";

import { useExplainFrame } from "@/components/demo-workflow/explain-clock";
import {
  AGENT_STEP_DURATION,
  paintAgentStepBoard,
} from "@/lib/demo-workflow/agent-step-diagram";
import styles from "@/components/demo-workflow/agent-behavior.module.css";

function paint(ctx: CanvasRenderingContext2D, time: number, width: number, height: number) {
  paintAgentStepBoard(ctx, time, width, height, { showChrome: true, framed: true });
}

/** Experimental comparison page. The Parameter Map stays the other explanation. */
export function AgentBehaviorAlternative() {
  const ref = useExplainFrame(paint, AGENT_STEP_DURATION);
  return (
    <article className={styles.board}>
      <canvas
        ref={ref}
        role="img"
        aria-label="Agent behavior for Vertical Void. One repeating step senses the field on the left, forward, and right, turns toward the stronger reading, moves a step set by permeability, deposits a pale trail, then lets that trail decay. Descriptors remain stored names. The spatial recipe is authored separately."
      />
    </article>
  );
}
