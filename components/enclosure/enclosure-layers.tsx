"use client";

import { useEffect, useRef, useState } from "react";

export type EnclosureLayerState = {
  showSolid: boolean;
  showVoid: boolean;
  showEnclosure: boolean;
  showGrowth: boolean;
  showSite: boolean;
  showSupport: boolean;
  showSection: boolean;
  showZoning: boolean;
  showSecondary: boolean;
  showDegree: boolean;
  /** Debug: SDF crawl surface alone (clusters ∪ closing∩void). */
  showCrawlSurface: boolean;
  /** Debug: growth centerlines alone over Solid. */
  showCenterlines: boolean;
  /** Debug: proposed MST void corridors between crawl islands (not applied to growth). */
  showCorridors: boolean;
  /** Morphological closing radius (ft) for crawl bridges across the void. */
  bridgeR: number;
  /** Bake the long ~56 ft MST corridor (1↔2 class). Default off. */
  includeLongCorridor: boolean;
  /** Coverage-driven stall: stop after N steps with no new reachable cluster visit. */
  coverageStallN: number;
  /** Dead-end prune length (ft) before capsule meshing. */
  pruneL: number;
  /** Adaptive Tero μ (|Q|^μ). */
  teroMu: number;
  /** Adaptive Tero iteration count. */
  teroIters: number;
  /** Murray / capsule radius clamp min (ft). */
  capsuleRMin: number;
  /** Murray / capsule radius clamp max (ft). */
  capsuleRMax: number;
  /** Debug: pruned Tero/Murray capsule network mesh (Play still uses the shell). */
  showCapsulePreview: boolean;
  /** Debug: Tero/Murray graph edges over the capsule mesh, colored by flux. */
  showCapsuleGraph: boolean;
  /** Increment to run the slow SDF / marching-cubes final mesh. */
  capsuleFinalNonce: number;
};

export const DEFAULT_ENCLOSURE_LAYERS: EnclosureLayerState = {
  showSolid: true,
  /** Void-free cluster-reach test: void stays off and is not used for growth. */
  showVoid: false,
  showEnclosure: true,
  /** Off by default so the finished shell reads alone; Play can turn Growth on. */
  showGrowth: false,
  showSite: false,
  showSupport: false,
  showSection: false,
  showZoning: false,
  showSecondary: false,
  showDegree: false,
  showCrawlSurface: false,
  showCenterlines: false,
  showCorridors: false,
  bridgeR: 6,
  includeLongCorridor: false,
  coverageStallN: 48,
  pruneL: 12,
  teroMu: 1.5,
  teroIters: 24,
  capsuleRMin: 0.55,
  capsuleRMax: 1.85,
  showCapsulePreview: false,
  showCapsuleGraph: false,
  capsuleFinalNonce: 0,
};

type Props = {
  layers: EnclosureLayerState;
  onChange: (next: Partial<EnclosureLayerState>) => void;
};

