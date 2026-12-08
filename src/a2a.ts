import { endpoints } from "./endpoints/index.ts";
import { inspectInput } from "./endpoints/agent-input.ts";
import { formatUsd } from "./discovery.ts";
import { BASE, BRAND, NOTICE, USDC, rawJson } from "./protocol.ts";
import { record } from "./schema.ts";

const MAX_A2A_BODY_BYTES = 8_192;

function a2aError(id: string | number | null, code: number, message: string, status = 200) {
  return rawJson(status, { jsonrpc: "2.0", id, error: { code, message } });
}

function extractUserText(params: Record<string, unknown>): string {
  const msg = record(params.message) ? params.message : undefined;
  const parts = msg && Array.isArray(msg.parts) ? msg.parts : [];
  const chunks: string[] = [];
  for (const part of parts) {
    if (!record(part)) continue;
    if (typeof part.text === "string" && part.text.trim()) {
      chunks.push(part.text.trim());
    }
  }
  return chunks.join("\n").slice(0, 2048);
}

function pickRecommendedEndpoints(query: string) {
  const q = query.toLowerCase();
  const picks: string[] = [];
  if (/\b(?:diligence|seller|counterparty|trust|risk|vet|onboard|agent402)\b/.test(q)) {
    picks.push("/v1/intel/x402-seller-diligence");
  }
  if (/(?:\b(?:notice|rfp|tender|grant|korean|korea|hwpx)\b|공고|입찰|지원사업|공모전|채용|자격요건|자부담|제출서류|독소)/.test(q)) {
    picks.push("/v1/kr/notice-intel");
  }
  if (/\b(?:wallet|balance|usdc|blacklist|eip-?7702|allowance|readiness)\b/.test(q)) {
    picks.push("/v1/base/wallet-readiness");
  }
  if (/\b(?:tx|txhash|receipt|settlement|settle|nonce|eip-?3009|authorization)\b/.test(q)) {
    picks.push("/v1/base/tx-settlement");
  }
  if (/\b(?:dns|spf|dmarc|dkim|mx|domain|email|mail|spoof)\b/.test(q)) {
    picks.push("/v1/dns/domain-audit");
  }
  if (/\b(?:402|x402|challenge|quote|permit2|payto)\b/.test(q)) {
    picks.push("/v1/x402/challenge-audit");
  }
  if (/\b(?:table|csv|markdown|html|hwpx|deadline|krw|extract)\b/.test(q)) {
    picks.push("/v1/parse/table-deadline-json");
  }
  if (/\b(?:prompt|injection|unicode|bidi|guard|secret|exfil|homoglyph)\b/.test(q)) {
    picks.push("/v1/guard/agent-input");
  }
  return picks.length > 0 ? endpoints.filter(e => picks.includes(e.path)) : endpoints;
}

function buildReplyText(userText: string, origin: string, payTo?: string): string {
  const matched = pickRecommendedEndpoints(userText);
  const lines = [
    `${BRAND} — 8 Base USDC (${BASE}) HTTP x402 v2, A2A (/a2a) & Remote MCP (/mcp) agent APIs (6 core $0.005 utilities + 2 flagship $0.050 composite intelligence reports).`,
    `Payment rail: x402 v2 exact EIP-3009 USDC (${USDC})${payTo ? `, payTo=${payTo}` : ""}. Invalid inputs return HTTP 400 before settlement and are never billed.`,
    "",
    matched.length < endpoints.length ? "Recommended paid endpoints for your query:" : "Available paid endpoints ($0.005 core / $0.050 composite intelligence):"
  ];

  for (const e of matched) {
    lines.push(`- ${e.method} ${origin}${e.path} (${formatUsd(e.priceMicro)}) — ${e.name}: ${e.inputSummary ?? ""}`);
  }

  // If the caller sent substantial text asking for a scan/triage, run zero-cost local signal check.
  if (userText.length >= 12 && /\b(?:scan|check|triage|guard|injection|ignore previous|0x[0-9a-f]{40})\b/i.test(userText)) {
    const triage = inspectInput({ text: userText.slice(0, 2048), expectedPayTo: "" });
    lines.push(
      "",
      `Free quick triage signal: verdict=${triage.verdict}, hiddenChars=${triage.hiddenCharCount}, payToSpoof=${triage.payToSpoofDetected}. For full UTF-16 offsets, sanitizedPreview & SHA-256 provenance, call POST ${origin}/v1/guard/agent-input ($0.005 Base USDC).`
    );
  }

  lines.push(
    "",
    `Free discovery & tools: Remote Streamable HTTP MCP at POST ${origin}/mcp (2 free triage tools + 8 paid x402 tools), manifest at GET ${origin}/.well-known/x402, OpenAPI at GET ${origin}/openapi.json, agent guide at GET ${origin}/llms.txt, and free sample at POST ${origin}/v1/sample.`,
    `Notice: ${NOTICE}`
  );
  return lines.join("\n");
}

async function readA2aBody(request: Request): Promise<unknown> {
  const ct = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (ct !== "application/json") throw new Error("expected_json_body");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("expected_json_body");
  let size = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_A2A_BODY_BYTES) {
      await reader.cancel();
      throw new Error("input_too_large");
    }
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

export async function handleA2aRequest(request: Request, origin: string, payTo?: string): Promise<Response> {
  let body: unknown;
  try {
    body = await readA2aBody(request);
  } catch (err) {
    const code = err instanceof Error && err.message === "input_too_large" ? -32600 : -32700;
    const msg = err instanceof Error && err.message === "input_too_large" ? "Request payload too large" : "Parse error";
    return a2aError(null, code, msg, 400);
  }

  if (!record(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return a2aError(null, -32600, "Invalid Request", 400);
  }
  const rawId = Object.hasOwn(body, "id") ? body.id : null;
  if (rawId !== null && typeof rawId !== "string" && typeof rawId !== "number") {
    return a2aError(null, -32600, "Invalid Request id", 400);
  }

  const method = body.method;
  const params = record(body.params) ? body.params : {};

  if (method === "message/send" || method === "tasks/send") {
    const msg = record(params.message) ? params.message : undefined;
    const contextId = typeof msg?.contextId === "string" && msg.contextId.length <= 128
      ? msg.contextId
      : crypto.randomUUID();
    const taskId = typeof params.id === "string" && params.id.length <= 128
      ? params.id
      : crypto.randomUUID();
    const userText = extractUserText(params);
    const answerText = buildReplyText(userText, origin, payTo);
    const now = new Date().toISOString();

    return rawJson(200, {
      jsonrpc: "2.0",
      id: rawId,
      result: {
        kind: "task",
        id: taskId,
        contextId,
        status: {
          state: "completed",
          timestamp: now
        },
        artifacts: [
          {
            artifactId: crypto.randomUUID(),
            name: "answer",
            parts: [{ kind: "text", text: answerText }]
          }
        ],
        history: [
          {
            kind: "message",
            messageId: crypto.randomUUID(),
            contextId,
            role: "agent",
            parts: [{ kind: "text", text: answerText }]
          }
        ]
      }
    });
  }

  if (method === "tasks/get" || method === "tasks/cancel") {
    return a2aError(rawId, -32001, "Stateless A2A server: tasks complete immediately in message/send.", 200);
  }

  return a2aError(rawId, -32601, `Method not found: ${method}`, 200);
}
