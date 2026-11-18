/**
 * Token-Burn & Infinite-Loop Circuit Breaker
 *
 * Tracks repeated identical DOM snapshots + tool-call hashes.
 * If an agent retries the same failing click 3+ times, kills the
 * trajectory, logs the exact loop state, and outputs cost wasted ($X.XX).
 *
 * Integrates with Zeitaku's loop-detection logic.
 */

import { createHash } from "crypto";

export interface CircuitBreakerConfig {
  /** How many identical steps before triggering (default: 3) */
  maxIdenticalSteps?: number;
  /** Max total steps before hard kill (default: 50) */
  maxTotalSteps?: number;
  /** Cost per 1k input tokens in USD (default: claude-3-sonnet pricing) */
  costPer1kInputTokens?: number;
  /** Cost per 1k output tokens in USD */
  costPer1kOutputTokens?: number;
  /** Estimated avg tokens per step (input) */
  avgInputTokensPerStep?: number;
  /** Estimated avg tokens per step (output) */
  avgOutputTokensPerStep?: number;
}

export interface StepRecord {
  index: number;
  toolCall: string;       // e.g. "click:#submit-btn"
  domHash: string;        // SHA256 of relevant DOM snapshot
  timestamp: number;
  tokenEstimate?: number;
}

export interface CircuitTripReport {
  reason: "identical_loop" | "max_steps_exceeded" | "dom_freeze";
  loopStartIndex: number;
  loopLength: number;
  repeatedStep: StepRecord;
  totalSteps: number;
  estimatedCostUSD: string;   // "$0.42"
  loopSignature: string;      // hash identifying the loop
  recommendation: string;
}

const DEFAULT_CONFIG: Required<CircuitBreakerConfig> = {
  maxIdenticalSteps: 3,
  maxTotalSteps: 50,
  costPer1kInputTokens: 0.003,
  costPer1kOutputTokens: 0.015,
  avgInputTokensPerStep: 800,
  avgOutputTokensPerStep: 200,
};

export class CircuitBreaker {
  private config: Required<CircuitBreakerConfig>;
  private steps: StepRecord[] = [];
  private tripped = false;
  private tripReport: CircuitTripReport | null = null;

  constructor(config: CircuitBreakerConfig = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /** Call this after every agent step */
  record(toolCall: string, domSnapshot: string, tokenEstimate?: number): CircuitTripReport | null {
    if (this.tripped) return this.tripReport;

    const domHash = createHash("sha256").update(domSnapshot).digest("hex").slice(0, 16);
    const step: StepRecord = {
      index: this.steps.length,
      toolCall,
      domHash,
      timestamp: Date.now(),
      tokenEstimate,
    };
    this.steps.push(step);

    // Check 1: max total steps
    if (this.steps.length >= this.config.maxTotalSteps) {
      return this._trip("max_steps_exceeded", step, 0);
    }

    // Check 2: identical tool-call + DOM hash repeated N times
    const signature = `${toolCall}::${domHash}`;
    const matchingIndices = this.steps
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => `${s.toolCall}::${s.domHash}` === signature)
      .map(({ i }) => i);

    if (matchingIndices.length >= this.config.maxIdenticalSteps) {
      const loopStart = matchingIndices[0];
      return this._trip("identical_loop", step, loopStart);
    }

    // Check 3: DOM freeze — same DOM hash for last N steps regardless of tool call
    const recent = this.steps.slice(-this.config.maxIdenticalSteps);
    if (
      recent.length === this.config.maxIdenticalSteps &&
      recent.every((s) => s.domHash === recent[0].domHash) &&
      recent.some((s) => s.toolCall !== recent[0].toolCall)
    ) {
      return this._trip("dom_freeze", step, this.steps.length - this.config.maxIdenticalSteps);
    }

    return null;
  }

  private _trip(
    reason: CircuitTripReport["reason"],
    lastStep: StepRecord,
    loopStart: number
  ): CircuitTripReport {
    this.tripped = true;

    const totalSteps = this.steps.length;
    const costPerStep =
      (this.config.avgInputTokensPerStep / 1000) * this.config.costPer1kInputTokens +
      (this.config.avgOutputTokensPerStep / 1000) * this.config.costPer1kOutputTokens;
    const totalCost = costPerStep * totalSteps;

    const loopLength = totalSteps - loopStart;
    const loopCost = costPerStep * loopLength;

    const recommendations: Record<CircuitTripReport["reason"], string> = {
      identical_loop: `Agent retried "${lastStep.toolCall}" ${this.config.maxIdenticalSteps}x on the same DOM. ` +
        `Wasted ~$${loopCost.toFixed(4)} in loop. Add a backoff + re-read DOM strategy.`,
      max_steps_exceeded: `Trajectory hit ${this.config.maxTotalSteps} steps. Total cost ~$${totalCost.toFixed(4)}. ` +
        `Add early-exit condition or decompose task.`,
      dom_freeze: `DOM state unchanged across ${this.config.maxIdenticalSteps} steps despite different tool calls. ` +
        `Page may be unresponsive or agent is stuck in a redirect loop.`,
    };

    this.tripReport = {
      reason,
      loopStartIndex: loopStart,
      loopLength,
      repeatedStep: lastStep,
      totalSteps,
      estimatedCostUSD: `$${totalCost.toFixed(4)}`,
      loopSignature: createHash("sha256")
        .update(`${lastStep.toolCall}::${lastStep.domHash}`)
        .digest("hex")
        .slice(0, 12),
      recommendation: recommendations[reason],
    };

    console.error(
      `\n[CircuitBreaker] ⚡ TRIPPED — ${reason}\n` +
        `  Steps: ${totalSteps} | Loop start: ${loopStart} | Cost burned: ${this.tripReport.estimatedCostUSD}\n` +
        `  ${this.tripReport.recommendation}\n`
    );

    return this.tripReport;
  }

  isTripped() { return this.tripped; }
  getReport() { return this.tripReport; }
  getSteps() { return this.steps; }

  stats() {
    const costPerStep =
      (this.config.avgInputTokensPerStep / 1000) * this.config.costPer1kInputTokens +
      (this.config.avgOutputTokensPerStep / 1000) * this.config.costPer1kOutputTokens;

    return {
      totalSteps: this.steps.length,
      tripped: this.tripped,
      estimatedCostUSD: `$${(costPerStep * this.steps.length).toFixed(4)}`,
      uniqueToolCalls: new Set(this.steps.map((s) => s.toolCall)).size,
      uniqueDomStates: new Set(this.steps.map((s) => s.domHash)).size,
    };
  }
}

export function createCircuitBreaker(config?: CircuitBreakerConfig): CircuitBreaker {
  return new CircuitBreaker(config);
}
