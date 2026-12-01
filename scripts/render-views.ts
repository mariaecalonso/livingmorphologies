/**
 * Saves the three inside views, an aerial, and one section.
 * Usage: npx tsx scripts/render-views.ts <variant>
 */
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const variant = process.argv[2];
if (!variant || variant.startsWith("-")) {
  console.error("Usage: npx tsx scripts/render-views.ts <variant>");
  process.exit(1);
}

const ROOT = process.cwd();
const OUT = path.join(ROOT, "data", "interpretation", "reformed", "studio-block", "review", "inside", variant);
mkdirSync(OUT, { recursive: true });

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".obj": "text/plain",
  ".bin": "application/octet-stream",
};

const server = createServer((request, response) => {
  const url = new URL(request.url || "/", "http://127.0.0.1");
  const relative = decodeURIComponent(url.pathname).replace(/^[/\\]+/, "");
  const file = path.normalize(path.join(ROOT, relative));
  if (!file.startsWith(ROOT)) {
    response.writeHead(403);
    response.end();
    return;
  }
  try {
    const body = readFileSync(file);
    response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    response.end(body);
  } catch {
    console.log(`missing ${relative}`);
    response.writeHead(404);
    response.end();
  }
});

async function main() {
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;
const pageUrl = `http://127.0.0.1:${port}/data/interpretation/enclosure-reference/v1/review.html?shot=1`;

const browser = await puppeteer.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--hide-scrollbars"],
});
const page = await browser.newPage();
page.setDefaultTimeout(180000);
await page.setViewport({ width: 1500, height: 840, deviceScaleFactor: 1 });
page.on("pageerror", (error) => console.log(`page ${error.message}`));
page.on("console", (message) => {
  if (message.type() === "error") console.log(`browser ${message.text()}`);
});
await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction("window.reviewReady === true");

const shots = [
  { kind: "inside", preset: "06", file: "architecture.png" },
  { kind: "inside", preset: "01", file: "lobby.png" },
  { kind: "inside", preset: "03", file: "biology.png" },
  { kind: "aerial", preset: "06", file: "aerial.png" },
  { kind: "section", preset: "06", file: "section.png" },
];

for (const shot of shots) {
  console.log(`rendering ${variant} ${shot.file}`);
  const body = JSON.stringify({ variant, kind: shot.kind, preset: shot.preset });
  await page.evaluate(`(async () => { await window.reviewShot(${body}); })()`);
  const data = await page.evaluate("window.reviewPng(false)") as string;
  const comma = data.indexOf(",");
  const buffer = Buffer.from(data.slice(comma + 1), "base64");
  if (buffer.length < 20000) throw new Error(`${shot.file} is only ${buffer.length} bytes.`);
  writeFileSync(path.join(OUT, shot.file), buffer);
  console.log(`wrote ${path.join("data", "interpretation", "reformed", "studio-block", "review", "inside", variant, shot.file)}`);
}

await browser.close();
server.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
