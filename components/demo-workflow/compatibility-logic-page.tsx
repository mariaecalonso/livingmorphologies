"use client";

import { useMemo, type CSSProperties, type ReactNode } from "react";
import study from "@/data/skill6/compatibility.json";
import { MODULE_STILLS } from "@/lib/demo-workflow/overview";
import { PROGRAM_LABEL, SITE_ARCHETYPES } from "@/lib/skill5/catalog";
import type { Skill5Program } from "@/lib/skill5/contract";
import styles from "@/components/demo-workflow/clustering-pages.module.css";

type Direction = {
  host: string;
  guest: string;
  compatible: boolean;
  testedPoses: number;
  denseChecks: number;
  poses: { verdict: string }[];
};

const PROGRAMS: Skill5Program[] = ["lobby", "workspace", "gathering"];
const PREFIX: Record<Skill5Program, string> = { lobby: "L", workspace: "W", gathering: "G", unassigned: "?" };

type ModuleCard = {
  id: string;
  name: string;
  code: string;
  group: Skill5Program;
  src: string;
};

const MODULES: ModuleCard[] = SITE_ARCHETYPES.flatMap((entry, index) => {
  if (entry.program == null) return [];
  const peers = SITE_ARCHETYPES.filter((item) => item.program === entry.program);
  const local = peers.findIndex((item) => item.archetypeId === entry.archetypeId);
  return [{
    id: entry.archetypeId,
    name: entry.name,
    code: `${PREFIX[entry.program]}${local + 1}`,
    group: entry.program,
    src: MODULE_STILLS[index]?.src ?? "",
  }];
});

const GROUPS = PROGRAMS.map((id) => ({
  id,
  label: PROGRAM_LABEL[id],
  items: MODULES.filter((item) => item.group === id),
}));

