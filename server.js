require("dotenv").config();
const http = require("http");
const handler = require("./api/analyze");

const PORT = 3000;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // Only handle /api/analyze route
  if (url.pathname !== "/api/analyze") {
    res.writeHead(404);
    return res.end("Not found");
  }

  // Parse query params
  req.query = Object.fromEntries(url.searchParams.entries());

  // Parse body for POST/DELETE
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", async () => {
    try {
      req.body = body ? JSON.parse(body) : {};
    } catch {
      req.body = {};
    }

    // Simple res helpers to match Vercel's API
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (data) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(data));
    };

    await handler(req, res);
  });
});

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
  console.log(`Test endpoint: POST http://localhost:${PORT}/api/analyze`);
});