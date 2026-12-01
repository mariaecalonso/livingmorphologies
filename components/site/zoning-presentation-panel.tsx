"use client";

import type { PocketFit } from "@/lib/skill5/pocket-feasibility";

export type ZoningPresentStage = "network" | "pockets" | "assess" | "assign";

export type ZoningAssignmentCounts = {
  lobby: number;
  gathering: number;
  workspace: number;
};

export type ZoningInspection = {
  fit: PocketFit;
  areaSqFt: number;
  spanEastFt: number;
  spanNorthFt: number;
  footprints: number;
  suggestion: string;
};

const STAGES = [
  { id: "network", number: "01", title: "Selected Network" },
  { id: "pockets", number: "02", title: "Detect Spatial Pockets" },
  { id: "assess", number: "03", title: "Spatial Assessment" },
  { id: "assign", number: "04", title: "Architectural Assignment" },
] as const;

const FIT_LABEL: Record<PocketFit, string> = {
  plausible: "Plausible",
  marginal: "Marginal",
  unsuitable: "Unsuitable",
  remainder: "Parcel remainder",
};

function FieldGrid() {
  const lines = [];
  for (let x = 18; x <= 342; x += 36) lines.push(<line key={`v${x}`} x1={x} y1="12" x2={x} y2="208" />);
  for (let y = 16; y <= 208; y += 32) lines.push(<line key={`h${y}`} x1="12" y1={y} x2="348" y2={y} />);
  return <g className="grid">{lines}</g>;
}

function StageDiagram({ stage }: { stage: ZoningPresentStage }) {
  return (
    <div className="site-morph-diagram" data-stage={stage === "network" ? "resolution" : stage} aria-hidden="true">
      <svg viewBox="0 0 360 220" preserveAspectRatio="xMidYMid meet">
        <FieldGrid />
        <path className="draw" pathLength="100" d="M46 156 C 96 148, 118 78, 168 90 C 214 100, 236 52, 292 64" />
        <path className="branch" pathLength="100" d="M168 90 C 196 124, 232 158, 300 142" />
        {stage === "network" ? (
          <path className="lead" pathLength="100" d="M46 156 C 96 148, 118 78, 168 90 C 214 100, 236 52, 292 64" />
        ) : null}
        {stage !== "network" ? (
          <path className="pocket dashed" d="M28 28 H 332 V 196 H 28 Z" />
        ) : null}
        {stage === "pockets" ? (
          <>
            <path className="pocket" d="M78 148 C 108 132, 132 108, 150 96 C 132 118, 108 150, 78 148 Z" />
            <path className="pocket late" d="M188 86 C 214 70, 246 78, 262 98 C 236 112, 206 108, 188 86 Z" />
          </>
        ) : null}
        {stage === "assess" ? (
          <>
            <path className="pocket" d="M72 150 C 104 132, 128 108, 148 98 C 126 120, 100 154, 72 150 Z" />
            <path className="pocket orange" d="M186 92 C 214 74, 248 82, 262 104 C 234 118, 202 112, 186 92 Z" />
            <path className="pocket quiet" d="M210 148 C 236 136, 258 150, 248 168 C 222 174, 204 162, 210 148 Z" />
          </>
        ) : null}
        {stage === "assign" ? (
          <>
            <path className="pocket orange" d="M64 154 C 98 134, 126 112, 146 100 C 122 124, 92 158, 64 154 Z" />
            <path className="pocket late" d="M168 78 C 198 62, 232 70, 248 92 C 220 108, 186 102, 168 78 Z" />
            <path className="pocket paper late" d="M196 140 C 224 126, 252 138, 246 160 C 218 170, 190 156, 196 140 Z" />
          </>
        ) : null}
        <circle className="origin" cx="46" cy="156" r="8" />
        <circle className="terminal" cx="292" cy="64" r="9" />
        <circle className="terminal" cx="300" cy="142" r="9" />
      </svg>
    </div>
  );
}

function stageText(stage: ZoningPresentStage, iteration: number | null, concluding: boolean) {
  if (stage === "network") return `Iteration ${iteration ?? "—"} lies on the site. The veins stay white. Program and volume stay hidden.`;
  if (stage === "pockets") return "Enclosed faces fill in teal. The parcel remainder stays a dashed outline, so it does not cover those pockets.";
  if (stage === "assess") return "Each face keeps the classification it already has. A validated plan is drawn only where that test already found a place.";
  if (concluding) return "The saved regions rise to their recorded heights. This axonometric massing closes Zoning and is the form Cluster Integration receives.";
  return "Detection draws the enclosed faces. Assessment classifies them. These regions are the designer’s saved program.";
}

export function ZoningPresentationPanel({
  stage,
  iteration,
  inspection,
  assignment = null,
  concluding = false,
}: {
  stage: ZoningPresentStage;
  iteration: number | null;
  inspection: ZoningInspection | null;
  assignment?: ZoningAssignmentCounts | null;
  concluding?: boolean;
}) {
  const shown = STAGES.filter((item) => item.id !== "assess");
  const current = shown.find((item) => item.id === stage) ?? shown[0];
  const here = Math.max(0, shown.findIndex((item) => item.id === stage));
  return (
    <section className="site-block site-specs site-morph-panel" aria-label="Zoning presentation">
      <p className="site-morph-kicker">Zoning</p>
      <p className="site-morph-index">
        <span className="site-morph-number">{String(here + 1).padStart(2, "0")}</span>
        <span className="site-morph-count">/ {String(shown.length).padStart(2, "0")}</span>
      </p>
      <h2 className="site-morph-title">{current.title}</h2>
      <StageDiagram stage={stage} />
      <p className="site-morph-text">{stageText(stage, iteration, concluding)}</p>
      {stage === "assign" && assignment ? (
        <dl className="site-morph-reading">
          <dt>Lobby</dt>
          <dd>{assignment.lobby}</dd>
          <dt>Gathering</dt>
          <dd>{assignment.gathering}</dd>
          <dt>Workspace</dt>
          <dd>{assignment.workspace}</dd>
        </dl>
      ) : null}
      {inspection ? (
        <dl className="site-morph-reading">
          <dt>Class</dt>
          <dd>{FIT_LABEL[inspection.fit]}</dd>
          <dt>Area</dt>
          <dd>{Math.round(inspection.areaSqFt).toLocaleString("en-US")} ft²</dd>
          <dt>Span</dt>
          <dd>{Math.round(inspection.spanEastFt)} ft east · {Math.round(inspection.spanNorthFt)} ft north</dd>
          <dt>Plans</dt>
          <dd>{inspection.footprints === 0 ? "None" : `${inspection.footprints} validated`}</dd>
          <dt>Suggested</dt>
          <dd>{inspection.suggestion || "None"}</dd>
        </dl>
      ) : null}
      <ol className="site-morph-stages" aria-label="Zoning stages">
        {shown.map((item, index) => {
          const state = index < here ? "done" : index === here ? "now" : "wait";
          return (
            <li key={item.id} data-state={state} aria-current={state === "now" ? "step" : undefined}>
              <i />
              <span>{item.title}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
