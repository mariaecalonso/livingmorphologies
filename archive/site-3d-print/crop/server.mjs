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
      const width = crop.maxX - crop.minX;
      const depth = crop.maxZ - crop.minZ;
      const locked = Math.abs(width - 1160) < 0.05 && Math.abs(depth - 1740) < 0.05 && crop.minZ === -1075 && crop.maxZ === 665;
      if (!locked) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: false }));
        return;
      }
      const record = { ...crop, savedAt: new Date().toISOString() };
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
  response.writeHead(200, { "content-type": "text/html" });
  response.end(fs.readFileSync(target));
}).listen(8738, "127.0.0.1");
