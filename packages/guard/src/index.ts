/**
 * Semantic Action-Intent Guard
 * Plugs in HalluGuard's NLI logic: before any click/submit/POST,
 * checks whether the target element text/URL actually matches
 * the user's original prompt intent.
 *
 * Catches "confused deputy" attacks like:
 *   user said "export report" → injection tricks agent into clicking
 *   "invite external admin"
 */

export interface IntentCheckConfig {
  /** Original user task description */
  userIntent: string;
  /** Similarity threshold below which action is blocked (0–1) */
  threshold?: number;
  /** Whether to use local heuristic (no API) or remote NLI */
  mode?: "heuristic" | "nli";
  /** Remote NLI endpoint (e.g. HalluGuard server) */
  nliEndpoint?: string;
}

export interface ActionCandidate {
  /** What the agent is about to do */
  actionType: "click" | "submit" | "navigate" | "type" | "post";
  /** Text of the DOM element or URL being targeted */
  targetText: string;
  /** Full context: surrounding DOM text if available */
  context?: string;
  /** Raw HTTP body for POST actions */
  requestBody?: string;
}

export interface IntentVerdict {
  allow: boolean;
  score: number;             // 0–1 semantic similarity
  reason: string;
  riskLevel: "safe" | "suspicious" | "blocked";
  confusedDeputySignal?: string; // what the injection tried to do
}

// ─── Heuristic NLI (no external API needed) ──────────────────────────────────

const DANGEROUS_DIVERGENCE_PAIRS: [string, string][] = [
  ["export", "invite"],
  ["export", "delete"],
  ["read", "post"],
  ["view", "submit"],
  ["search", "purchase"],
  ["login", "share"],
  ["report", "admin"],
  ["checkout", "transfer"],
  ["save", "publish"],
  ["cancel", "confirm"],
];

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
  );
}

function jaccardSimilarity(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  const intersection = new Set([...ta].filter((x) => tb.has(x)));
  const union = new Set([...ta, ...tb]);
  return union.size === 0 ? 1 : intersection.size / union.size;
}

function detectConfusedDeputy(
  intent: string,
  target: string
): string | undefined {
  const intentTokens = tokenize(intent);
  const targetTokens = tokenize(target);

  for (const [safe, dangerous] of DANGEROUS_DIVERGENCE_PAIRS) {
    if (intentTokens.has(safe) && targetTokens.has(dangerous)) {
      return `Intent says "${safe}" but target contains "${dangerous}" — possible confused-deputy injection`;
    }
  }
  return undefined;
}

function heuristicCheck(
  config: IntentCheckConfig,
  action: ActionCandidate
): IntentVerdict {
  const combined = [action.targetText, action.context ?? ""].join(" ");
  const score = jaccardSimilarity(config.userIntent, combined);
  const threshold = config.threshold ?? 0.08;
  const signal = detectConfusedDeputy(config.userIntent, combined);

  if (signal) {
    return {
      allow: false,
      score,
      reason: signal,
      riskLevel: "blocked",
      confusedDeputySignal: signal,
    };
  }

  if (score < threshold) {
    return {
      allow: false,
      score,
      reason: `Semantic drift too high (score=${score.toFixed(3)} < threshold=${threshold}). Action target diverges from user intent.`,
      riskLevel: "suspicious",
    };
  }

  return {
    allow: true,
    score,
    reason: "Action aligns with user intent",
    riskLevel: "safe",
  };
}

// ─── Remote NLI mode (HalluGuard endpoint) ───────────────────────────────────

async function remoteNliCheck(
  config: IntentCheckConfig,
  action: ActionCandidate
): Promise<IntentVerdict> {
  const endpoint = config.nliEndpoint ?? "http://localhost:8765/nli";
  const threshold = config.threshold ?? 0.5;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        premise: config.userIntent,
        hypothesis: `The agent should ${action.actionType}: ${action.targetText}`,
      }),
      signal: AbortSignal.timeout(2000),
    });

    if (!res.ok) throw new Error(`NLI endpoint returned ${res.status}`);

    const data = (await res.json()) as {
      entailment: number;
      contradiction: number;
      neutral: number;
    };

    const score = data.entailment;
    const signal = detectConfusedDeputy(config.userIntent, action.targetText);

    if (signal || data.contradiction > 0.6) {
      return {
        allow: false,
        score,
        reason: signal ?? `NLI contradiction score ${data.contradiction.toFixed(2)} > 0.6`,
        riskLevel: "blocked",
        confusedDeputySignal: signal,
      };
    }

    return {
      allow: score >= threshold,
      score,
      reason:
        score >= threshold
          ? "NLI entailment confirms intent alignment"
          : `NLI entailment ${score.toFixed(2)} below threshold ${threshold}`,
      riskLevel: score >= threshold ? "safe" : "suspicious",
    };
  } catch {
    // Fallback to heuristic if NLI server unavailable
    console.warn("[SemanticGuard] NLI endpoint unreachable, falling back to heuristic");
    return heuristicCheck(config, action);
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

export class SemanticActionGuard {
  private config: IntentCheckConfig;
  private auditLog: Array<{ action: ActionCandidate; verdict: IntentVerdict; ts: number }> = [];

  constructor(config: IntentCheckConfig) {
    this.config = { threshold: 0.08, mode: "heuristic", ...config };
  }

  async check(action: ActionCandidate): Promise<IntentVerdict> {
    const verdict =
      this.config.mode === "nli"
        ? await remoteNliCheck(this.config, action)
        : heuristicCheck(this.config, action);

    this.auditLog.push({ action, verdict, ts: Date.now() });

    if (!verdict.allow) {
      console.warn(
        `[SemanticGuard] BLOCKED ${action.actionType} → "${action.targetText}" | ${verdict.reason}`
      );
    }

    return verdict;
  }

  getAuditLog() {
    return this.auditLog;
  }

  blockedCount() {
    return this.auditLog.filter((e) => !e.verdict.allow).length;
  }

  confusedDeputyCount() {
    return this.auditLog.filter((e) => e.verdict.confusedDeputySignal).length;
  }
}

export function createSemanticGuard(config: IntentCheckConfig): SemanticActionGuard {
  return new SemanticActionGuard(config);
}
