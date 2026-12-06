import { readFileSync, writeFileSync } from "node:fs";
const j = JSON.parse(readFileSync(process.argv[2], "utf8"));
const d = j.data || j.result?.data;
writeFileSync(process.argv[3], Buffer.from(d, "base64"));
console.log("bytes", d.length);
