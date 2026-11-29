"use client";

import { useEffect, useRef, useState } from "react";
import {
  IDENTITY_VIEWPORT,
  VIEWPORT_INTERACTIVE,
  bindViewportEdit,
  resetViewport,
  type Viewport,
} from "@/components/viewport-edit";

/** Lab drawings and charts keep their own pointer interaction while the frame is edited. */
const PRESENTATION_INTERACTIVE = `${VIEWPORT_INTERACTIVE}, canvas, svg, [role="button"], [role="slider"], [role="tab"]`;

/** The fitted sheet lives in the outer stage. Full screen that stage so the canvas is not scaled twice. */
function presentationHost() {
  const top = window.top;
  if (!top || top === window) return { doc: document, target: document.documentElement };
  try {
    const stage = top.document.querySelector<HTMLElement>(".presentation-stage");
    if (stage) return { doc: top.document, target: stage };
  } catch {
    /* A cross-origin frame cannot reach the outer stage. */
  }
  return { doc: document, target: document.documentElement };
}

function PresentationFullscreen() {
  const [active, setActive] = useState(false);

  useEffect(() => {
    const { doc } = presentationHost();
    const sync = () => setActive(doc.fullscreenElement != null);
    sync();
    doc.addEventListener("fullscreenchange", sync);
    return () => doc.removeEventListener("fullscreenchange", sync);
  }, []);

  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={active ? "Exit full screen" : "Make the presentation full screen"}
      onClick={() => {
        const { doc, target } = presentationHost();
        if (doc.fullscreenElement) {
          void doc.exitFullscreen();
          return;
        }
        void target.requestFullscreen();
      }}
    >
      {active ? "Exit" : "Full screen"}
    </button>
  );
}

export function PresentationEditControls() {
  const [editing, setEditing] = useState(false);
  const viewRef = useRef<Viewport>({ ...IDENTITY_VIEWPORT });
  const resetRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!editing) return;
    const shell = document.querySelector<HTMLElement>(".site-shell");
    const canvas = shell?.querySelector<HTMLElement>(":scope > .site-edit-canvas");
    if (!shell || !canvas) return;
    shell.dataset.presentationEdit = "on";
    viewRef.current = { ...IDENTITY_VIEWPORT };
    const release = bindViewportEdit({
      shell,
      canvas,
      view: viewRef.current,
      resetButton: resetRef,
      onExit: () => setEditing(false),
      interactiveSelector: PRESENTATION_INTERACTIVE,
    });
    return () => {
      release();
      shell.removeAttribute("data-presentation-edit");
    };
  }, [editing]);

  return (
    <div className="stage-nav-edit">
      {editing ? (
        <button
          ref={resetRef}
          type="button"
          title="Reset view to 100%"
          aria-label="Reset presentation view to 100%"
          onClick={() => {
            const canvas = document.querySelector<HTMLElement>(".site-shell > .site-edit-canvas");
            if (canvas) resetViewport(canvas, viewRef.current, resetRef.current);
          }}
        >
          100%
        </button>
      ) : null}
      <button
        type="button"
        aria-pressed={editing}
        aria-label={editing ? "Exit presentation edit mode" : "Edit presentation canvas"}
        onClick={() => setEditing((value) => !value)}
      >
        Edit
      </button>
      <PresentationFullscreen />
    </div>
  );
}
