import fs from "fs";

const raw = JSON.parse(fs.readFileSync("lib/cinematic-opening-paths.json", "utf8"));
const core = { x: 1180, y: 560 };
const paths = raw.paths
  .map((p, i) => {
    const start = p.points[0];
    const dist = Math.hypot(start.x - core.x, start.y - core.y);
    const isMain = p.length > 900;
    return {
      id: i,
      points: p.points,
      length: p.length,
      delay: isMain ? 0.35 + (i % 4) * 0.28 : 1.6 + (dist / 2200) * 2.8 + (i % 5) * 0.15,
      draw: isMain ? 2.4 + p.length / 1800 : 1.4 + p.length / 2200,
      width: isMain ? 2.6 + Math.min(2.2, p.length / 1200) : 1.1 + Math.min(1.2, p.length / 1600),
      tone: i % 5 === 0 ? "coral" : i % 3 === 0 ? "teal" : "white",
      pulse: 0.55 + (i % 7) * 0.07,
    };
  })
  .sort((a, b) => a.delay - b.delay);

paths.forEach((p, i) => {
  p.id = i;
});

const body = `/** Auto-traced opening branch paths from frames 02–04 growth vs frame 01. */
export type OpeningBranch = {
  id: number;
  points: Array<{ x: number; y: number }>;
  length: number;
  delay: number;
  draw: number;
  width: number;
  tone: "white" | "teal" | "coral";
  pulse: number;
};

export const OPENING_BRANCHES: OpeningBranch[] = ${JSON.stringify(paths, null, 2)};
`;

fs.writeFileSync("lib/cinematic-opening-branches.ts", body);
console.log("wrote", paths.length, "branches");