function Chip({
  pressed,
  tone = "teal",
  onClick,
  children,
}: {
  pressed: boolean;
  tone?: "teal" | "terra";
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      className="site-enclosure-chip"
      data-tone={tone}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <i aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

export function EnclosureLayersToolbar({ layers, onChange }: Props) {
  const [draft, setDraft] = useState(layers);
  const commitTimer = useRef<number | null>(null);
  useEffect(() => {
    setDraft(layers);
  }, [layers]);
  useEffect(() => () => {
    if (commitTimer.current != null) window.clearTimeout(commitTimer.current);
  }, []);
  const commit = (next: Partial<EnclosureLayerState>) => {
    if (commitTimer.current != null) window.clearTimeout(commitTimer.current);
    commitTimer.current = window.setTimeout(() => {
      onChange(next);
      commitTimer.current = null;
    }, 300);
  };
  const slide = (key: keyof EnclosureLayerState, value: number) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };
  const release = (key: keyof EnclosureLayerState, value: number) => {
    setDraft((current) => ({ ...current, [key]: value }));
    commit({ [key]: value } as Partial<EnclosureLayerState>);
  };
  return (
    <div className="site-enclosure-toolbar" role="toolbar" aria-label="Enclosure layers">
      <div className="site-enclosure-toolbar-group" role="group" aria-label="Context">
        <em>Context</em>
        <Chip pressed={layers.showSolid} onClick={() => onChange({ showSolid: !layers.showSolid })}>Solid</Chip>
        <Chip pressed={layers.showVoid} onClick={() => onChange({ showVoid: !layers.showVoid })}>Void</Chip>
        <Chip pressed={layers.showSite} onClick={() => onChange({ showSite: !layers.showSite })}>Site</Chip>
      </div>
      <div className="site-enclosure-toolbar-rule" aria-hidden="true" />
      <div className="site-enclosure-toolbar-group" role="group" aria-label="Enclosure layers">
        <em>Enclosure</em>
        <Chip tone="terra" pressed={layers.showEnclosure} onClick={() => onChange({ showEnclosure: !layers.showEnclosure })}>Enclosure</Chip>
        <Chip tone="terra" pressed={layers.showGrowth} onClick={() => onChange({ showGrowth: !layers.showGrowth })}>Growth</Chip>
        <Chip
          tone="terra"
          pressed={layers.showCrawlSurface}
          onClick={() => onChange({
            showCrawlSurface: !layers.showCrawlSurface,
            ...(layers.showCrawlSurface ? {} : { showEnclosure: false, showGrowth: false, showVoid: false, showCenterlines: false, showCorridors: false, showCapsulePreview: false }),
          })}
        >
          Crawl surface
        </Chip>
        <Chip
          tone="terra"
          pressed={layers.showCenterlines}
          onClick={() => onChange({
            showCenterlines: !layers.showCenterlines,
            ...(layers.showCenterlines ? {} : { showEnclosure: false, showGrowth: false, showVoid: false, showCrawlSurface: false, showCorridors: false, showCapsulePreview: false, showSolid: true }),
          })}
        >
          Centerlines
        </Chip>
        <Chip
          tone="terra"
          pressed={layers.showCorridors}
          onClick={() => onChange({
            showCorridors: !layers.showCorridors,
            ...(layers.showCorridors ? {} : { showEnclosure: false, showGrowth: false, showVoid: false, showCrawlSurface: false, showCenterlines: false, showCapsulePreview: false, showSolid: true }),
          })}
        >
          Corridors
        </Chip>
        <Chip
          tone="terra"
          pressed={layers.showCapsulePreview}
          onClick={() => onChange({
            showCapsulePreview: !layers.showCapsulePreview,
            ...(layers.showCapsulePreview ? {} : { showEnclosure: false, showGrowth: false, showVoid: false, showCrawlSurface: false, showCenterlines: false, showCorridors: false, showSolid: true }),
          })}
        >
          Capsule preview
        </Chip>
        <Chip
          tone="terra"
          pressed={layers.showCapsuleGraph}
          onClick={() => onChange({
            showCapsuleGraph: !layers.showCapsuleGraph,
            ...(layers.showCapsuleGraph ? {} : {
              showCapsulePreview: true,
              showEnclosure: false,
              showGrowth: false,
              showVoid: false,
              showCrawlSurface: false,
              showCenterlines: false,
              showCorridors: false,
              showSolid: true,
            }),
          })}
        >
          Graph
        </Chip>
        <Chip
          tone="terra"
          pressed={false}
          onClick={() => onChange({
            showCapsulePreview: true,
            capsuleFinalNonce: layers.capsuleFinalNonce + 1,
            showEnclosure: false,
            showGrowth: false,
            showVoid: false,
            showCrawlSurface: false,
            showCenterlines: false,
            showCorridors: false,
            showSolid: true,
          })}
        >
          Build final
        </Chip>
        <Chip tone="terra" pressed={layers.showSupport} onClick={() => onChange({ showSupport: !layers.showSupport })}>Support</Chip>
        <Chip tone="terra" pressed={layers.showSection} onClick={() => onChange({ showSection: !layers.showSection })}>Section</Chip>
        <label className="site-enclosure-bridge-r">
          <span>BRIDGE_R</span>
          <input
            type="range"
            min={1}
            max={16}
            step={0.5}
            value={draft.bridgeR}
            aria-label="Crawl bridge radius in feet"
            onChange={(event) => slide("bridgeR", Number(event.target.value))}
            onPointerUp={(event) => release("bridgeR", Number(event.currentTarget.value))}
            onKeyUp={(event) => release("bridgeR", Number(event.currentTarget.value))}
          />
          <em>{draft.bridgeR.toFixed(1)} ft</em>
        </label>
        <Chip
          tone="terra"
          pressed={layers.includeLongCorridor}
          onClick={() => onChange({ includeLongCorridor: !layers.includeLongCorridor })}
        >
          Long corridor
        </Chip>
        <label className="site-enclosure-bridge-r">
          <span>Stall N</span>
          <input
            type="range"
            min={8}
            max={120}
            step={4}
            value={draft.coverageStallN}
            aria-label="Coverage stall steps before stop"
            onChange={(event) => slide("coverageStallN", Number(event.target.value))}
            onPointerUp={(event) => release("coverageStallN", Number(event.currentTarget.value))}
            onKeyUp={(event) => release("coverageStallN", Number(event.currentTarget.value))}
          />
          <em>{draft.coverageStallN}</em>
        </label>
        <label className="site-enclosure-bridge-r">
          <span>PRUNE_L</span>
          <input
            type="range"
            min={4}
            max={28}
            step={1}
            value={draft.pruneL}
            aria-label="Dead-end prune length in feet"
            onChange={(event) => slide("pruneL", Number(event.target.value))}
            onPointerUp={(event) => release("pruneL", Number(event.currentTarget.value))}
            onKeyUp={(event) => release("pruneL", Number(event.currentTarget.value))}
          />
          <em>{draft.pruneL.toFixed(0)} ft</em>
        </label>
        <label className="site-enclosure-bridge-r">
          <span>μ</span>
          <input
            type="range"
            min={1}
            max={2.5}
            step={0.1}
            value={draft.teroMu}
            aria-label="Adaptive Tero mu"
            onChange={(event) => slide("teroMu", Number(event.target.value))}
            onPointerUp={(event) => release("teroMu", Number(event.currentTarget.value))}
            onKeyUp={(event) => release("teroMu", Number(event.currentTarget.value))}
          />
          <em>{draft.teroMu.toFixed(1)}</em>
        </label>
        <label className="site-enclosure-bridge-r">
          <span>Tero N</span>
          <input
            type="range"
            min={4}
            max={80}
            step={4}
            value={draft.teroIters}
            aria-label="Adaptive Tero iterations"
            onChange={(event) => slide("teroIters", Number(event.target.value))}
            onPointerUp={(event) => release("teroIters", Number(event.currentTarget.value))}
            onKeyUp={(event) => release("teroIters", Number(event.currentTarget.value))}
          />
          <em>{draft.teroIters}</em>
        </label>
        <label className="site-enclosure-bridge-r">
          <span>R_MIN</span>
          <input
            type="range"
            min={0.25}
            max={1.2}
            step={0.05}
            value={draft.capsuleRMin}
            aria-label="Capsule radius minimum in feet"
            onChange={(event) => slide("capsuleRMin", Number(event.target.value))}
            onPointerUp={(event) => release("capsuleRMin", Number(event.currentTarget.value))}
            onKeyUp={(event) => release("capsuleRMin", Number(event.currentTarget.value))}
          />
          <em>{draft.capsuleRMin.toFixed(2)} ft</em>
        </label>
        <label className="site-enclosure-bridge-r">
          <span>R_MAX</span>
          <input
            type="range"
            min={0.8}
            max={3}
            step={0.05}
            value={draft.capsuleRMax}
            aria-label="Capsule radius maximum in feet"
            onChange={(event) => slide("capsuleRMax", Number(event.target.value))}
            onPointerUp={(event) => release("capsuleRMax", Number(event.currentTarget.value))}
            onKeyUp={(event) => release("capsuleRMax", Number(event.currentTarget.value))}
          />
          <em>{draft.capsuleRMax.toFixed(2)} ft</em>
        </label>
      </div>
      <div className="site-enclosure-toolbar-rule" aria-hidden="true" />
      <div className="site-enclosure-toolbar-group" role="group" aria-label="Program">
        <em>Program</em>
        <Chip pressed={layers.showZoning} onClick={() => onChange({ showZoning: !layers.showZoning })}>Zoning</Chip>
        <Chip
          pressed={layers.showDegree}
          onClick={() => onChange({ showDegree: !layers.showDegree })}
        >
          Coverage
        </Chip>
        <Chip pressed={layers.showSecondary} onClick={() => onChange({ showSecondary: !layers.showSecondary })}>Secondary</Chip>
      </div>
    </div>
  );
}
