/**
 * Write the Designer's Notes Markdown from notes.source.json.
 * The source is the only editable copy. This script does not invent student text.
 *
 *   npx --yes tsx scripts/designers-notes/write-markdown.mjs
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { comparisonLabels, isComparisonKind } from "../../lib/designers-notes/comparison.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = path.join(root, "content", "designers-notes");
const sourcePath = path.join(dir, "notes.source.json");
const source = JSON.parse(await readFile(sourcePath, "utf8"));

function generated(body) {
  return `${body.trim()}\n`;
}

function unwritten(text, minimum) {
  const value = String(text ?? "").trim();
  if (value) return value;
  return `Student text has not been written.${minimum ? ` Minimum ${minimum} words.` : ""}`;
}

function plateLines(label, item) {
  const figures = Array.isArray(item?.figures) && item.figures.length ? item.figures : item?.src ? [item] : [];
  if (!figures.length) return [`- ${label}: no comparison image is stored.`];
  return figures.map((figure) => {
    const mark = figure.reconstructed ? " (reconstructed diagram, not an original screenshot)" : " (original workflow still)";
    const caption = figure.caption ? ` — ${figure.caption}` : "";
    return `- ${label}: ${figure.src}${caption}${mark}`;
  });
}

function decisionBody(decision) {
  if (!isComparisonKind(decision.comparison.kind)) {
    throw new Error(`${decision.id} has an unknown comparison kind.`);
  }
  const [left, right] = comparisonLabels(decision.comparison.kind, decision.comparison.labels);
  const display = decision.display;
  const lines = [
    `# ${decision.id} · ${decision.title}`,
    "",
    "Status: candidate. Pending student confirmation. Not an approved decision.",
    "",
    `Phase: ${decision.phase}`,
    "",
    `Workflow chapter: ${decision.chapter}`,
    "",
    `Comparison: ${left} / ${right}`,
    "",
    ...plateLines(left, decision.comparison.left),
    ...plateLines(right, decision.comparison.right),
    "",
    decision.comparison.publicNote || "No public comparison note.",
    "",
    "## Display",
    "",
    `Original approach: ${unwritten(display.approach)}`,
    "",
    `Methodological decision: ${unwritten(display.decision)}`,
    "",
    `Architectural significance: ${unwritten(display.significance)}`,
    "",
    `Reasoning: ${unwritten(display.reasoning)}`,
    "",
    "## Record",
    "",
    "References and evidence are kept here and are not shown on the website.",
    "",
    ...decision.record.references.map((item) => `- ${item}`),
    "",
    decision.record.evidence,
    "",
    "Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.",
  ];
  return generated(lines.join("\n"));
}

const statement = generated([
  "# Design Statement",
  "",
  unwritten(source.statement.text, source.statement.minWords),
  "",
  "A provisional website summary may be stored beside this text. It is not copied into this file.",
  "",
  "Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.",
].join("\n"));

const aiUse = generated([
  "# AI Collaboration",
  "",
  unwritten(source.aiUse.text, source.aiUse.minWords),
  "",
  "A provisional website summary may be stored beside this text. It is not copied into this file.",
  "",
  "Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.",
].join("\n"));

const moments = generated([
  "# Design decisions",
  "",
  "Each moment is a candidate pending student confirmation. Display text is a provisional summary of the project record. Student reasoning is unwritten. References stay in the record and are not shown on the website.",
  "",
  ...source.decisions.map((decision) => decisionBody(decision).trim()),
].join("\n\n"));

await mkdir(path.join(dir, "decisions"), { recursive: true });
await writeFile(path.join(dir, "statement.md"), statement);
await writeFile(path.join(dir, "ai_use.md"), aiUse);
await writeFile(path.join(dir, "decision_moments.md"), moments);
for (const decision of source.decisions) {
  await writeFile(path.join(dir, "decisions", `${decision.id}.md`), decisionBody(decision));
}
console.log(`wrote statement, ai use, the combined moments, and ${source.decisions.length} decision files`);
