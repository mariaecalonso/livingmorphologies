import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(process.cwd(), "data", "interpretation", "lab", "walls-test-3");
const fileUrl = "file:///" + join(root, "viewer.html").replaceAll("\\", "/");
const port = 9333;
const profile = mkdtempSync(join(tmpdir(), "walls-viewer-"));
const chrome = spawn("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", [
  "--headless=new",
  "--disable-gpu",
  "--remote-debugging-port=" + port,
  "--user-data-dir=" + profile,
  "--window-size=1400,800",
  "--allow-file-access-from-files",
  "about:blank",
], { stdio: "ignore" });

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function connect() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const version = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (version.ok) return fetch(`http://127.0.0.1:${port}/json/list`).then((res) => res.json());
    } catch { /* chrome still starting */ }
    await sleep(250);
  }
  throw new Error("Chrome did not open a debugging port");
}

const targets = await connect();
const page = targets.find((item) => item.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0;
const pending = new Map();
const errors = [];
ws.onmessage = (event) => {
  const body = JSON.parse(event.data);
  if (body.id && pending.has(body.id)) {
    pending.get(body.id)(body);
    pending.delete(body.id);
  }
  if (body.method === "Runtime.exceptionThrown") errors.push(body.params.exceptionDetails.text || "exception");
  if (body.method === "Runtime.consoleAPICalled" && body.params.type === "error") {
    errors.push(body.params.args.map((arg) => arg.value || arg.description).join(" "));
  }
};
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve) => pending.set(id, resolve));
}
await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url: fileUrl });
await sleep(1500);
const readout = await send("Runtime.evaluate", { expression: "document.getElementById('readout').textContent", returnByValue: true });
if (!readout.result?.result?.value) errors.push("readout missing: " + JSON.stringify(readout.result));

async function shot(name) {
  await sleep(400);
  const result = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(root, name), Buffer.from(result.result.data, "base64"));
}

await shot("viewer-check-original.png");
for (const level of ["L1", "S3", "S6", "S10", "S6L"]) {
  await send("Runtime.evaluate", { expression: `document.getElementById('level').value='${level}'; document.getElementById('level').dispatchEvent(new Event('change'));` });
  await shot(`viewer-check-${level.toLowerCase()}.png`);
}
await send("Runtime.evaluate", { expression: "document.getElementById('compare').checked=true; document.getElementById('compare').dispatchEvent(new Event('change'));" });
await shot("viewer-check-compare.png");
console.log("readout", readout.result?.result?.value);
console.log("errors", errors.length ? errors.join(" | ") : "none");
ws.close();
chrome.kill();
if (errors.length) process.exit(1);
