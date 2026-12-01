"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { DisplayMode } from "@/components/display-mode-toggle";
import { DESKTOP_MODE_ARCHIVED } from "@/components/display-sync";
import { PresentationEditControls } from "@/components/presentation-edit";
import { setViewMode } from "@/components/view-mode";
import { warmEnclosurePayloads } from "@/components/enclosure/warm-payloads";
import { CINEMATIC_STAGE_ARCHIVED, CLIENT_LAB, CLUSTER_ARCHIVE, GROWTH_STAGE_ARCHIVED, LAB_WORKSPACES, PRESENTATION_DIAGRAMS, stageFrameSuffix } from "@/lib/site-map";
import { CINEMATIC_INTRO } from "@/lib/cinematic-intro";
import { TEMP_PHYSARUM_VIDEO } from "@/lib/temp-physarum-video";

function maybeWarmEnclosure(href: string) {
  if (href.split("?")[0] === "/lab/enclosure") warmEnclosurePayloads();
}

type NavItem = { href: string; label: string };

const CLUSTER_SHEETS = new Set(["placement", "void", "integrated-massing", "compatibility", "morphology", "catalog", "cluster-assembly", "assembly", "configurations"]);

function workspaceActive(id: string, href: string, pathname: string, sheet: string | null) {
  if (id === "site") {
    if (pathname === "/lab/site/analysis" || pathname.startsWith("/lab/site/analysis/")) return true;
    if (pathname !== "/lab/site") return false;
    return !CLUSTER_SHEETS.has(sheet ?? "");
  }
  if (id === "cluster-integration") {
    return pathname === "/lab/site" && CLUSTER_SHEETS.has(sheet ?? "");
  }
  const path = href.split("?")[0];
  return pathname === path || pathname.startsWith(`${path}/`);
}

const workspaceStages = LAB_WORKSPACES.map((workspace) => ({
  href: workspace.href,
  label: workspace.label,
  active: (pathname: string, sheet: string | null) => workspaceActive(workspace.id, workspace.href, pathname, sheet),
  sub: workspace.tabs,
}));

const clientStage = {
  href: CLIENT_LAB.href,
  label: CLIENT_LAB.label,
  active: (pathname: string) => pathname === CLIENT_LAB.href || pathname.startsWith(`${CLIENT_LAB.href}/`),
};

const clusteringAt = workspaceStages.findIndex((stage) => stage.href === "/lab/clustering");

const STAGES: (NavItem & { active: (pathname: string, sheet: string | null) => boolean; sub?: readonly NavItem[] })[] = [
  ...workspaceStages.slice(0, clusteringAt + 1),
  clientStage,
  ...workspaceStages.slice(clusteringAt + 1),
  {
    href: TEMP_PHYSARUM_VIDEO.href,
    label: TEMP_PHYSARUM_VIDEO.label,
    active: (pathname: string) => pathname === TEMP_PHYSARUM_VIDEO.href,
  },
  {
    href: CLUSTER_ARCHIVE.tabs[0].href,
    label: CLUSTER_ARCHIVE.label,
    active: (pathname: string) => pathname === CLUSTER_ARCHIVE.href || pathname.startsWith(`${CLUSTER_ARCHIVE.href}/`),
    sub: CLUSTER_ARCHIVE.tabs,
  },
  {
    href: PRESENTATION_DIAGRAMS.href,
    label: PRESENTATION_DIAGRAMS.label,
    active: (pathname: string) => pathname === PRESENTATION_DIAGRAMS.href || pathname.startsWith(`${PRESENTATION_DIAGRAMS.href}/`),
  },
  ...(CINEMATIC_STAGE_ARCHIVED ? [] : [{
    href: CINEMATIC_INTRO.href,
    label: CINEMATIC_INTRO.label,
    active: (pathname: string) => pathname === CINEMATIC_INTRO.href,
  }]),
  ...(GROWTH_STAGE_ARCHIVED ? [] : [{
    href: "/lab/physarum-study",
    label: "GROWTH",
    active: (pathname: string) => pathname === "/lab/physarum-study",
  }]),
];

