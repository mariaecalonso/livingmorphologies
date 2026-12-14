"use client";

import { useEffect, useState } from "react";
import source from "@/content/designers-notes/notes.source.json";
import { comparisonLabels, isComparisonKind, type ComparisonKind } from "@/lib/designers-notes/comparison";
import shell from "@/components/demo-workflow/demo-workflow.module.css";
import styles from "@/components/designers-notes/designers-notes.module.css";

const SHEETS = ["Design Statement & AI Collaboration", "Design Decisions"] as const;

type Figure = { caption: string; src: string | null; reconstructed?: boolean };
type Plate = { caption: string; src: string | null; reconstructed?: boolean; layout?: "row" | "stack"; figures?: Figure[] };

type Decision = {
  id: string;
  status: string;
  approved: boolean;
  title: string;
  phase: string;
  chapter: string;
  comparison: {
    kind: string;
    labels?: string[];
    left: Plate;
    right: Plate;
    publicNote: string;
  };
  display: {
    approach: string;
    decision: string;
    significance: string;
    reasoning: string;
  };
};

const NOTES = source as {
  statement: { title: string; minWords: number; text: string; provisional?: string };
  aiUse: { title: string; minWords: number; text: string; provisional?: string };
  decisions: Decision[];
};

function viewFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const sheet = params.get("notesSheet") === "decisions" ? 1 : 0;
  const raw = Number(params.get("notesMoment"));
  const moment = Number.isInteger(raw) && raw >= 1 && raw <= NOTES.decisions.length ? raw - 1 : 0;
  return { sheet, moment };
}

function written(value: string, minimum?: number) {
  const text = value.trim();
  if (text) return text;
  if (minimum) return `Student text has not been written. Minimum ${minimum} words.`;
  return "Student text has not been written.";
}

function Arrow({ direction }: { direction: "previous" | "next" }) {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <path d={direction === "previous" ? "M7.75 2.5 4.25 6l3.5 3.5" : "M4.25 2.5 7.75 6l-3.5 3.5"} />
    </svg>
  );
}

function figuresOf(plate: Plate): Figure[] {
  if (plate.figures && plate.figures.length > 0) return plate.figures;
  return [{ caption: plate.caption, src: plate.src, reconstructed: plate.reconstructed }];
}

function PlateFrame({ label, figure, grouped = false }: { label: string; figure: Figure; grouped?: boolean }) {
  const name = figure.reconstructed ? `Reconstructed · ${figure.caption}` : figure.caption;
  const caption = grouped ? (name || label) : name ? `${label} · ${name}` : label;
  return (
    <figure className={styles.plate}>
      {figure.src ? (
        <img src={figure.src} alt="" />
      ) : (
        <p className={styles.missing}>No comparison image is stored for this moment.</p>
      )}
      <figcaption className={styles.caption}><strong>{caption}</strong></figcaption>
    </figure>
  );
}

function PlateColumn({ label, plate }: { label: string; plate: Plate }) {
  const figures = figuresOf(plate);
  if (figures.length < 2) return <PlateFrame label={label} figure={figures[0]} />;
  return (
    <div className={plate.layout === "row" ? styles.row : styles.stack} data-column={label}>
      {figures.map((figure) => (
        <PlateFrame key={`${figure.src ?? "missing"}-${figure.caption}`} label={label} figure={figure} grouped />
      ))}
    </div>
  );
}

function Field({ label, value, emptyLabel }: { label: string; value: string; emptyLabel?: string }) {
  const empty = value.trim().length === 0;
  return (
    <>
      <dt>{label}</dt>
      <dd className={empty ? styles.reserve : undefined}>{empty && emptyLabel ? emptyLabel : written(value)}</dd>
    </>
  );
}

function Essay({
  title,
  text,
  provisional,
  minWords,
}: {
  title: string;
  text: string;
  provisional?: string;
  minWords: number;
}) {
  const student = text.trim();
  const summary = (provisional ?? "").trim();
  const provisionalOnly = !student && summary.length > 0;
  const paragraphs = (provisionalOnly ? summary : written(text, minWords)).split(/\n\n+/);
  return (
    <>
      <p className={styles.kicker}>{title}</p>
      {provisionalOnly ? <p className={styles.status}>Provisional research summary · not student-authored</p> : null}
      {paragraphs.map((paragraph) => (
        <p key={paragraph.slice(0, 48)} className={styles.body}>{paragraph}</p>
      ))}
    </>
  );
}

