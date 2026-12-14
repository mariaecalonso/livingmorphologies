const http = require("http");
const fs = require("fs");
const path = require("path");

const root = path.resolve("C:/Users/renat/AppData/Local/Temp/site-crop-c-west");
const file = path.join(root, "crop-selection.json");

http.createServer((request, response) => {
  if (request.method === "POST" && request.url === "/save-crop") {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const crop = JSON.parse(body);
      if (crop.kind === "comparison") {
        const tile64 = (230 / 25.4) * 64;
        const expected = {
          four64: [tile64 * 2, tile64 * 2],
          four96: [tile64 * 3, tile64 * 3],
          six: [tile64 * 2, tile64 * 3],
          nine: [tile64 * 3, tile64 * 3],
        };
        const six = crop.options && crop.options.six;
        const nine = crop.options && crop.options.nine;
        const four96 = crop.options && crop.options.four96;
        const sized = Object.entries(expected).every(([id, size]) => {
          const item = crop.options && crop.options[id];
          if (!item) return false;
          return Math.abs(item.maxX - item.minX - size[0]) < 0.25 && Math.abs(item.maxZ - item.minZ - size[1]) < 0.25;
        });
        const linked = six && nine && four96
          && Math.abs(nine.minX - (six.minX - tile64)) < 0.25
          && Math.abs(nine.minZ - six.minZ) < 0.25
          && Math.abs(nine.maxX - six.maxX) < 0.25
          && Math.abs(four96.minX - nine.minX) < 0.25
          && Math.abs(four96.minZ - nine.minZ) < 0.25
          && Math.abs(four96.maxX - nine.maxX) < 0.25;
        const ok = sized && linked;
        if (!ok) {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ ok: false }));
          return;
        }
        const record = { ...crop, savedAt: new Date().toISOString() };
        fs.writeFileSync(path.join(root, "crop-comparison.json"), JSON.stringify(record, null, 2));
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, file: path.join(root, "crop-comparison.json") }));
        return;
      }
      const tileFeet = (230 / 25.4) * 64;
      const six = crop.six;
      const width = six.maxX - six.minX;
      const depth = six.maxZ - six.minZ;
      const locked = Math.abs(width - tileFeet * 2) < 0.2 && Math.abs(depth - tileFeet * 3) < 0.2;
      if (!locked) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: false }));
        return;
      }
      const record = {
        ...crop,
        nine: {
          columns: 3,
          rows: 3,
          minX: six.minX - tileFeet,
          maxX: six.maxX,
          minZ: six.minZ,
          maxZ: six.maxZ,
          widthFeet: tileFeet * 3,
          depthFeet: tileFeet * 3,
          note: "The original six plates stay in place. One column is added on the west.",
        },
        savedAt: new Date().toISOString(),
      };
      fs.writeFileSync(file, JSON.stringify(record, null, 2));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, file }));
    });
    return;
  }
  const name = (request.url === "/" ? "select.html" : request.url.split("?")[0]).replace(/^\/+/, "");
  const target = path.resolve(root, name);
  if (!target.startsWith(root) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  const type = target.endsWith(".json") ? "application/json" : "text/html";
  response.writeHead(200, { "content-type": type });
  response.end(fs.readFileSync(target));
}).listen(8738, "127.0.0.1");
