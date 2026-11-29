"use client";

import { useSyncExternalStore } from "react";
import type { StrategyAnalysisVisibility } from "./strategy-analysis-layer";
import { PROGRAM_GROUPS, type ProgramGroupId, type ProgramVisibility } from "./program-distribution-layer";
import { MORPH_STAGES, type MorphStage } from "./network-morphogenesis";
import { pedestrianCandidates } from "./site-network-candidates";
import type { NetworkNodeKind, SiteNetworkStudy, StrategyOrigin } from "./site-network";
import { TYPOLOGY_INTENTS, type TypologyAttractor, type TypologyIntent } from "./typology-attractors";
import { TYPOLOGY_COLOR } from "./typology-attractor-layer";

const EMPTY_EDIT = { nodes: [], selectedId: null, candidates: [], selectedCandidateId: null };

function WaterGrowthControls({ study, selectedId }: { study: SiteNetworkStudy; selectedId: string | null }) {
  const selected = study.edit.nodes.find((node) => node.id === selectedId);
  if (selected?.surface !== "water") return null;
  return (
    <div className="site-growth-zone">
      <h3>Over-water growth</h3>
      {selected.water ? (
        <>
          <label>
            Width, ft
            <input
              type="number"
              min={36}
              max={160}
              step={2}
              value={selected.water.widthFt}
              onChange={(event) => study.setGrowthWidth(selected.id, Number(event.target.value))}
            />
          </label>
          <button type="button" title="The bay stays closed outside this zone." onClick={() => study.clearGrowth(selected.id)}>Remove growth zone</button>
        </>
      ) : (
        <>
          <button type="button" title="No growth zone. The attractor stays disconnected from the land." onClick={() => study.restoreGrowth(selected.id)}>Open growth zone</button>
        </>
      )}
    </div>
  );
}

const ORIGIN_LABEL: Record<StrategyOrigin, string> = {
  "measured-access": "Measured access",
  "city-edge": "City-edge proposal",
  "mapped-approach": "Mapped approach",
  waterfront: "Waterfront",
  internal: "Inland",
  "road-buffered": "Road distance",
};

function originLabel(origin: StrategyOrigin) {
  return ORIGIN_LABEL[origin];
}

function nodeRecord(node: { strategy?: { origin: StrategyOrigin; unverified: boolean } | null }) {
  if (!node.strategy) return "placed" as const;
  if (node.strategy.unverified) return "unverified" as const;
  if (node.strategy.origin === "city-edge" || node.strategy.origin === "mapped-approach") return "proposed" as const;
  return "measured" as const;
}

const RECORD_LABEL = { unverified: "Unverified", measured: "Measured", proposed: "Proposed", placed: "Placed" };

function nodeEvidence(node: { strategy?: { unverified: boolean; waterfrontFeet: number | null; shoreFeet: number | null; openRays: number | null; macarthurFeet: number | null; exposed: boolean | null; shaded: boolean | null } | null }) {
  const trace = node.strategy;
  if (!trace) return "Placed by hand. No site-analysis record on this node.";
  const parts: string[] = [];
  if (trace.unverified) parts.push("Unverified access contact");
  if (typeof trace.waterfrontFeet === "number") parts.push(`${Math.round(trace.waterfrontFeet)} ft from the coastline`);
  if (trace.openRays === null) parts.push("Sightlines were not measured");
  else if (trace.shoreFeet === null) parts.push(`${trace.openRays} open sightlines, none to the shore`);
  else parts.push(`${trace.openRays} open sightlines, open shore ${Math.round(trace.shoreFeet)} ft`);
  if (typeof trace.macarthurFeet === "number") parts.push(`MacArthur ${Math.round(trace.macarthurFeet)} ft`);
  if (trace.exposed === true) parts.push("Sun exposed");
  if (trace.shaded === true) parts.push("Sun shaded");
  return parts.join(". ");
}

function useNetworkEdit(study: SiteNetworkStudy | null) {
  return useSyncExternalStore(
    (listener) => study ? study.subscribe(listener) : () => {},
    () => study?.edit ?? EMPTY_EDIT,
    () => EMPTY_EDIT,
  );
}

const ANALYSIS_LAYERS: { id: keyof StrategyAnalysisVisibility; label: string }[] = [
  { id: "measured", label: "Measured access" },
  { id: "proposed", label: "Proposed sources" },
  { id: "sight", label: "Sight and shore" },
  { id: "road", label: "Road distance" },
];

