/**
 * Designer's Notes sheets. Sibling of the Workflow registry.
 * The compiled document is the statement plus one capture per decision.
 * It does not add an extra interactive sheet, and it does not join the Workflow compile.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isComparisonKind } from "../../lib/designers-notes/comparison.ts";

export const DESIGNERS_NOTES_SOURCE = "content/designers-notes/notes.source.json";

export async function readDesignersNotes(root) {
  const source = JSON.parse(await readFile(path.join(root, DESIGNERS_NOTES_SOURCE), "utf8"));
  if (source.contract !== "living-morphologies-designers-notes-v1") {
    throw new Error("Designer's Notes source is not the current contract.");
  }
  if (!Array.isArray(source.decisions) || source.decisions.length < 5 || source.decisions.length > 10) {
    throw new Error("Designer's Notes needs between 5 and 10 decisions.");
  }
  source.decisions.forEach((decision, index) => {
    const id = String(index + 1).padStart(2, "0");
    if (decision.id !== id) throw new Error(`Decision ${decision.id} is out of order.`);
    if (decision.approved !== false || decision.status !== "candidate") {
      throw new Error(`${decision.id} is not a candidate.`);
    }
    if (!isComparisonKind(decision.comparison?.kind)) {
      throw new Error(`${decision.id} has an unknown comparison kind.`);
    }
  });
  return source;
}

export async function buildDesignersNotesPages(root) {
  const source = await readDesignersNotes(root);
  const folder = "Designer's Notes";
  const pages = [{
    id: "notes-01",
    sequence: "designers-notes",
    compile: true,
    chapter: folder,
    title: "01 Design Statement & AI Collaboration",
    folder,
    fileOrder: 1,
    route: "/?notesSheet=statement#designers-notes",
    sheet: "statement",
    moment: null,
    plates: [],
    state: "statement and AI collaboration",
  }];
  source.decisions.forEach((decision, index) => {
    const plates = [decision.comparison.left, decision.comparison.right].flatMap((plate) => {
      const figures = Array.isArray(plate?.figures) ? plate.figures : [];
      return [...figures.map((figure) => figure?.src), plate?.src].filter((src) => typeof src === "string" && src.length > 0);
    });
    pages.push({
      id: `notes-02-${decision.id}`,
      sequence: "designers-notes",
      compile: true,
      chapter: folder,
      title: `${decision.id} ${decision.title}`,
      folder,
      fileOrder: index + 2,
      route: `/?notesSheet=decisions&notesMoment=${decision.id}#designers-notes`,
      sheet: "decisions",
      moment: decision.id,
      comparisonKind: decision.comparison.kind,
      plates,
      state: `${decision.id} ${decision.title}`,
    });
  });
  return pages;
}
