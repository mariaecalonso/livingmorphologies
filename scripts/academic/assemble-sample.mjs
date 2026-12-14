/**
 * Selective assembly into a package created by the professor's init script.
 * Student statement files are left untouched.
 */
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { initPackage, resumePackage } from "./orchestrate.mjs";

const outFlag = process.argv.indexOf("--out");
const parent = path.resolve(process.argv[outFlag + 1]);
const diag = path.resolve(process.argv[process.argv.indexOf("--diag") + 1]);
await mkdir(parent, { recursive: true });
const packageRoot = initPackage({ out: parent, title: "Living Morphologies", authors: "Fixture Student" });
await copyFile(path.join(diag, "contact_sheet.pdf"), path.join(packageRoot, "03_images", "contact_sheet.pdf"));
await copyFile(path.join(diag, "capture", "notes-02-01.png"), path.join(packageRoot, "02_site", "001_designers_notes.png"));
await copyFile(path.join(diag, "contact_sheet.pdf"), path.join(packageRoot, "02_site", "contact_sheet.pdf"));
const drawing = JSON.parse(await readFile(path.join(process.cwd(), "data/skill5/drawing-artifacts/D01-r6.json"), "utf8"));
await mkdir(path.join(packageRoot, "05_outputs"), { recursive: true });
await writeFile(path.join(packageRoot, "05_outputs", "001_d01_floor_plan.svg"), drawing.svg);
await writeFile(path.join(packageRoot, "05_outputs", "README.md"), "001_d01_floor_plan.svg is revision 6 of drawing D01, a floor plan extracted from data/skill5/drawing-artifacts/D01-r6.json. It belongs with the Designer's Notes and Slicing records. This selective assembly does not include the rest of the model collection.\n");
await writeFile(path.join(packageRoot, "01_text", "captions.md"), [
  "001_designers_notes.png: Designer's Notes opened on the statement and AI collaboration sheet. The visible essays are still the provisional research summaries.",
  "001_d01_floor_plan.svg: Floor plan D01, revision 6, extracted from the drawing artifact.",
].join("\n") + "\n");
const first = resumePackage(packageRoot);
await writeFile(path.join(packageRoot, "ASSEMBLY.md"), "Selective files were added to the professor's folder. statement.md and ai_use.md were not written. Run check.mjs again to resume.\n");
const second = resumePackage(packageRoot);
await writeFile(path.join(parent, "resume-report.json"), `${JSON.stringify({ packageRoot, firstCode: first.code, secondCode: second.code, secondTail: second.report.split("\n").slice(-8) }, null, 2)}\n`);
console.log(JSON.stringify({ packageRoot, firstCode: first.code, secondCode: second.code }));
