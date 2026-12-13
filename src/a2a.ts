import { endpoints, freeNames } from "./endpoints/index.ts";
import { inspectInput } from "./endpoints/agent-input.ts";
import { formatUsd, pricingSummary } from "./discovery.ts";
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
  if (/\b(?:catalog|capabilities|all (?:apis|tools|endpoints))\b|전체|목록/.test(q)) return endpoints;
  const explicit = endpoints.filter(e => q.includes(e.toolName) || q.includes(e.path));
  if (explicit.length) return explicit;
  const matched = endpoints.filter(e => e.topics.test(q));
  return matched.length ? matched : endpoints;
}

function buildReplyText(userText: string, origin: string, payTo?: string): string {
  const matched = pickRecommendedEndpoints(userText);
  const lines = [
    `${BRAND} — ${endpoints.length} Base USDC (${BASE}) HTTP x402 v2 APIs, A2A discovery (/a2a) and Remote MCP (/mcp). ${pricingSummary(endpoints)}.`,
    `Payment rail: x402 v2 exact EIP-3009 USDC (${USDC})${payTo ? `, payTo=${payTo}` : ""}. Invalid inputs return HTTP 400 before settlement and are never billed.`,
    "",
    matched.length < endpoints.length ? "Recommended paid endpoints for your query:" : "Available paid endpoints:"
  ];

  for (const e of matched) {
    lines.push(`- ${e.method} ${origin}${e.path} (${formatUsd(e.priceMicro)}) — ${e.name}. MCP ${e.toolName}. ${e.inputSummary ?? ""}`);
  }

  // If the caller sent substantial text asking for a scan/triage, run zero-cost local signal check.
  if (userText.length >= 12 && /\b(?:scan|check|triage|guard|injection|ignore previous|0x[0-9a-f]{40})\b/i.test(userText)) {
    const triage = inspectInput({ text: userText.slice(0, 2048), expectedPayTo: "" });
    lines.push(
      "",
      `Free input triage: verdict=${triage.verdict}, hiddenChars=${triage.hiddenCharCount}, payToSpoof=${triage.payToSpoofDetected}. For offsets, sanitizedPreview and SHA-256 provenance, call ${endpoints[0].method} ${origin}${endpoints[0].path} (${formatUsd(endpoints[0].priceMicro)} Base USDC).`
    );
  }

  lines.push(
    "",
    `Remote MCP at POST ${origin}/mcp (${freeNames.length} free + ${endpoints.length} paid). Get input schemas and examples at ${origin}/.well-known/mcp.json, ${origin}/.well-known/x402, ${origin}/openapi.json or ${origin}/llms.txt. Free sample at POST ${origin}/v1/sample.`,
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

  return a2aError(rawId, -32601, "Method not found", 200);
}
