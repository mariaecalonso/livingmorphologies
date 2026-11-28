"use client";

import styles from "@/components/demo-workflow/physarum-video-page.module.css";

/**
 * The approved 28.5s organism introduction.
 * The candidate file and the Lab page at /lab/physarum-cinematic stay separate.
 */
const WORKFLOW_FILM = "/physarum-organism-intro.mp4";

export function PhysarumVideoPage() {
  return (
    <div className={styles.host}>
      <video
        className={styles.sheet}
        src={WORKFLOW_FILM}
        autoPlay
        muted
        playsInline
        controls
        preload="auto"
        aria-label="Living Morphologies introduction"
      />
    </div>
  );
}