export function StageNav({ mode, presentationFrame }: { mode: DisplayMode; presentationFrame: boolean }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const wall = search.get("wall") === "1";
  const suffix = stageFrameSuffix(wall, presentationFrame);
  const sheet = search.get("sheet");
  const activeStage = STAGES.find((stage) => stage.active(pathname, sheet));

  const withFrame = (href: string) => {
    if (href.startsWith("/lab/vertical")) {
      const params = new URLSearchParams(search.toString());
      const query = params.toString();
      return query ? `${href}?${query}` : href;
    }
    const [path, query] = href.split("?");
    const params = new URLSearchParams(query ?? "");
    const extra = new URLSearchParams(suffix.startsWith("?") ? suffix.slice(1) : "");
    extra.forEach((value, key) => params.set(key, value));
    const next = params.toString();
    return next ? `${path}?${next}` : path;
  };
  const tabCurrent = (href: string) => {
    const [path, query] = href.split("?");
    if (query) {
      if (pathname !== path) return false;
      const wanted = new URLSearchParams(query);
      return [...wanted].every(([key, value]) => search.get(key) === value);
    }
    if (LAB_WORKSPACES.some((workspace) => workspace.href === path)) return pathname === path;
    return pathname === path || pathname.startsWith(`${path}/`);
  };

  const changeMode = (next: DisplayMode) => {
    if (next === mode) return;
    if (!presentationFrame) {
      setViewMode(next);
      return;
    }
    const params = new URLSearchParams(search.toString());
    params.delete("wall");
    params.delete("frame");
    const query = params.toString();
    setViewMode(next, `${pathname}${query ? `?${query}` : ""}${window.location.hash}`);
  };

  return (
    <header className="stage-nav">
      <div className="stage-nav-top">
        <Link href="/" className="stage-nav-identity" target={presentationFrame ? "_top" : undefined}>
          <span className="display site-nav-title">Living Morphologies</span>
        </Link>
        <div className="stage-nav-tools">
          {mode === "presentation" ? <PresentationEditControls /> : null}
          {DESKTOP_MODE_ARCHIVED ? null : (
            <div className="stage-nav-mode">
              <button
                type="button"
                aria-pressed={mode === "presentation"}
                aria-label={mode === "presentation" ? "Presentation. Switch to desktop" : "Desktop. Switch to presentation"}
                onClick={() => changeMode(mode === "presentation" ? "desktop" : "presentation")}
              >
                {mode === "presentation" ? <PresentationIcon /> : <DesktopIcon />}
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="stage-nav-bottom">
      <nav className="stage-nav-stages" aria-label="Workflow stages">
        {STAGES.map((stage, index) => {
          const active = stage === activeStage;
          return (
            <span key={stage.href} className="stage-nav-stage-wrap">
              {index > 0 ? <span className="stage-nav-sep" aria-hidden="true">›</span> : null}
              <Link
                href={withFrame(stage.href)}
                aria-current={active ? "page" : undefined}
                className="stage-nav-stage"
                data-active={active || undefined}
                onPointerEnter={() => maybeWarmEnclosure(stage.href)}
                onFocus={() => maybeWarmEnclosure(stage.href)}
              >
                {stage.label}
              </Link>
            </span>
          );
        })}
      </nav>
      <div className="stage-nav-end">
        {activeStage?.sub && activeStage.sub.length > 0 ? (
          <nav className="stage-nav-sub" aria-label={`${activeStage.label} views`}>
            {activeStage.sub.map((item) => {
              const active = tabCurrent(item.href);
              return (
                <Link
                  key={item.href}
                  href={withFrame(item.href)}
                  aria-current={active ? "page" : undefined}
                  className="stage-nav-subitem"
                  data-active={active || undefined}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        ) : null}
      </div>
      </div>
    </header>
  );
}

function DesktopIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="5" width="14" height="10" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M3 18.5h18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function PresentationIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2" y="6" width="20" height="11" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M9 20h6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}
