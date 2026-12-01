"use client";

import type { StrategyAnalysisVisibility } from "./strategy-analysis-layer";
import { PROGRAM_GROUPS, type ProgramGroupId, type ProgramVisibility } from "./program-distribution-layer";
import { pedestrianCandidates } from "./site-network-candidates";
import type { NetworkNodeKind, SiteNetworkStudy } from "./site-network";
import type { TypologyAttractor, TypologyIntent } from "./typology-attractors";

const ANALYSIS_LAYERS: { id: keyof StrategyAnalysisVisibility; label: string }[] = [
  { id: "measured", label: "Measured access" },
  { id: "proposed", label: "Proposed sources" },
  { id: "sight", label: "Sight and shore" },
  { id: "road", label: "Road distance" },
];

export function SiteStrategyPanel({
  network,
  analysisConnection,
  morphogenesis,
  zoning,
}: {
  network: {
    study: SiteNetworkStudy | null;
    running: boolean;
    tool: NetworkNodeKind;
    onTool: (tool: NetworkNodeKind) => void;
    onRun: () => void;
    onPause: () => void;
    onReset: () => void;
    onRegenerate: () => void;
    onDelete: () => void;
    onSelect: (id: string) => void;
    onGenerateStrategy: () => void;
    generating: boolean;
    editing: boolean;
    notice: string | null;
  } | null;
  typology: {
    points: readonly TypologyAttractor[];
    placing: TypologyIntent | null;
    visible: boolean;
    types: Record<TypologyIntent, boolean>;
    selectedId: string | null;
    onPlacing: (kind: TypologyIntent | null) => void;
    onVisible: (visible: boolean) => void;
    onType: (kind: TypologyIntent, visible: boolean) => void;
    onSelect: (id: string | null) => void;
    onDelete: (id: string) => void;
    onClear: () => void;
  };
  analysisConnection: {
    connected: boolean;
    layers: StrategyAnalysisVisibility;
    onToggle: () => void;
    onLayer: (layer: keyof StrategyAnalysisVisibility, shown: boolean) => void;
    program: boolean;
    onProgram: () => void;
    programLayers: ProgramVisibility;
    onProgramLayer: (layer: ProgramGroupId, shown: boolean) => void;
  };
  morphogenesis: {
    speed: 1 | 2 | 4;
    onSpeed: (speed: 1 | 2 | 4) => void;
  };
  zoning: {
    selected: boolean;
    disabled: boolean;
    onSelect: () => void;
  };
}) {
  const access = pedestrianCandidates().filter((candidate) => candidate.role === "access");
  return (
    <div className="site-strategy-panel">
      <section className="site-strategy-section site-analysis-connect" aria-label="Site analysis data">
        <div className="site-analysis-toolbar">
          <button
            type="button"
            aria-pressed={analysisConnection.connected}
            data-active={analysisConnection.connected || undefined}
            onClick={analysisConnection.onToggle}
          >
            Site Analysis Data
          </button>
        </div>
        <div className="site-context-field">
          <span>Layers</span>
          <div className="site-season-toggle" role="group" aria-label="Analysis layers">
            {ANALYSIS_LAYERS.map((layer) => (
              <button
                key={layer.id}
                type="button"
                data-layer={layer.id}
                aria-pressed={analysisConnection.layers[layer.id]}
                onClick={() => analysisConnection.onLayer(layer.id, !analysisConnection.layers[layer.id])}
              >
                <i aria-hidden="true" />
                {layer.label}
              </button>
            ))}
          </div>
        </div>
      </section>
      <section className="site-strategy-section" aria-label="Site conclusions">
        <h3>Site conclusions</h3>
        {access.map((candidate) => (
          <p key={candidate.id} className="site-strategy-note" title={candidate.gapFeet == null ? "No gap is stored." : `Gap ${candidate.gapFeet.toFixed(1)} ft.`}>
            {candidate.title}. Unverified.
          </p>
        ))}
      </section>
      {network ? (
        <section className="site-strategy-section" aria-label="Field points">
          <h3>Field points</h3>
          <div className="site-run-row" role="group" aria-label="Regenerate from field">
            <button type="button" title="Grow a new network from the current field points." disabled={!network.study || network.generating || network.running} onClick={network.onRegenerate}>Regenerate</button>
            <button type="button" title="Pauses live growth." disabled={!network.running} onClick={network.onPause}>Pause</button>
          </div>
          <div className="site-season-toggle site-morph-speed" role="group" aria-label="Playback speed">
            {([1, 2, 4] as const).map((speed) => (
              <button key={speed} type="button" aria-pressed={morphogenesis.speed === speed} onClick={() => morphogenesis.onSpeed(speed)}>{speed}×</button>
            ))}
          </div>
          {network.notice ? <p className="site-strategy-note">{network.notice}</p> : null}
        </section>
      ) : null}
      <section className="site-strategy-section site-analysis-connect" aria-label="Programmatic distribution">
        <div className="site-analysis-toolbar">
          <button
            type="button"
            aria-pressed={analysisConnection.program}
            data-active={analysisConnection.program || undefined}
            onClick={analysisConnection.onProgram}
          >
            Programmatic Distribution
          </button>
        </div>
        {analysisConnection.program ? (
          <>
            <div className="site-context-field">
              <span>Program</span>
              <div className="site-season-toggle" role="group" aria-label="Program categories">
                {PROGRAM_GROUPS.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    data-layer={group.id}
                    aria-pressed={analysisConnection.programLayers[group.id]}
                    onClick={() => analysisConnection.onProgramLayer(group.id, !analysisConnection.programLayers[group.id])}
                  >
                    <i aria-hidden="true" />
                    {group.label}
                  </button>
                ))}
              </div>
            </div>
            <p className="site-strategy-note">Halos mark the assigned role. They do not steer the veins.</p>
          </>
        ) : null}
      </section>
      {network ? (
        <section className="site-strategy-section" aria-label="Generation">
          <h3>Generate strategy variations</h3>
          <button type="button" disabled={!network.study || network.generating} onClick={network.onGenerateStrategy}>{network.generating ? "Generating" : "Generate strategy variations"}</button>
        </section>
      ) : null}
      <section className="site-strategy-section site-analysis-connect" aria-label="Zoning selection">
        <div className="site-analysis-toolbar">
          <button
            type="button"
            disabled={zoning.disabled}
            aria-pressed={zoning.selected}
            data-active={zoning.selected || undefined}
            title={zoning.disabled ? "Select a saved iteration." : "Use the iteration on the site for zoning."}
            onClick={zoning.onSelect}
          >
            Use for Zoning
          </button>
        </div>
      </section>
    </div>
  );
}
