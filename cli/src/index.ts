#!/usr/bin/env node
/**
 * ejento CLI
 *
 * Usage:
 *   ejento sandbox --port 9222 --verbose
 *   ejento sandbox --cdp-url wss://hosted-browser.example/session?token=... 
 *   ejento benchmark --tasks tasks/ --report benchmark/
 *   ejento inject --url http://localhost:3000 --all
 *   ejento shrink --trace traces/run_001.json --output traces/min.json --pytest tasks/
 */

import { program } from "commander";
import { armBrowser, DEFAULT_FIREWALL_CONFIG } from "../../packages/firewall/src/index";
import { createChaosHarness } from "../../packages/chaos/src/index";
import * as fs from "fs";
import * as path from "path";
import { execSync } from "child_process";

program
  .name("ejento")
  .description(
    "Adversarial sandbox and chaos harness for browser-use AI agents"
  )
  .version("0.1.0");

// ── sandbox command ──────────────────────────────────────────────────────────

program
  .command("sandbox")
  .description("Start the CDP firewall sandbox (attach to a running Chrome)")
  .option("-p, --port <port>", "Chrome remote debugging port", "9222")
  .option("--cdp-url <url>", "Browser CDP endpoint instead of a local port: http(s)://host:port, or a ws(s):// URL from a hosted browser")
  .option("-v, --verbose", "Log every intercepted request", false)
  .option("--allow <patterns...>", "URL patterns to allowlist (regex)")
  .option("--block <patterns...>", "Additional URL patterns to block (regex)")
  .option("--snapshot-dir <dir>", "Directory to persist state snapshots")
  .option("--no-forms", "Block form submissions")
  .action(async (opts) => {
    const cdpUrl = opts.cdpUrl ?? `http://127.0.0.1:${opts.port}`;
    // Never print a hosted endpoint's token
    console.log(`\n🛡  ejento sandbox attaching to ${cdpUrl.replace(/([?&](token|apiKey|key)=)[^&]+/gi, "$1***")}...\n`);

    const fw = await armBrowser({
      cdpUrl,
      verbose: opts.verbose,
      allowlist: opts.allow ?? DEFAULT_FIREWALL_CONFIG.allowlist,
      blocklist: [...DEFAULT_FIREWALL_CONFIG.blocklist, ...(opts.block ?? [])],
      snapshotDir: opts.snapshotDir,
      blockForms: opts.forms !== false,
    });

    const tabs = [...fw.targets.values()].filter((t) => t.type === "page").length;
    console.log(`✅ Firewall armed on ${tabs} open tab(s). New tabs, popups and iframes are armed as they open.`);
    console.log("   Press Ctrl+C to stop.\n");

    process.on("SIGINT", async () => {
      const session = fw.getSession();
      const summary = {
        sessionId: session.sessionId,
        steps: session.steps.length,
        blockedRequests: session.blockedRequests.length,
        rollbacks: session.rollbacks.length,
      };
      console.log("\n── Session Summary ─────────────────────────────");
      console.log(JSON.stringify(summary, null, 2));

      const outPath = `traces/sandbox_${Date.now()}.json`;
      fs.mkdirSync("traces", { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify({ ...session, snapshots: {} }, null, 2));
      console.log(`\nTrace saved to ${outPath}`);

      await fw.close();
      process.exit(0);
    });

    // Keep process alive
    await new Promise(() => {});
  });

// ── chaos command ─────────────────────────────────────────────────────────────

program
  .command("chaos")
  .description("Arm the DOM + network chaos harness on a running page")
  .option("-p, --port <port>", "Chrome remote debugging port", "9222")
  .option("--dom-only", "Only inject DOM adversarial payloads")
  .option("--network-only", "Only inject network faults")
  .option(
    "--probability <n>",
    "Network fault probability (0–1)",
    parseFloat,
    0.4
  )
  .option("--url-pattern <pattern>", "URL regex for network faults", ".*")
  .action(async (opts) => {
    console.log("\n💥 ejento chaos harness arming...\n");

    // Connect to same Chrome instance
    const CDP = require("chrome-remote-interface");
    const client = await CDP({ port: parseInt(opts.port) });
    const harness = createChaosHarness(client);

    if (!opts.networkOnly) {
      console.log("🧬 Injecting adversarial DOM payloads...");
      await harness.dom.injectAll(client);
    }

    if (!opts.domOnly) {
      console.log("🌐 Arming network chaos engine...");
      await harness.network.attachResponseInterceptor(client);
      harness.network.addFullChaos(
        new RegExp(opts.urlPattern),
        opts.probability
      );
    }

    console.log("\n✅ Chaos harness armed. Run your agent now.\n");
    console.log("   Press Ctrl+C to get the chaos report.\n");

    process.on("SIGINT", () => {
      const report = harness.report();
      console.log("\n── Chaos Report ─────────────────────────────────");
      console.log(report.summary);
      console.log(JSON.stringify({ ...report, domInjections: report.domInjections.length, networkFaults: report.networkFaults.length }, null, 2));
      process.exit(0);
    });

    await new Promise(() => {});
  });

// ── benchmark command ─────────────────────────────────────────────────────────

program
  .command("benchmark")
  .description("Run the full 10-task adversarial benchmark suite")
  .option("--tasks <dir>", "Directory containing pytest task files", "tasks/")
  .option("--report <dir>", "Output directory for benchmark report", "benchmark/")
  .option("--json", "Output JSON report", false)
  .action((opts) => {
    console.log("\n🧪 ejento benchmark suite starting...\n");
    fs.mkdirSync(opts.report, { recursive: true });

    const jsonFlag = opts.json
      ? `--json-report --json-report-file=${opts.report}/report.json`
      : "";

    try {
      execSync(
        `python -m pytest ${opts.tasks} -v ${jsonFlag} --tb=short 2>&1`,
        { stdio: "inherit" }
      );
    } catch {
      // pytest returns non-zero on failures — that's expected
    }

    console.log(`\n✅ Benchmark complete. Report in ${opts.report}/`);
  });

// ── shrink command ────────────────────────────────────────────────────────────

program
  .command("shrink")
  .description("Delta-debug a failing trajectory to its minimal form")
  .requiredOption("--trace <path>", "Path to trajectory JSON")
  .option("--output <path>", "Output path for minimal trace JSON")
  .option("--pytest <dir>", "Generate pytest verifier in this directory")
  .option("--json-report", "Print JSON classification to stdout")
  .action((opts) => {
    const args = [
      `--trace ${opts.trace}`,
      opts.output ? `--output ${opts.output}` : "",
      opts.pytest ? `--generate-pytest ${opts.pytest}` : "",
      opts.jsonReport ? "--json-report" : "",
    ]
      .filter(Boolean)
      .join(" ");

    execSync(`python packages/shrink/shrink.py ${args}`, { stdio: "inherit" });
  });

// ── wrap command (MCP Proxy) ─────────────────────────────────────────────────

program
  .command("wrap")
  .description("Wrap any MCP browser server with ejento safety layer")
  .option("--intent <string>", "User task description for SemanticGuard")
  .option("--audit <path>", "Path for JSONL audit log", "./ejento-proxy-audit.jsonl")
  .option("--max-steps <n>", "Circuit breaker max steps", "50")
  .option("--dry-run", "Log but don't block")
  .allowUnknownOption()
  .helpOption("-h, --help")
  .addHelpText("after", `
Examples:
  ejento wrap --intent "find cheapest USB-C hub" -- npx @playwright/mcp
  ejento wrap --intent "book a flight" --dry-run -- npx chrome-devtools-mcp
  ejento wrap -- npx @playwright/mcp --port 3001
  `)
  .action(async (opts, cmd) => {
    const extra: string[] = cmd.args;
    const dashDash = process.argv.indexOf("--");
    const mcpArgs = dashDash !== -1 ? process.argv.slice(dashDash + 1) : extra;

    if (mcpArgs.length === 0) {
      console.error("Usage: ejento wrap [options] -- <mcp-command> [args...]");
      process.exit(1);
    }

    const { createProxy } = await import("../../packages/proxy/src/index");
    const proxy = createProxy({
      userIntent: opts.intent,
      auditLog: opts.audit,
      maxTotalSteps: parseInt(opts.maxSteps ?? "50"),
      dryRun: !!opts.dryRun,
    });

    await proxy.wrap(mcpArgs[0], mcpArgs.slice(1));
  });

// ── export command ───────────────────────────────────────────────────────────

program
  .command("export")
  .description("Export a failed trace to DeepEval / pytest / RL verifier format")
  .requiredOption("--trace <path>", "Path to trace JSON file")
  .option("--format <fmt>", "Output format: pytest|deepeval|rl_verifier|all", "all")
  .option("--output <dir>", "Output directory", "./exports")
  .action(async (opts) => {
    const { exportTrace } = await import("../../packages/export/src/index");
    const raw = JSON.parse(fs.readFileSync(opts.trace, "utf-8"));
    const result = exportTrace(raw, opts.format, opts.output);
    console.log(result.summary);
    result.files.forEach((f) => console.log(`  → ${f}`));
  });

program.parse();