function Cube({ copper }: { copper?: "left" | "right" | "top" }) {
  const fill = (face: "left" | "right" | "top") => (copper === face ? "rgba(199, 126, 95, 0.55)" : "rgba(242, 242, 238, 0.08)");
  const stroke = (face: "left" | "right" | "top") => (copper === face ? "#c77e5f" : "rgba(242, 242, 238, 0.82)");
  return (
    <svg viewBox="0 0 48 44" aria-hidden="true">
      <polygon points="24,4 44,14 24,24 4,14" fill={fill("top")} stroke={stroke("top")} strokeWidth="1.2" strokeLinejoin="round" />
      <polygon points="4,14 24,24 24,40 4,30" fill={fill("left")} stroke={stroke("left")} strokeWidth="1.2" strokeLinejoin="round" />
      <polygon points="24,24 44,14 44,30 24,40" fill={fill("right")} stroke={stroke("right")} strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}

function Arrow({ flow }: { flow?: boolean }) {
  return (
    <svg className={flow ? styles.compatFlow : styles.compatArrow} viewBox="0 0 28 10" aria-hidden="true">
      <path pathLength={flow ? 1 : undefined} d="M1 5 H23" />
      <path pathLength={flow ? 1 : undefined} d="M18 1 L25 5 L18 9" />
    </svg>
  );
}

function Fork() {
  return (
    <svg className={styles.compatFork} viewBox="0 0 64 100" preserveAspectRatio="none" aria-hidden="true">
      <path data-arm="top" pathLength="1" d="M0 50 H16 V25 H50" />
      <path data-arm="bot" pathLength="1" d="M16 50 V75 H50" />
      <polygon data-arm="top" points="62,25 50,21 50,29" />
      <polygon data-arm="bot" points="62,75 50,71 50,79" />
    </svg>
  );
}

const KEEPS = [
  { kind: "region" as const, label: "Coherent region", note: "1" },
  { kind: "area" as const, label: "Contact area", note: `≥ ${study.thresholds.minContactArea}` },
  { kind: "gap" as const, label: "Residual gap", note: `≤ ${study.thresholds.contactTolerance}` },
  { kind: "normal" as const, label: "Opposed normals", note: `≤ −${study.thresholds.normalOpposition}` },
  { kind: "cross" as const, label: "Crossing", note: `≤ ${study.thresholds.maxPenetration}` },
  { kind: "overlap" as const, label: "Overlap", note: "≤ 0.05" },
];

/** Chapter 03 compatibility diagram 02. Pair, direction, then the two tests. */
export function CompatibilityTestingDiagram({ flow = "across" }: { flow?: "across" | "down" }) {
  return (
    <div className={styles.compatDiagram} data-flow={flow}>
      <div className={styles.compatTest}>
        <Stage title="Pair" detail="Two modules">
          <span><Cube /><b>A</b></span>
          <span><Cube copper="right" /><b>B</b></span>
        </Stage>
        <Arrow flow />
        <Stage title="Direction" detail="One module hosts the other">
          <span><Cube /><b>Host</b></span>
          <Arrow />
          <span><Cube copper="right" /><b>Guest</b></span>
        </Stage>
        <Fork />
        <div className={styles.compatBranches}>
          <Stage title="A to A" detail="Same module">
            <span><Cube /><b>A</b></span>
            <Arrow />
            <span><Cube /><b>A</b></span>
          </Stage>
          <Stage title="A to B" detail="Two different modules">
            <span><Cube /><b>A</b></span>
            <Arrow />
            <span><Cube copper="right" /><b>B</b></span>
          </Stage>
        </div>
      </div>
      <p className={styles.compatRule}>Different modules are tested both ways. The same module is tested once.</p>
    </div>
  );
}

/** Chapter 03 compatibility diagram 03. The six pose filters. */
export function CompatibilityFilteringDiagram({ flow = "across" }: { flow?: "across" | "down" }) {
  return (
    <div className={styles.compatDiagram} data-flow={flow}>
      <p className={styles.compatPose}>A pose is one kept seat of the guest on the host.</p>
      <div className={styles.compatKeep}>
        <ul className={styles.compatChecks}>
          {KEEPS.map((item, step) => (
            <li key={item.kind} style={{ "--step": step } as CSSProperties}>
              <KeepMark kind={item.kind} />
              <span>{item.label}</span>
              <small>{item.note}</small>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Stage({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <figure className={styles.compatStage}>
      <p>{title}</p>
      <div>{children}</div>
      <figcaption>{detail}</figcaption>
    </figure>
  );
}

function KeepMark({ kind }: { kind: "region" | "area" | "gap" | "normal" | "cross" | "overlap" }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {kind === "region" ? (
        <path d="M6 12 C6 7 10 5 12 5 C14 5 18 7 18 12 C18 16 15 19 12 19 C9 19 6 16 6 12 Z" fill="rgba(73, 215, 222, 0.16)" />
      ) : null}
      {kind === "area" ? (
        <>
          <rect x="3" y="8" width="12" height="12" fill="none" stroke="currentColor" />
          <rect x="9" y="4" width="12" height="12" fill="rgba(73, 215, 222, 0.18)" stroke="currentColor" />
        </>
      ) : null}
      {kind === "gap" ? (
        <>
          <path d="M4 6 V18" />
          <path d="M20 6 V18" />
          <path d="M8 12 H16" strokeDasharray="2 2" />
        </>
      ) : null}
      {kind === "normal" ? (
        <>
          <path d="M6 18 L6 6" />
          <path d="M4 8 L6 5 L8 8" />
          <path d="M18 6 L18 18" />
          <path d="M16 16 L18 19 L20 16" />
        </>
      ) : null}
      {kind === "cross" ? (
        <>
          <path d="M6 6 L18 18" />
          <path d="M18 6 L6 18" />
        </>
      ) : null}
      {kind === "overlap" ? (
        <>
          <circle cx="10" cy="12" r="6" fill="none" />
          <circle cx="14" cy="12" r="6" fill="rgba(73, 215, 222, 0.16)" />
        </>
      ) : null}
    </svg>
  );
}

/** The stored pair study of the 15 selected modules, read before Initial Clustering attaches. */
export function CompatibilityLogicPage() {
  const reading = useMemo(() => {
    const directions = study.pairs.flatMap((pair) => pair.directions as Direction[]);
    const byKey = new Map(directions.map((direction) => [`${direction.host}|${direction.guest}`, direction]));
    const passing = directions.filter((direction) => direction.compatible);
    const poses = passing.flatMap((direction) => direction.poses);
    return {
      pairs: study.totalPairs,
      directions: directions.length,
      passing: passing.length,
      pairsWithPass: study.pairs.filter((pair) => pair.directions.some((direction) => direction.compatible)).length,
      poses: poses.length,
      byKey,
    };
  }, []);
  return (
    <div className={`${styles.page} ${styles.compatPage}`} data-publication-class="demo" data-publication-source="skill6-compatibility">
      <div className={styles.compatBody}>
        <ol className={styles.compatSteps}>
          <li>
            <p className={styles.compatName}><b>01</b>Archetype tiles</p>
            <div className={styles.compatMods}>
              {GROUPS.map((group) => (
                <div key={group.id} className={styles.compatGroup}>
                  <p>{group.label}</p>
                  <div className={styles.compatThumbs}>
                    {group.items.map((item) => (
                      <figure key={item.id}>
                        {item.src ? <img src={item.src} alt="" /> : null}
                        <figcaption title={item.name}>{item.code}</figcaption>
                      </figure>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </li>
          <li>
            <p className={styles.compatName}><b>02</b>Testing</p>
            <CompatibilityTestingDiagram />
          </li>
          <li>
            <p className={styles.compatName}><b>03</b>Filtering</p>
            <CompatibilityFilteringDiagram />
          </li>
          <li className={styles.compatCache}>
            <p className={styles.compatName}><b>04</b>Cache</p>
            <div className={styles.compatCacheRow}>
              <ul className={styles.compatStats}>
                <li style={{ "--step": 0 } as React.CSSProperties}><strong>{reading.passing}</strong><span>of {reading.directions} directions</span></li>
                <li style={{ "--step": 1 } as React.CSSProperties}><strong>{reading.pairsWithPass}</strong><span>of {reading.pairs} pairs</span></li>
                <li style={{ "--step": 2 } as React.CSSProperties}><strong>{reading.poses}</strong><span>poses kept</span></li>
              </ul>
              <p className={styles.compatCacheNote}>Kept for the engines</p>
            </div>
          </li>
        </ol>
        <section className={styles.matrixFrame} aria-label="Pose cache">
          <p className={styles.matrixLead}>
            <span>Pose cache</span>
            <span>Cyan number = cached poses</span>
          </p>
          <table className={styles.matrix}>
            <colgroup>
              <col className={styles.matrixColGroup} />
              <col className={styles.matrixColCode} />
              {MODULES.map((item) => <col key={item.id} />)}
            </colgroup>
            <thead>
              <tr>
                <th className={styles.matrixCorner} rowSpan={2} colSpan={2}><span>Host</span></th>
                {GROUPS.map((group) => (
                  <th key={group.id} className={styles.matrixBand} colSpan={group.items.length} scope="colgroup">{group.label}</th>
                ))}
              </tr>
              <tr>
                {MODULES.map((guest) => (
                  <th key={guest.id} data-group={guest.group} scope="col">{guest.code}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {GROUPS.map((group, groupIndex) => {
                const rowBase = GROUPS.slice(0, groupIndex).reduce((sum, item) => sum + item.items.length, 0);
                return group.items.map((host, index) => {
                  const row = rowBase + index;
                  return (
                    <tr key={host.id} data-band={index === 0 ? "true" : undefined}>
                      {index === 0 ? <th className={styles.matrixBand} rowSpan={group.items.length} scope="rowgroup">{group.label}</th> : null}
                      <th data-group={host.group} scope="row">{host.code}</th>
                      {MODULES.map((guest, column) => {
                        const direction = reading.byKey.get(`${host.id}|${guest.id}`);
                        const pass = direction?.compatible === true;
                        const band = column > 0 && guest.group !== MODULES[column - 1].group;
                        return (
                          <td
                            key={guest.id}
                            data-pass={pass ? "true" : "false"}
                            data-band={band ? "true" : undefined}
                            style={pass ? { "--cache-at": `${(9.3 + (row * MODULES.length + column) * 0.011).toFixed(3)}s` } as React.CSSProperties : undefined}
                            title={pass ? `${host.name} to ${guest.name}, ${direction.poses.length} poses` : `${host.name} to ${guest.name}, no passing pose`}
                          >
                            {pass ? direction.poses.length : ""}
                          </td>
                        );
                      })}
                    </tr>
                  );
                });
              })}
            </tbody>
          </table>
          <p className={styles.matrixNote}>Rows are hosts, columns are guests.</p>
        </section>
      </div>
    </div>
  );
}
