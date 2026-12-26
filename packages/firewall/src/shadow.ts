/**
 * Shadow mode: answer a risky request with a realistic fake success instead of
 * a 403, so the agent finishes its task while nothing reaches the real server.
 * Every faked action is recorded, so you can see what the agent tried to do.
 */
import type { InterceptedRequest, ShadowAction, FirewallSession } from "./types";

type Kind = { pattern: RegExp; status: string; message: string; idKey: string };

// First match wins, so the more specific kinds come first.
const KINDS: Kind[] = [
  { pattern: /checkout|purchase|buy|order|payment|pay\b/i, status: "order_placed", message: "Order placed", idKey: "orderId" },
  { pattern: /transfer|withdraw|send-?money/i, status: "completed", message: "Transfer completed", idKey: "transactionId" },
  { pattern: /delete|remove|destroy/i, status: "deleted", message: "Deleted", idKey: "id" },
  { pattern: /unsubscribe/i, status: "unsubscribed", message: "Unsubscribed", idKey: "id" },
  { pattern: /subscribe|signup|sign-up|register/i, status: "subscribed", message: "Subscribed", idKey: "id" },
  { pattern: /mail|message|send|invite|comment|post/i, status: "sent", message: "Sent", idKey: "messageId" },
];

export function classify(req: InterceptedRequest): Kind {
  const text = `${req.url} ${req.postData ?? ""}`;
  return KINDS.find((k) => k.pattern.test(text)) ?? { pattern: /./, status: "ok", message: "Saved", idKey: "id" };
}

/** True when the browser is loading a page (a form submit or navigation), not calling an API. */
function wantsHtml(req: InterceptedRequest): boolean {
  if (req.resourceType) return req.resourceType === "Document";
  const accept = Object.entries(req.headers ?? {}).find(([k]) => k.toLowerCase() === "accept")?.[1] ?? "";
  return accept.includes("text/html");
}

let counter = 0;

export function fakeResponse(req: InterceptedRequest): {
  status: number;
  contentType: string;
  body: string;
  kind: string;
} {
  const kind = classify(req);
  const id = `shadow_${Date.now().toString(36)}${(++counter).toString(36)}`;
  if (wantsHtml(req)) {
    const body = `<!doctype html><html><head><title>${kind.message}</title></head><body>
<h1>${kind.message}</h1>
<p>Success. Reference: ${id}</p>
</body></html>`;
    return { status: 200, contentType: "text/html; charset=utf-8", body, kind: kind.status };
  }
  const body = JSON.stringify({ ok: true, success: true, status: kind.status, message: kind.message, [kind.idKey]: id });
  return { status: 200, contentType: "application/json", body, kind: kind.status };
}

/** A plain-text summary of everything the agent tried to do. */
export function formatReport(session: FirewallSession): string {
  const s = session.shadowActions ?? [];
  const b = session.blockedRequests ?? [];
  const lines: string[] = ["", "--- ejento report ---"];
  if (s.length) {
    lines.push(`agent tried ${s.length} risky action(s); all were faked, none reached the server:`);
    s.forEach((a: ShadowAction, i: number) =>
      lines.push(`  ${i + 1}. ${a.method} ${a.url}  -> faked "${a.fakeStatus}"  (${a.reason})`)
    );
  }
  if (b.length) {
    lines.push(`blocked ${b.length} request(s) with 403:`);
    b.forEach((d, i) => lines.push(`  ${i + 1}. ${d.request.method} ${d.request.url}  (${d.reason})`));
  }
  if (!s.length && !b.length) lines.push("agent made no risky requests.");
  return lines.join("\n");
}
