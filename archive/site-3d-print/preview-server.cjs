const http = require("http");
const fs = require("fs");
const path = require("path");
const root = path.resolve("C:/Users/renat/AppData/Local/Temp/living-morphologies-site-models");
http.createServer((request, response) => {
  const name = decodeURIComponent((request.url === "/" ? "/viewer.html" : request.url).split("?")[0]).replace(/^\/+/, "");
  const file = path.resolve(root, name);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    response.writeHead(404);
    response.end("no");
    return;
  }
  const types = { ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".js": "text/javascript; charset=utf-8", ".stl": "model/stl" };
  const type = types[path.extname(file).toLowerCase()] || "application/octet-stream";
  response.writeHead(200, { "content-type": type, "cache-control": "no-store" });
  response.end(fs.readFileSync(file));
}).listen(8739, "127.0.0.1");
