import { readFileSync, writeFileSync } from "node:fs";
const ids = ["A-4-plates-1-64", "B-4-plates-1-96", "C-6-plates-1-64", "D-9-plates-1-64"];
const body = ids.map((folder) => `<section>${readFileSync(`${folder}/assembly-preview.svg`, "utf8")}</section>`).join("");
writeFileSync("previews.html", `<!doctype html><html><head><meta charset="utf-8"><title>Site model assemblies</title><style>body{margin:0;background:#000}main{display:grid;grid-template-columns:1fr 1fr}section{border:1px solid #222}svg{width:100%;height:auto;display:block}</style></head><body><main>${body}</main></body></html>`);
