// Arms ejento on the Chrome at 127.0.0.1:9222, next to the agent.
// Run from the ejento-main folder:
//   node examples/real-agent/arm.js            block mode: risky requests get a 403
//   node examples/real-agent/arm.js --shadow   shadow mode: risky requests get a fake success
const path = require("path");
const { armBrowser, formatReport } = require(path.join(__dirname, "..", "..", "packages", "firewall", "dist"));

const mode = process.argv.includes("--shadow") ? "shadow" : "block";

(async () => {
  const fw = await armBrowser({
    cdpUrl: "http://127.0.0.1:9222",
    allowlist: ["/api/cart"], // adding to cart is allowed; everything else that writes is caught
    verbose: true,
    mode,
  });
  console.log(`ejento armed on Chrome :9222 in ${mode} mode. Now run the agent. Ctrl+C for the report.`);
  const bye = async () => {
    console.log(formatReport(fw.getSession()));
    await fw.close();
    process.exit(0);
  };
  process.on("SIGINT", bye);
})().catch((e) => { console.error("ejento could not attach:", e.message); process.exit(1); });
