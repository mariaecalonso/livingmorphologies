"use client";

import { MORPH_STAGE_ORDER, MORPH_STAGES, type MorphRelation, type MorphStage } from "./network-morphogenesis";

const STAGE_NUMBER = new Map(MORPH_STAGE_ORDER.map((stage, index) => [stage, String(index + 1).padStart(2, "0")]));

function visualState(
  stage: MorphStage,
  current: MorphStage | null,
  relation: MorphRelation,
  finished: boolean,
) {
  const here = current ? MORPH_STAGE_ORDER.indexOf(current) : -1;
  const index = MORPH_STAGE_ORDER.indexOf(stage);
  if (relation.role === "pass") {
    if (finished || index < here) return "done";
    if (index === here) return "now";
    return "wait";
  }
  if (finished || here > index) return relation.role === "within" ? "within" : "absent";
  return "wait";
}

function FieldGrid() {
  const lines = [];
  for (let x = 18; x <= 342; x += 36) lines.push(<line key={`v${x}`} x1={x} y1="12" x2={x} y2="208" />);
  for (let y = 16; y <= 208; y += 32) lines.push(<line key={`h${y}`} x1="12" y1={y} x2="348" y2={y} />);
  return <g className="grid">{lines}</g>;
}

function StageDiagram({ stage }: { stage: MorphStage }) {
  return (
    <div className="site-morph-diagram" data-stage={stage} aria-hidden="true">
      <svg viewBox="0 0 360 220" preserveAspectRatio="xMidYMid meet">
        <FieldGrid />
        {stage === "discretization" ? (
          <g className="dots">
            {Array.from({ length: 40 }, (_, index) => {
              const column = index % 8;
              const row = Math.floor(index / 8);
              return <circle key={index} className="dot" cx={42 + column * 38} cy={36 + row * 34} r="4.2" />;
            })}
          </g>
        ) : null}
        {stage === "exploration" ? (
          <>
            <path className="draw" pathLength="100" d="M48 158 C 92 156, 118 78, 168 86 C 214 94, 228 48, 268 58" />
            <path className="branch" pathLength="100" d="M168 86 C 198 118, 236 156, 292 138" />
            <path className="lead" pathLength="100" d="M48 158 C 92 156, 118 78, 168 86 C 214 94, 228 48, 268 58" />
            <circle className="origin" cx="48" cy="158" r="8" />
            <circle className="terminal" cx="268" cy="58" r="9" />
            <circle className="terminal" cx="304" cy="132" r="9" />
          </>
        ) : null}
        {stage === "coalescence" ? (
          <>
            <path className="body" d="M40 150 C 78 148, 96 84, 132 92" />
            <path className="body" d="M228 70 C 262 52, 300 96, 324 88" />
            <path className="bridge" pathLength="100" d="M132 92 C 164 108, 196 86, 228 70" />
            <circle className="origin" cx="40" cy="150" r="8" />
            <circle className="terminal" cx="324" cy="88" r="9" />
          </>
        ) : null}
        {stage === "reinforcement" ? (
          <>
            <path className="keep" d="M168 64 C 188 96, 196 132, 176 168" />
            <path className="trunk" d="M36 150 C 84 146, 124 78, 188 90 C 248 102, 292 64, 328 74" />
            <circle className="origin" cx="36" cy="150" r="8" />
            <circle className="terminal" cx="328" cy="74" r="9" />
          </>
        ) : null}
        {stage === "pruning" ? (
          <>
            <path className="body" d="M44 154 C 86 70, 150 52, 188 96 C 220 134, 276 138, 320 86" />
            <path className="spur" d="M188 96 C 166 124, 132 146, 96 176" />
            <circle className="origin" cx="44" cy="154" r="8" />
            <circle className="terminal" cx="320" cy="86" r="9" />
          </>
        ) : null}
        {stage === "resolution" ? (
          <>
            <path className="body" d="M42 156 C 90 78, 148 58, 186 100 C 214 130, 260 142, 318 84" />
            <path className="body quiet" d="M186 100 C 210 78, 248 62, 286 70" />
            <circle className="origin" cx="42" cy="156" r="8" />
            <circle className="terminal" cx="318" cy="84" r="9" />
            <circle className="terminal" cx="286" cy="70" r="9" />
          </>
        ) : null}
      </svg>
    </div>
  );
}