export function DesignersNotes() {
  const [view, setView] = useState({ sheet: 0, moment: 0 });
  useEffect(() => {
    const apply = () => setView(viewFromLocation());
    apply();
    window.addEventListener("popstate", apply);
    return () => window.removeEventListener("popstate", apply);
  }, []);
  const decision = NOTES.decisions[view.moment];
  const kind: ComparisonKind = isComparisonKind(decision.comparison.kind) ? decision.comparison.kind : "before-after";
  const [leftLabel, rightLabel] = comparisonLabels(kind, decision.comparison.labels);
  const sheetName = view.sheet === 0 ? "statement" : "decisions";

  return (
    <div
      className={shell.demo}
      data-notes-root=""
      data-notes-sheet={sheetName}
      data-notes-moment={decision.id}
    >
      <header className={shell.header}>
        <h2 className={`${shell.title} home-overview-title`}>{SHEETS[view.sheet]}</h2>
        <p className={shell.announce} aria-live="polite">{SHEETS[view.sheet]}</p>
        <div className={shell.tools}>
          <nav className={shell.nav} aria-label="Designer's Notes sheets">
            {SHEETS.map((name, index) => (
              <button
                key={name}
                type="button"
                className={shell.navItem}
                aria-current={view.sheet === index ? "step" : undefined}
                aria-label={name}
                onClick={() => setView((current) => ({ ...current, sheet: index }))}
              >
                <span className={shell.chapterIndex}>{String(index + 1).padStart(2, "0")}</span>
              </button>
            ))}
          </nav>
        </div>
      </header>
      <div className={shell.stage}>
        <div className={shell.canvas}>
          {view.sheet === 0 ? (
            <div className={styles.sheet}>
              <div className={styles.split}>
                <article className={styles.statement} data-notes-statement="" data-notes-provisional={NOTES.statement.text.trim() ? undefined : "true"}>
                  <Essay title={NOTES.statement.title} text={NOTES.statement.text} provisional={NOTES.statement.provisional} minWords={NOTES.statement.minWords} />
                </article>
                <article className={styles.collaboration} data-notes-ai="" data-notes-provisional={NOTES.aiUse.text.trim() ? undefined : "true"}>
                  <Essay title={NOTES.aiUse.title} text={NOTES.aiUse.text} provisional={NOTES.aiUse.provisional} minWords={NOTES.aiUse.minWords} />
                </article>
              </div>
            </div>
          ) : (
            <div className={styles.sheet}>
              <div className={styles.moments} role="group" aria-label="Decision moments">
                <button
                  type="button"
                  className={`${shell.control} ${styles.pager}`}
                  aria-label="Previous decision"
                  disabled={view.moment === 0}
                  onClick={() => setView((current) => ({ ...current, moment: current.moment - 1 }))}
                >
                  <Arrow direction="previous" />
                </button>
                {NOTES.decisions.map((item, index) => (
                  <button
                    key={item.id}
                    type="button"
                    className={shell.navItem}
                    aria-current={view.moment === index ? "step" : undefined}
                    aria-label={`${item.id} ${item.title}`}
                    onClick={() => setView((current) => ({ ...current, moment: index }))}
                  >
                    <span className={shell.chapterIndex}>{item.id}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className={`${shell.control} ${styles.pager}`}
                  aria-label="Next decision"
                  disabled={view.moment === NOTES.decisions.length - 1}
                  onClick={() => setView((current) => ({ ...current, moment: current.moment + 1 }))}
                >
                  <Arrow direction="next" />
                </button>
              </div>
              <div className={styles.decision}>
                <PlateColumn label={leftLabel} plate={decision.comparison.left} />
                <PlateColumn label={rightLabel} plate={decision.comparison.right} />
                <div className={styles.copy}>
                  <p className={styles.phase}>{decision.chapter}</p>
                  <h3 className={styles.name}>{decision.id} · {decision.title}</h3>
                  <p className={styles.phase}>Provisional · pending student confirmation</p>
                  <dl className={styles.fields}>
                    <Field label="Original approach" value={decision.display.approach} />
                    <Field label="Methodological decision" value={decision.display.decision} />
                    <Field label="Architectural significance" value={decision.display.significance} />
                    <Field label="Confirmation" value={decision.display.reasoning} emptyLabel="Student confirmation is still required." />
                  </dl>
                  {decision.comparison.publicNote ? (
                    <p className={styles.note}>
                      <span className={styles.kicker}>Comparison</span>
                      {decision.comparison.publicNote}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
