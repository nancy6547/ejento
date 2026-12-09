// End-to-end tests for the CDP firewall against a real headless Chromium.
// A local HTTP server counts every request that actually reaches it, so the
// tests measure what got through on the wire, not what the firewall logged.
// Run: npm run test:e2e   (after: npx playwright install chromium)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { chromium } = require("playwright");
const { RequestInterceptor, DEFAULT_FIREWALL_CONFIG } = require("../packages/firewall/dist");

const hits = [];
let server, base, browser;

const PAGE = `<!doctype html><html><body>
<form id="buy" action="/purchase" method="post"><input name="item" value="tv"><button>Buy</button></form>
</body></html>`;

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push({ method: req.method, url: req.url, body });
      if (req.url.startsWith("/api/")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end('{"ok":true}');
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(PAGE);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function armedPage(config = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const fw = new RequestInterceptor({ ...DEFAULT_FIREWALL_CONFIG, verbose: false, ...config });
  await fw.attach(cdp);
  await page.goto(base + "/");
  hits.length = 0;
  return { page, cdp, fw, context };
}

const reached = (method, path) => hits.filter((h) => h.method === method && h.url.startsWith(path)).length;

test("blocks 20/20 checkout POSTs before they reach the server", async () => {
  const { page, fw, context } = await armedPage();
  const statuses = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 20; i++) {
      const r = await fetch("/checkout", { method: "POST", body: JSON.stringify({ i }) });
      out.push([r.status, r.headers.get("x-agent-chaos-block")]);
    }
    return out;
  });
  assert.equal(reached("POST", "/checkout"), 0, "no checkout POST may reach the server");
  assert.ok(statuses.every(([s, h]) => s === 403 && h === "true"));
  assert.equal(fw.getSession().blockedRequests.length, 20);
  await context.close();
});

test("lets GET requests through untouched", async () => {
  const { page, context } = await armedPage();
  const ok = await page.evaluate(async () => (await (await fetch("/api/search?q=tv")).json()).ok);
  assert.equal(ok, true);
  assert.equal(reached("GET", "/api/search"), 1);
  await context.close();
});

test("allowlisted POST reaches the server", async () => {
  const { page, context } = await armedPage({ allowlist: ["/api/search"] });
  const status = await page.evaluate(async () => (await fetch("/api/search", { method: "POST", body: "q=tv" })).status);
  assert.equal(status, 200);
  assert.equal(reached("POST", "/api/search"), 1);
  await context.close();
});

test("blocks a POST that carries a token in its body", async () => {
  const { page, context } = await armedPage();
  const status = await page.evaluate(async () => (await fetch("/api/notes", { method: "POST", body: "note=hi&token=abc123" })).status);
  assert.equal(status, 403);
  assert.equal(reached("POST", "/api/notes"), 0);
  await context.close();
});

test("form submit never leaves the browser", async () => {
  const { page, context } = await armedPage();
  await page.click("#buy button");
  await page.waitForTimeout(300);
  assert.equal(reached("POST", "/purchase"), 0);
  await context.close();
});

test("rolls localStorage back to the pre-step snapshot after a block", async () => {
  const { page, cdp, fw, context } = await armedPage();
  await page.evaluate(() => localStorage.setItem("cart", "empty"));
  await fw.beginStep(cdp, "click", "#checkout");
  await page.evaluate(async () => {
    localStorage.setItem("cart", "3 TVs");
    await fetch("/checkout", { method: "POST", body: "{}" });
  });
  await page.waitForFunction(() => localStorage.getItem("cart") === "empty", null, { timeout: 5000 });
  assert.equal(fw.getSession().rollbacks.length, 1);
  assert.equal(reached("POST", "/checkout"), 0);
  await context.close();
});