export function SiteStrategyPanel({
  network,
  typology,
  analysisConnection,
  morphogenesis,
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
    reading: boolean;
    networkShown: boolean;
    layers: StrategyAnalysisVisibility;
    onToggle: () => void;
    onNetwork: () => void;
    onLayer: (layer: keyof StrategyAnalysisVisibility, shown: boolean) => void;
    program: boolean;
    onProgram: () => void;
    programLayers: ProgramVisibility;
    onProgramLayer: (layer: ProgramGroupId, shown: boolean) => void;
  };
  morphogenesis: {
    active: boolean;
    recording: boolean;
    playing: boolean;
    paused: boolean;
    speed: 1 | 2 | 4;
    stage: MorphStage | null;
    complete: boolean;
    onToggle: () => void;
    onPlay: () => void;
    onRestart: () => void;
    onSpeed: (speed: 1 | 2 | 4) => void;
    onReveal: () => void;
  } | null;
}) {
  const edit = useNetworkEdit(network?.study ?? null);
  const sources = edit.nodes.filter((node) => node.kind === "source").length;
  const attractors = edit.nodes.filter((node) => node.kind === "attractor").length;
  const ready = sources > 0 && attractors > 0;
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
            {analysisConnection.reading ? "Reading site inputs" : analysisConnection.connected ? "Site analysis connected" : "Connect to Site Analysis Data"}
          </button>
        </div>
        <div className="site-analysis-studies">
          {analysisConnection.connected || analysisConnection.program ? (
            <button
              type="button"
              aria-pressed={analysisConnection.networkShown}
              data-active={analysisConnection.networkShown || undefined}
              onClick={analysisConnection.onNetwork}
            >
              {analysisConnection.networkShown ? "Hide network" : "Show network"}
            </button>
          ) : null}
        </div>
        <p className="site-strategy-note">These readings place sources and attractors. They do not steer the veins after that.</p>
        {analysisConnection.connected ? (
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
        ) : null}
        <div className="site-analysis-toolbar site-program-step">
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
            <ul className="site-analysis-legend site-program-legend" aria-label="Program roles">
              {PROGRAM_GROUPS.map((group) => (
                <li key={group.id} data-program={group.id}>
                  <i aria-hidden="true" />
                  {group.label}
                </li>
              ))}
            </ul>
            <p className="site-strategy-note">Halos mark the assigned role. They do not steer the veins.</p>
          </>
        ) : null}
        {morphogenesis ? (
          <>
            <div className="site-analysis-toolbar site-program-step">
              <button
                type="button"
                aria-pressed={morphogenesis.active}
                data-active={morphogenesis.active || undefined}
                onClick={morphogenesis.onToggle}
              >
                Network Morphogenesis
              </button>
            </div>
            {morphogenesis.active ? (
              <>
                <p className="site-strategy-note">Live demonstration from these points. It does not replace iteration 160.</p>
                <div className="site-analysis-studies site-morph-controls" role="group" aria-label="Demonstration playback">
                  <button type="button" onClick={morphogenesis.onPlay}>
                    {morphogenesis.playing || (morphogenesis.recording && !morphogenesis.paused) ? "Pause" : "Play"}
                  </button>
                  <button type="button" onClick={morphogenesis.onRestart} disabled={!morphogenesis.complete}>Restart</button>
                </div>
                <div className="site-season-toggle site-morph-speed" role="group" aria-label="Playback speed">
                  {([1, 2, 4] as const).map((speed) => (
                    <button key={speed} type="button" aria-pressed={morphogenesis.speed === speed} onClick={() => morphogenesis.onSpeed(speed)}>{speed}×</button>
                  ))}
                </div>
                {morphogenesis.complete ? (
                  <div className="site-analysis-toolbar site-program-step">
                    <button type="button" onClick={morphogenesis.onReveal}>Reveal Selected Network</button>
                  </div>
                ) : null}
              </>
            ) : null}
          </>
        ) : null}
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
          <p className="site-strategy-note">
            {network.editing
              ? "Network stays. Click the plan to add a point, then Regenerate to attach it."
              : "Choose Source or Attractor to add a point on this network, then Regenerate."}
          </p>
          <div className="site-kind-toggle" role="group" aria-label="Place in the view">
            <button type="button" data-kind="source" aria-pressed={network.tool === "source" && network.editing} data-active={(network.tool === "source" && network.editing) || undefined} onClick={() => network.onTool("source")}>Source</button>
            <button type="button" data-kind="attractor" aria-pressed={network.tool === "attractor" && network.editing} data-active={(network.tool === "attractor" && network.editing) || undefined} onClick={() => network.onTool("attractor")}>Attractor</button>
          </div>
          <div className="site-run-row" role="group" aria-label="Regenerate from field">
            <button type="button" title="Grow a new network from the current field points." disabled={!network.study || network.generating || network.running} onClick={network.onRegenerate}>Regenerate</button>
            <button type="button" title="Pauses live growth." disabled={!network.running} onClick={network.onPause}>Pause</button>
          </div>
          {network.notice ? <p className="site-strategy-note">{network.notice}</p> : null}
        </section>
      ) : null}
      {network ? (
        <section className="site-strategy-section" aria-label="Generation">
          <h3>Generate strategy variations</h3>
          <button type="button" disabled={!network.study || network.generating} onClick={network.onGenerateStrategy}>{network.generating ? "Generating" : "Generate strategy variations"}</button>
          <div className="site-run-row" role="group" aria-label="Live playback">
            <button type="button" title="Plays the editor simulation. It does not archive a network." data-active={network.running || undefined} disabled={!network.study || !ready} onClick={network.onRun}>Run</button>
            <button type="button" title="Clears the live trails in the editor. Saved networks stay." disabled={!network.study} onClick={network.onReset}>Reset</button>
          </div>
        </section>
      ) : null}
      <details className="site-strategy-section">
        <summary>Advanced</summary>
        {network?.study ? <WaterGrowthControls study={network.study} selectedId={edit.selectedId} /> : null}
        {network?.study ? (
          <ul className="site-strategy-nodes">
            {edit.nodes.map((node) => {
              const record = nodeRecord(node);
              const selected = node.id === edit.selectedId;
              return (
                <li key={node.id}>
                  <button type="button" data-kind={node.surface === "water" ? "water" : node.kind} data-record={record} data-active={selected || undefined} onClick={() => network.onSelect(node.id)}>
                    <i />
                    <b>{node.kind === "source" ? "Source" : "Attractor"}</b>
                    <span>{RECORD_LABEL[record]}{node.strategy ? ` · ${originLabel(node.strategy.origin)}` : ""}</span>
                  </button>
                  {selected ? <p className="site-strategy-note">{nodeEvidence(node)}</p> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {network ? <button type="button" disabled={!edit.selectedId} onClick={network.onDelete}>Delete selected</button> : null}
        <ArchitecturalAttractors typology={typology} />
      </details>
    </div>
  );
}

function ArchitecturalAttractors({
  typology,
}: {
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
}) {
  const label: Record<TypologyIntent, string> = { lobby: "Lobby", gathering: "Gathering", workspace: "Workspace" };
  return (
    <section className="site-strategy-section site-arch-attractors" aria-label="Architectural attractors">
      <details>
        <summary title="Planning markers. They do not feed the network.">Architectural attractors</summary>
        <div className="site-arch-types" role="group" aria-label="Typology to place">
          {TYPOLOGY_INTENTS.map((kind) => {
            const count = typology.points.filter((point) => point.typology === kind).length;
            return (
              <button
                key={kind}
                type="button"
                data-typology={kind}
                aria-pressed={typology.placing === kind}
                data-active={typology.placing === kind || undefined}
                onClick={() => typology.onPlacing(typology.placing === kind ? null : kind)}
              >
                <i style={{ background: TYPOLOGY_COLOR[kind], color: TYPOLOGY_COLOR[kind] }} />
                <b>{label[kind]}</b>
                <span>{count}</span>
              </button>
            );
          })}
        </div>
        <div className="site-arch-visibility">
          <label>
            <input type="checkbox" checked={typology.visible} onChange={(event) => typology.onVisible(event.target.checked)} />
            Show layer
          </label>
          {TYPOLOGY_INTENTS.map((kind) => (
            <label key={kind}>
              <input type="checkbox" checked={typology.types[kind]} onChange={(event) => typology.onType(kind, event.target.checked)} />
              {label[kind]}
            </label>
          ))}
        </div>
        {typology.placing ? <button type="button" onClick={() => typology.onPlacing(null)}>Navigate</button> : null}
        {typology.points.length > 0 ? (
          <ul className="site-strategy-nodes">
            {typology.points.map((point, index) => (
              <li key={point.id}>
                <button type="button" data-typology={point.typology} data-active={point.id === typology.selectedId || undefined} onClick={() => typology.onSelect(point.id)}>
                  <i style={{ background: TYPOLOGY_COLOR[point.typology] }} />
                  <b>{label[point.typology]} {typology.points.filter((item) => item.typology === point.typology).indexOf(point) + 1 || index + 1}</b>
                </button>
                <button type="button" aria-label={`Delete ${label[point.typology]}`} onClick={() => typology.onDelete(point.id)}>Delete</button>
              </li>
            ))}
          </ul>
        ) : null}
        <button type="button" disabled={typology.points.length === 0} onClick={typology.onClear}>Clear architectural attractors</button>
      </details>
    </section>
  );
}