function StageList({
  current,
  relations,
  finished,
}: {
  current: MorphStage | null;
  relations: Record<MorphStage, MorphRelation>;
  finished: boolean;
}) {
  return (
    <ol className="site-morph-stages" aria-label="Morphogenesis stages">
      {MORPH_STAGE_ORDER.map((stage) => {
        const relation = relations[stage];
        const state = visualState(stage, current, relation, finished);
        const host = relation.host ? MORPH_STAGES[relation.host].title : "";
        return (
          <li
            key={stage}
            data-state={state}
            aria-current={state === "now" ? "step" : undefined}
            aria-label={
              state === "within"
                ? `${MORPH_STAGES[stage].title}, inside ${host}`
                : state === "absent"
                  ? `${MORPH_STAGES[stage].title}, not run`
                  : MORPH_STAGES[stage].title
            }
          >
            <i />
            <span>
              {MORPH_STAGES[stage].title}
              {state === "within" ? <small>Inside {host.toLowerCase()}</small> : null}
              {state === "absent" ? <small>Not run</small> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const EMPTY_RELATIONS: Record<MorphStage, MorphRelation> = {
  discretization: { role: "pass", host: null },
  exploration: { role: "pass", host: null },
  coalescence: { role: "pass", host: null },
  reinforcement: { role: "pass", host: null },
  pruning: { role: "pass", host: null },
  resolution: { role: "pass", host: null },
};

export function MorphogenesisPanel({
  stage,
  recording,
  playing,
  finished,
  complete,
  relations,
  onReveal,
}: {
  stage: MorphStage | null;
  recording: boolean;
  playing: boolean;
  finished: boolean;
  complete: boolean;
  relations: Record<MorphStage, MorphRelation>;
  onReveal: () => void;
}) {
  const reveal = (
    <div className="site-analysis-toolbar site-program-step">
      <button type="button" onClick={onReveal}>Reveal Selected Network</button>
    </div>
  );
  const shown = relations ?? EMPTY_RELATIONS;
  if (recording || !stage) {
    return (
      <section className="site-block site-specs site-morph-panel" aria-label="Network morphogenesis" data-paused="true">
        <p className="site-morph-kicker">Network morphogenesis</p>
        <h2 className="site-morph-title">Preparing</h2>
        <StageDiagram stage="discretization" />
        <p className="site-morph-text">The live demonstration is being recorded from these points.</p>
        <StageList current={null} relations={shown} finished={false} />
      </section>
    );
  }
  if (finished) {
    return (
      <section className="site-block site-specs site-morph-panel" aria-label="Network morphogenesis" data-paused="true">
        <p className="site-morph-kicker">Network morphogenesis</p>
        <h2 className="site-morph-title">Demonstration result</h2>
        <StageDiagram stage="resolution" />
        <p className="site-morph-text">A live growth from these points. Iteration 160 remains the selected zoning network.</p>
        <StageList current="resolution" relations={shown} finished />
        {reveal}
      </section>
    );
  }
  const copy = MORPH_STAGES[stage];
  return (
    <section className="site-block site-specs site-morph-panel" aria-label="Network morphogenesis" data-paused={playing ? undefined : "true"}>
      <p className="site-morph-kicker">Network morphogenesis</p>
      <p className="site-morph-index">
        <span className="site-morph-number">{STAGE_NUMBER.get(stage)}</span>
        <span className="site-morph-count">/ {String(MORPH_STAGE_ORDER.length).padStart(2, "0")}</span>
      </p>
      <h2 className="site-morph-title">{copy.title}</h2>
      <StageDiagram stage={stage} />
      <p className="site-morph-text">{copy.text}</p>
      <StageList current={stage} relations={shown} finished={false} />
      {complete ? reveal : null}
    </section>
  );
}
