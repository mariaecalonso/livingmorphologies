"use client";

import { PhysarumVideoStage } from "@/app/lab/physarum-video/physarum-video-stage";
import "@/app/lab/physarum-video/physarum-video.css";
import styles from "@/components/demo-workflow/physarum-video-page.module.css";

/** The lab Physarum film, between chapter 01 and chapter 02. */
export function PhysarumVideoPage() {
  return (
    <div className={styles.host}>
      <div
        className={styles.board}
        // Kept inline. The CSS build drops this transform, and scale() needs a unitless ratio.
        style={{ transform: "translate(-50%, -50%) scale(min(100cqw / 7407px, 100cqh / 2160px))" }}
      >
        <PhysarumVideoStage autoplay />
      </div>
    </div>
  );
}
