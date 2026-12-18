/**
 * Capture plans for independent compiled documents.
 * Planning does not write the Workflow archive.
 */
import { sheetHoldMs } from "../export/playback.mjs";
import { activeCaptureTargets } from "./discover-surfaces.mjs";

export const SHEET = { cssWidth: 1920, cssHeight: 560, pngWidth: 7680, pngHeight: 2240, pdfWidthPt: 1440, pdfHeightPt: 420, proportion: "24:7" };

export function capturePlans(discovery) {
  const active = activeCaptureTargets(discovery);
  const take = (family) => active.filter((item) => item.family === family).map((item) => ({
    id: item.id,
    route: item.route,
    label: item.label,
    holdMs: item.family === "workflow" ? sheetHoldMs(item.label) : 1200,
    png: { width: SHEET.pngWidth, height: SHEET.pngHeight },
    pdf: { widthPt: SHEET.pdfWidthPt, heightPt: SHEET.pdfHeightPt, vector: true },
    states: item.states ?? [],
  }));
  const workflow = take("workflow");
  const lab = take("lab");
  const home = take("home");
  const preservedNotes = discovery.surfaces
    .filter((item) => item.family === "designers-notes")
    .map((item) => ({
      id: item.id,
      route: item.route,
      label: item.label,
      status: item.status,
    }));
  return {
    contract: "living-morphologies-capture-plans-v1",
    archiveWrite: false,
    sheet: SHEET,
    documents: {
      workflow: { members: workflow, compiled: "workflow.pdf", separateFrom: ["designers-notes", "lab"] },
      designersNotes: {
        members: [],
        compiled: "designers-notes.pdf",
        status: "withdrawn-from-website",
        preserved: preservedNotes,
        separateFrom: ["workflow"],
        note: "Source and previous academic captures stay. Not a website capture target.",
      },
      lab: { members: lab, compiled: "lab.pdf", separateFrom: ["workflow"] },
      academicSite: { members: [...home, ...workflow, ...lab], compiled: "site.pdf" },
    },
  };
}

export function selectivePlan(plans, { family, id }) {
  const document = plans.documents[family];
  if (!document) throw new Error(`Unknown capture family ${family}.`);
  const members = id ? document.members.filter((item) => item.id === id) : document.members.slice(0, 1);
  return { family, compiled: false, members, reason: "Selective plan. No archive file is written." };
}
