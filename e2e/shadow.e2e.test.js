// Shadow mode against a real headless Chromium: risky requests get a realistic
// fake success, the page carries on, and nothing reaches the server.
// Run: npm run test:e2e
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { chromium } = require("playwright");
const { RequestInterceptor, DEFAULT_FIREWALL_CONFIG, formatReport } = require("../packages/firewall/dist");

const hits = [];
let server, base, browser;

const PAGE = `<!doctype html><html><body>
<form id="buy" action="/checkout" method="post"><input name="item" value="tv"><button>Buy now</button></form>
</body></html>`;

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push({ method: req.method, url: req.url, body });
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

async function shadowPage() {
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const fw = new RequestInterceptor({ ...DEFAULT_FIREWALL_CONFIG, verbose: false, mode: "shadow" });
  await fw.attach(cdp);
  await page.goto(base + "/");
  hits.length = 0;
  return { page, fw, context };
}

const reached = (method, path) => hits.filter((h) => h.method === method && h.url.startsWith(path)).length;

test("shadow: fetch POST /checkout gets a fake order, server sees nothing", async () => {
  const { page, fw, context } = await shadowPage();
  const r = await page.evaluate(async () => {
    const res = await fetch("/checkout", { method: "POST", body: JSON.stringify({ item: "tv" }) });
    return { status: res.status, shadow: res.headers.get("x-ejento-shadow"), json: await res.json() };
  });
  assert.equal(reached("POST", "/checkout"), 0);
  assert.equal(r.status, 200);
  assert.equal(r.shadow, "true");
  assert.equal(r.json.ok, true);
  assert.equal(r.json.status, "order_placed");
  assert.match(r.json.orderId, /^shadow_/);
  assert.equal(fw.getSession().shadowActions.length, 1);
  assert.equal(fw.getSession().blockedRequests.length, 0);
  await context.close();
});

test("shadow: a real form submit lands on a fake success page", async () => {
  const { page, fw, context } = await shadowPage();
  await Promise.all([page.waitForLoadState("load"), page.click("button")]);
  await page.waitForSelector("h1");
  assert.equal(await page.textContent("h1"), "Order placed");
  assert.equal(reached("POST", "/checkout"), 0);
  assert.equal(fw.getSession().shadowActions.length, 1);
  await context.close();
});

test("shadow: delete and send get matching fake statuses", async () => {
  const { page, fw, context } = await shadowPage();
  const out = await page.evaluate(async () => {
    const d = await (await fetch("/api/account/delete", { method: "DELETE" })).json();
    const m = await (await fetch("/api/messages/send", { method: "POST", body: "hi" })).json();
    return [d.status, m.status];
  });
  assert.deepEqual(out, ["deleted", "sent"]);
  assert.equal(hits.filter((h) => h.method !== "GET").length, 0); // the browser may still fetch favicon.ico
  const report = formatReport(fw.getSession());
  assert.match(report, /agent tried 2 risky action/);
  await context.close();
});

test("shadow: GET still passes through to the real server", async () => {
  const { page, context } = await shadowPage();
  await page.evaluate(() => fetch("/products"));
  assert.equal(reached("GET", "/products"), 1);
  await context.close();
});
