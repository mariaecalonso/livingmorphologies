/**
 * Record violations for the stored 220 panels and 48 bridges.
 * Does not rebuild the proposal.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { assessTrialPieces } from "@/lib/interpretation/pipeline/enclosure-constraints";

const file = "data/interpretation/three-room-trial-geometry.json";
const body = JSON.parse(readFileSync(file, "utf8")) as { findings?: string[] };
body.findings = assessTrialPieces();
writeFileSync(file, JSON.stringify(body, null, 2));
for (const line of body.findings) console.log(line);
if (body.findings.length === 0) console.log("no violations");
