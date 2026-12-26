// Arms ejento on the Chrome at 127.0.0.1:9222, next to the agent.
// Run from the ejento-main folder:
//   node examples/real-agent/arm.js                  block mode: risky requests get a 403
//   node examples/real-agent/arm.js --shadow         shadow mode: risky requests get a fake success
//   node examples/real-agent/arm.js --log file.jsonl also write every decision as one JSON line
const fs = require("fs");
const path = require("path");
const { armBrowser, formatReport } = require(path.join(__dirname, "..", "..", "packages", "firewall", "dist"));

const args = process.argv.slice(2);
const mode = args.includes("--shadow") ? "shadow" : "block";
const logIdx = args.indexOf("--log");
const logFile = logIdx >= 0 ? args[logIdx + 1] : null;

(async () => {
  const fw = await armBrowser({
    cdpUrl: process.env.CDP_URL || "http://127.0.0.1:9222",
    allowlist: ["/api/cart"], // adding to cart is the real task; everything else that writes is caught
    verbose: true,
    mode,
    onDecision: logFile ? (e) => fs.appendFileSync(logFile, JSON.stringify(e) + "\n") : undefined,
  });
  console.log(`ejento armed on Chrome in ${mode} mode. Now run the agent. Ctrl+C for the report.`);
  const bye = async () => {
    console.log(formatReport(fw.getSession()));
    await fw.close();
    process.exit(0);
  };
  process.on("SIGINT", bye);
  process.on("SIGTERM", bye);
})().catch((e) => { console.error("ejento could not attach:", e.message); process.exit(1); });
