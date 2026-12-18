"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DisplayMode } from "@/components/display-mode-toggle";
import {
  DESKTOP_MODE_ARCHIVED,
  LAB_DISPLAY_EVENT,
  labModeForSite,
  readStoredLab,
  readStoredSite,
  syncSiteFromLab,
} from "@/components/display-sync";

export const PRESENTATION_WIDTH = 7407;
export const PRESENTATION_HEIGHT = 2160;

function subscribeViewMode(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(LAB_DISPLAY_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(LAB_DISPLAY_EVENT, onChange);
  };
}

function readViewMode(): DisplayMode {
  if (DESKTOP_MODE_ARCHIVED) return "presentation";
  return readStoredLab() ?? labModeForSite(readStoredSite() ?? "laptop");
}

const subscribeNever = () => () => {};

/** Desktop mode is archived, so the server can paint the presentation frame immediately. */
export function useViewMode(): DisplayMode | null {
  return useSyncExternalStore(subscribeViewMode, readViewMode, () => (DESKTOP_MODE_ARCHIVED ? "presentation" : null));
}

/** True inside any frame; the presentation canvas also carries `frame=1`. */
export function useFramed(): { framed: boolean; presentationFrame: boolean } | null {
  const search = useSearchParams();
  const frameQuery = search.get("frame") === "1";
  const framed = useSyncExternalStore(
    subscribeNever,
    () => window.self !== window.top || new URLSearchParams(window.location.search).get("frame") === "1",
    () => frameQuery,
  );
  const presentationFrame = useSyncExternalStore(
    subscribeNever,
    () => new URLSearchParams(window.location.search).get("frame") === "1",
    () => frameQuery,
  );
  return { framed, presentationFrame: framed && presentationFrame };
}

export function setViewMode(mode: DisplayMode, returnPath?: string) {
  syncSiteFromLab(mode);
  if (returnPath && window.top && window.top !== window.self) window.top.location.assign(returnPath);
}

/** Renders the current route on the ultra-wide canvas, fitted to the window. */
export function PresentationFrame() {
  const pathname = usePathname();
  const search = useSearchParams();
  const params = new URLSearchParams(search.toString());
  params.set("wall", "1");
  params.set("frame", "1");
  const src = `${pathname}?${params.toString()}`;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    setOpened(false);
    const mark = () => setOpened(true);
    if (frame.contentDocument?.readyState === "complete") mark();
    frame.addEventListener("load", mark);
    return () => frame.removeEventListener("load", mark);
  }, [src]);

  return (
    <div className="presentation-stage">
      {opened ? null : <p className="presentation-opening">Opening the lab</p>}
      {/* key keeps one iframe per route; changing key only when src changes avoids reload churn */}
      <div className="presentation-canvas">
        <iframe
          key={src}
          ref={frameRef}
          src={src}
          title="Living Morphologies presentation canvas"
          className="presentation-frame"
          allow="clipboard-write; fullscreen"
          allowFullScreen
          onLoad={() => setOpened(true)}
        />
      </div>
    </div>
  );
}
