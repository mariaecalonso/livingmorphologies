import { readFileSync } from "node:fs";

const text = readFileSync("data/skill5/.void-cache/098f48dc5827c19f42f836eccc256976d0cd0564.json", "utf8");
const at = text.indexOf("\"voidMesh\"");
console.log(text.slice(0, Math.min(at + 500, 2500)));
console.log("length", text.length, "meshAt", at);
