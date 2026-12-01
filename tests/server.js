// Serves this checkout on :9191 and, given a directory, a baseline build of
// the app on :9192 - the tests that compare before and after run both.
//   node tests/server.js [baseline-dir]
const http = require("http"), fs = require("fs"), path = require("path");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".json": "application/json",
  ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml" };
const roots = [[9191, path.resolve(__dirname, "..")]];
if (process.argv[2]) roots.push([9192, path.resolve(process.argv[2])]);
for (const [port, root] of roots) {
  http.createServer((q, s) => {
    let p = decodeURIComponent(q.url.split("?")[0]);
    if (p.endsWith("/")) p += "index.html";
    const f = path.join(root, p);
    if (!f.startsWith(root)) { s.writeHead(403); return s.end(); }
    fs.readFile(f, (e, d) => {
      if (e) { s.writeHead(404); return s.end("not found"); }
      s.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" });
      s.end(d);
    });
  }).listen(port, () => console.log(`:${port} → ${root}`));
}
