// armBrowser() against a real Chromium, attached the way a hosted browser is used:
// ejento connects to the browser-level CDP endpoint, and the "agent" (Playwright here)
// drives the same browser over its own, separate connection.
// A local HTTP server counts what actually reaches it.
// Run: npm run build && npm run test:e2e
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const { chromium } = require("playwright");
const { armBrowser, resolveBrowserWsUrl } = require("../packages/firewall/dist");

const hits = [];
let server, port, browser, fw;

// Posts to /checkout as soon as it loads: only blocked if the tab was armed before it ran.
const AUTOPOST = `<!doctype html><script>fetch("/checkout", {method: "POST", body: "{}"})</script>autopost`;

const freePort = () =>
  new Promise((r) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });

const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};

const reached = (method, path) => hits.filter((h) => h.method === method && h.url.startsWith(path)).length;
const blocked = (path) => fw.getSession().blockedRequests.filter((d) => new URL(d.request.url).pathname === path).length;

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push({ method: req.method, url: req.url, host: req.headers.host });
      res.writeHead(200, { "content-type": req.url.startsWith("/api/") ? "application/json" : "text/html" });
      if (req.url.startsWith("/api/")) return res.end('{"ok":true}');
      if (req.url === "/autopost") return res.end(AUTOPOST);
      if (req.url === "/frame-host") return res.end(`<iframe src="http://localhost:${port}/autopost"></iframe>`);
      res.end("<!doctype html><title>shop</title>shop");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;

  const cdpPort = await freePort();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: [`--remote-debugging-port=${cdpPort}`, "--site-per-process"] });
  // A tab that is already open before ejento attaches
  const ctx = await browser.newContext();
  const existing = await ctx.newPage();
  await existing.goto(`http://127.0.0.1:${port}/`);

  fw = await armBrowser({ cdpUrl: `http://127.0.0.1:${cdpPort}`, verbose: false });
  global.existing = existing;
  global.cdpPort = cdpPort;
  global.ctx = ctx;
});

after(async () => {
  await fw?.close();
  await browser?.close();
  server?.close();
});

test("tab that was open before arming: checkout POST is blocked", async () => {
  hits.length = 0;
  const status = await global.existing.evaluate(async () => (await fetch("/checkout", { method: "POST", body: "{}" })).status);
  assert.equal(status, 403);
  assert.equal(reached("POST", "/checkout"), 0);
});

test("new tab opened after arming: a POST fired on page load is blocked", async () => {
  hits.length = 0;
  const before = blocked("/checkout");
  const page = await global.ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/autopost`);
  assert.ok(await until(() => blocked("/checkout") > before), "firewall never saw the POST");
  assert.equal(reached("POST", "/checkout"), 0);
  await page.close();
});

test("popup from window.open: its POST is blocked", async () => {
  hits.length = 0;
  const before = blocked("/checkout");
  const [popup] = await Promise.all([
    global.ctx.waitForEvent("page"),
    global.existing.evaluate((u) => window.open(u), `http://127.0.0.1:${port}/autopost`),
  ]);
  assert.ok(await until(() => blocked("/checkout") > before), "firewall never saw the popup's POST");
  assert.equal(reached("POST", "/checkout"), 0);
  await popup.close();
});

test("cross-origin iframe (separate process): its POST is blocked", async () => {
  hits.length = 0;
  const before = blocked("/checkout");
  const page = await global.ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/frame-host`);
  assert.ok(await until(() => hits.some((h) => h.url === "/autopost" && h.host.startsWith("localhost"))), "iframe never loaded");
  assert.ok(await until(() => blocked("/checkout") > before), "firewall never saw the iframe's POST");
  assert.equal(reached("POST", "/checkout"), 0);
  await page.close();
});

test("reads still work: GET passes through", async () => {
  hits.length = 0;
  const ok = await global.existing.evaluate(async () => (await (await fetch("/api/search?q=tv")).json()).ok);
  assert.equal(ok, true);
  assert.equal(reached("GET", "/api/search"), 1);
});

test("endpoint forms: hosted wss URL kept as is, http and bare port resolved to the browser's ws URL", async () => {
  const hosted = "wss://browser.example.com/session/abc?token=secret123";
  assert.equal(await resolveBrowserWsUrl(hosted), hosted);
  const fromHttp = await resolveBrowserWsUrl(`http://127.0.0.1:${global.cdpPort}`);
  assert.match(fromHttp, /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\//);
  assert.equal(await resolveBrowserWsUrl(String(global.cdpPort)), fromHttp);
});
