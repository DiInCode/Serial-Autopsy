// Zero-dependency local dev server: serves /public and /api/autopsy (same handler as Vercel).
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import handler from "./api/autopsy.js";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".ino": "text/plain", ".svg": "image/svg+xml" };
const PORT = process.env.PORT || 3000;

http.createServer(async (req, res) => {
  if (req.url.startsWith("/api/autopsy")) {
    let body = ""; for await (const c of req) body += c;
    req.body = body;
    const shim = { status(c) { res.statusCode = c; return shim; }, json(o) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); } };
    return handler(req, shim);
  }
  const path = normalize(req.url.split("?")[0] === "/" ? "/index.html" : req.url.split("?")[0]).replace(/^(\.\.[/\\])+/, "");
  try {
    const data = await readFile(join("public", path));
    res.setHeader("content-type", TYPES[extname(path)] || "application/octet-stream");
    res.end(data);
  } catch { res.statusCode = 404; res.end("not found"); }
}).listen(PORT, () => console.log(`🧟 http://localhost:${PORT}`));
