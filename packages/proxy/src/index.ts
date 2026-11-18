/**
 * MCP Proxy Mode — npx ejento wrap -- <any-mcp-command>
 *
 * Drop-in MCP wrapper around @playwright/mcp or chrome-devtools-mcp.
 * Any developer using Claude Code, Cursor, or Cline wraps their existing
 * browser MCP server in one CLI command without changing agent code.
 *
 * Usage:
 *   npx ejento wrap -- npx @playwright/mcp --port 3001
 *   npx ejento wrap -- npx chrome-devtools-mcp
 *
 * What it does transparently:
 *   1. Forks the upstream MCP process
 *   2. Intercepts all tool_call JSON on stdout/stdin
 *   3. Runs SemanticGuard + CircuitBreaker on each call
 *   4. Passes safe calls through; blocks & logs dangerous ones
 *   5. Writes audit log to ./ejento-proxy-audit.jsonl
 */

import { spawn, ChildProcess } from "child_process";
import { createWriteStream, WriteStream } from "fs";
import { createInterface } from "readline";
import { createSemanticGuard, SemanticActionGuard } from "../../guard/src/index.js";
import { createCircuitBreaker, CircuitBreaker } from "../../circuit/src/index.js";

export interface ProxyConfig {
  /** Original user task (for SemanticGuard) */
  userIntent?: string;
  /** Audit log path */
  auditLog?: string;
  /** Circuit breaker config */
  maxIdenticalSteps?: number;
  maxTotalSteps?: number;
  /** Whether to run in dry-run mode (log but don't block) */
  dryRun?: boolean;
}

interface MCPMessage {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

function isBrowserAction(method?: string): boolean {
  if (!method) return false;
  return [
    "browser_click",
    "browser_navigate",
    "browser_type",
    "browser_submit",
    "browser_fill",
    "tools/call",
    "playwright_click",
    "playwright_navigate",
    "playwright_fill",
  ].some((m) => method.includes(m));
}

function extractActionTarget(msg: MCPMessage): { toolCall: string; targetText: string } {
  const params = msg.params ?? {};
  const tool = (params.name as string) ?? msg.method ?? "unknown";
  const args = (params.arguments ?? params) as Record<string, unknown>;
  const target =
    (args.selector as string) ??
    (args.url as string) ??
    (args.text as string) ??
    JSON.stringify(args).slice(0, 80);
  return { toolCall: `${tool}:${target}`, targetText: target };
}

export class MCPProxy {
  private child: ChildProcess | null = null;
  private guard: SemanticActionGuard | null = null;
  private breaker: CircuitBreaker;
  private auditStream: WriteStream | null = null;
  private config: ProxyConfig;
  private blocked = 0;
  private passed = 0;

  constructor(config: ProxyConfig = {}) {
    this.config = config;
    this.breaker = createCircuitBreaker({
      maxIdenticalSteps: config.maxIdenticalSteps ?? 3,
      maxTotalSteps: config.maxTotalSteps ?? 50,
    });

    if (config.userIntent) {
      this.guard = createSemanticGuard({ userIntent: config.userIntent });
    }

    if (config.auditLog) {
      this.auditStream = createWriteStream(config.auditLog, { flags: "a" });
    }
  }

  /** Wrap an MCP command. args = everything after `--` */
  async wrap(command: string, args: string[]): Promise<void> {
    console.error(`[ejento proxy] Wrapping: ${command} ${args.join(" ")}`);
    console.error(`[ejento proxy] SemanticGuard: ${this.guard ? "ON" : "OFF (no --intent provided)"}`);
    console.error(`[ejento proxy] CircuitBreaker: ON (max ${this.config.maxTotalSteps ?? 50} steps)`);
    console.error(`[ejento proxy] Mode: ${this.config.dryRun ? "DRY-RUN (log only)" : "ACTIVE (block dangerous)"}`);

    this.child = spawn(command, args, {
      stdio: ["pipe", "pipe", "inherit"],
    });

    // Proxy stdin → child stdin (from Claude/agent)
    process.stdin.pipe(this.child.stdin!);

    // Intercept child stdout → process stdout (to Claude/agent)
    const rl = createInterface({ input: this.child.stdout! });

    for await (const line of rl) {
      await this._handleLine(line);
    }

    this.child.on("exit", (code) => {
      console.error(
        `[ejento proxy] MCP process exited (${code}). ` +
          `Passed: ${this.passed} | Blocked: ${this.blocked}`
      );
      this._printSummary();
      process.exit(code ?? 0);
    });
  }

  private async _handleLine(line: string): Promise<void> {
    let msg: MCPMessage;
    try {
      msg = JSON.parse(line);
    } catch {
      // Not JSON (e.g. debug output) — pass through
      process.stdout.write(line + "\n");
      return;
    }

    // Only inspect tool calls coming FROM the agent (requests, not responses)
    if (!msg.method) {
      // Response from MCP server — pass through
      process.stdout.write(line + "\n");
      return;
    }

    if (!isBrowserAction(msg.method)) {
      process.stdout.write(line + "\n");
      return;
    }

    const { toolCall, targetText } = extractActionTarget(msg);

    // Circuit breaker check
    const tripReport = this.breaker.record(toolCall, targetText);
    if (tripReport && !this.config.dryRun) {
      this._audit({ type: "circuit_trip", toolCall, tripReport });
      this._sendError(msg, `[ejento CircuitBreaker] ${tripReport.reason}: ${tripReport.recommendation}`);
      return;
    }

    // Semantic guard check
    if (this.guard) {
      const verdict = await this.guard.check({
        actionType: msg.method.includes("navigate") ? "navigate" : "click",
        targetText,
      });

      if (!verdict.allow && !this.config.dryRun) {
        this.blocked++;
        this._audit({ type: "semantic_block", toolCall, verdict });
        this._sendError(msg, `[ejento SemanticGuard] ${verdict.reason}`);
        return;
      }

      if (!verdict.allow) {
        console.error(`[ejento proxy] DRY-RUN would block: ${toolCall} — ${verdict.reason}`);
      }
    }

    this.passed++;
    this._audit({ type: "pass", toolCall });
    process.stdout.write(line + "\n");
  }

  private _sendError(original: MCPMessage, message: string): void {
    const errorResponse: MCPMessage = {
      jsonrpc: "2.0",
      id: original.id,
      error: { code: -32603, message },
    };
    process.stdout.write(JSON.stringify(errorResponse) + "\n");
  }

  private _audit(entry: Record<string, unknown>): void {
    if (!this.auditStream) return;
    this.auditStream.write(JSON.stringify({ ts: Date.now(), ...entry }) + "\n");
  }

  private _printSummary(): void {
    const stats = this.breaker.stats();
    console.error("\n[ejento proxy] ── Session Summary ──────────────────");
    console.error(`  Total tool calls : ${stats.totalSteps}`);
    console.error(`  Passed           : ${this.passed}`);
    console.error(`  Blocked          : ${this.blocked}`);
    console.error(`  Estimated cost   : ${stats.estimatedCostUSD}`);
    if (this.guard) {
      console.error(`  Confused-deputy  : ${this.guard.confusedDeputyCount()}`);
    }
    console.error("──────────────────────────────────────────────────\n");
  }
}

export function createProxy(config?: ProxyConfig): MCPProxy {
  return new MCPProxy(config);
}
