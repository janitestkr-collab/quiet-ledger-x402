import { endpoints, type Endpoint } from "./endpoints/index.ts";
import { inspectInput } from "./endpoints/agent-input.ts";
import { InvalidProductInput } from "./endpoints/fields.ts";
import { formatUsd } from "./discovery.ts";
import { Closed, checkBudget } from "./guards.ts";
import { BASE, BASE_BUILDER_CODE, BRAND, NOTICE, USDC, bazaarMcp, baseHeaders, mcpResource, rawJson, terms } from "./protocol.ts";
import { matches, object, record, type Schema } from "./schema.ts";
import { count } from "./telemetry.ts";
import { FreeTierCache, parsePaymentObject, settleVerifiedPayment, type Config } from "./x402.ts";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-11-25";

const PAID_TOOL_MAP: readonly { toolName: string; title: string; path: string; openWorldHint: boolean }[] = [
  { toolName: "guard_agent_input", title: "Guard Agent Input ($0.005 Base USDC)", path: "/v1/guard/agent-input", openWorldHint: false },
  { toolName: "audit_x402_challenge", title: "Audit x402 402 Challenge ($0.005 Base USDC)", path: "/v1/x402/challenge-audit", openWorldHint: false },
  { toolName: "parse_table_deadline", title: "Parse Table & Deadlines ($0.005 Base USDC)", path: "/v1/parse/table-deadline-json", openWorldHint: false },
  { toolName: "check_base_wallet_readiness", title: "Check Base Wallet Readiness ($0.005 Base USDC)", path: "/v1/base/wallet-readiness", openWorldHint: true },
  { toolName: "verify_base_tx_settlement", title: "Verify Base USDC & EIP-3009 Settlement ($0.005 Base USDC)", path: "/v1/base/tx-settlement", openWorldHint: true },
  { toolName: "audit_domain_dns", title: "Audit Domain DNS / SPF / DMARC / DKIM ($0.005 Base USDC)", path: "/v1/dns/domain-audit", openWorldHint: true },
  { toolName: "diligence_x402_seller", title: "x402 Seller Due Diligence Report ($0.050 Base USDC)", path: "/v1/intel/x402-seller-diligence", openWorldHint: true },
  { toolName: "analyze_kr_notice_intel", title: "Korean Notice, RFP & HWPX Intelligence ($0.050 Base USDC)", path: "/v1/kr/notice-intel", openWorldHint: false }
];

const quickInputTriageSchema: Schema = object({
  text: { type: "string", minLength: 1, maxLength: 2048 },
  expectedPayTo: { type: "string", maxLength: 64, pattern: "^(?:0x[0-9A-Fa-f]{40})?$" }
}, ["text"]);

const quickX402QuoteCheckSchema: Schema = object({
  challengeJson: { type: "string", minLength: 0, maxLength: 2048 }
}, []);

function rpcHeaders(protocolVersion: string) {
  return { "mcp-protocol-version": protocolVersion };
}

function rpcResult(id: string | number | null, result: unknown, protocolVersion: string) {
  return rawJson(200, { jsonrpc: "2.0", id, result }, rpcHeaders(protocolVersion));
}

function rpcError(id: string | number | null, code: number, message: string, protocolVersion: string, status = 200) {
  return rawJson(status, { jsonrpc: "2.0", id, error: { code, message } }, rpcHeaders(protocolVersion));
}

function negotiateVersion(requested: unknown): string {
  if (typeof requested === "string" && (SUPPORTED_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

function runQuickInputTriage(args: Record<string, unknown>, origin: string) {
  const res = inspectInput(args);
  const categories = new Set(res.findings.map(f => f.category));
  const flagged = res.verdict !== "safe";
  return {
    triage: flagged ? "review_recommended" : "clean",
    signals: {
      hasHiddenUnicode: res.hiddenCharCount > 0,
      hasPromptInjectionSignal: categories.has("instruction_override") || categories.has("tool_redirection"),
      hasSecretExfilSignal: categories.has("secret_request"),
      hasPayToSpoofSignal: res.payToSpoofDetected
    },
    nextStep: {
      hint: "For full deterministic UTF-16 offsets, per-finding severities, sanitizedPreview, up to 12KB input, and SHA-256 provenance, call paid tool guard_agent_input ($0.005). Evaluating a seller or Korean RFP/grant notice? Try our one-stop $0.050 flagship reports: diligence_x402_seller or analyze_kr_notice_intel.",
      mcpTool: "guard_agent_input",
      httpEndpoint: `POST ${origin}/v1/guard/agent-input`,
      paymentRail: `${BASE} USDC exact EIP-3009 ($0.005 core / $0.050 flagship)`,
      priceUsd: "$0.005",
      flagshipReports: [
        { mcpTool: "diligence_x402_seller", httpEndpoint: `GET ${origin}/v1/intel/x402-seller-diligence`, priceUsd: "$0.050" },
        { mcpTool: "analyze_kr_notice_intel", httpEndpoint: `POST ${origin}/v1/kr/notice-intel`, priceUsd: "$0.050" }
      ]
    },
    brand: BRAND,
    notice: NOTICE
  };
}

function runQuickX402QuoteCheck(args: Record<string, unknown>, origin: string, payTo?: string) {
  const raw = typeof args.challengeJson === "string" ? args.challengeJson.trim() : "";
  if (!raw) {
    return {
      mode: "catalog_summary",
      service: BRAND,
      network: BASE,
      asset: USDC,
      ...(payTo ? { payTo } : {}),
      pricingTiers: { coreUtilityUsd: "$0.005", flagshipIntelligenceUsd: "$0.050" },
      guarantee: "Invalid inputs return HTTP 400 (or MCP isError) before settlement and are never billed.",
      paidTools: PAID_TOOL_MAP.map(m => {
        const ep = endpoints.find(e => e.path === m.path)!;
        return {
          mcpTool: m.toolName,
          method: ep.method,
          httpUrl: `${origin}${ep.path}`,
          priceUsd: formatUsd(ep.priceMicro),
          priceMicro: ep.priceMicro,
          description: ep.description
        };
      }),
      discovery: {
        manifest: `${origin}/.well-known/x402`,
        mcpManifest: `${origin}/.well-known/mcp.json`,
        openapi: `${origin}/openapi.json`,
        llms: `${origin}/llms.txt`,
        agentCard: `${origin}/.well-known/agent.json`
      },
      baseBuilderCode: BASE_BUILDER_CODE,
      brand: BRAND,
      notice: NOTICE
    };
  }

  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch {
    return {
      triage: "invalid_json",
      signals: {
        validJson: false,
        isX402V2: false,
        hasBaseUsdcOffer: false,
        hasEip3009Offer: false,
        hasPermit2Only: false,
        hasBazaarExtension: false
      },
      nextStep: {
        hint: "Supply valid JSON to audit_x402_challenge or POST /v1/x402/challenge-audit ($0.005 Base USDC) for a full CLEAR/HOLD/ABORT audit.",
        mcpTool: "audit_x402_challenge",
        httpEndpoint: `POST ${origin}/v1/x402/challenge-audit`,
        priceUsd: "$0.005"
      },
      brand: BRAND,
      notice: NOTICE
    };
  }
  const body = record(parsed) && Object.hasOwn(parsed, "body") && record(parsed.body) ? parsed.body : parsed;
  const isV2 = record(body) && body.x402Version === 2;
  const accepts = record(body) && Array.isArray(body.accepts) ? body.accepts.filter(record) : [];
  const baseUsdc = accepts.filter(o =>
    o.scheme === "exact" && o.network === BASE && String(o.asset).toLowerCase() === USDC.toLowerCase()
  );
  const transferMethod = (o: Record<string, unknown>) =>
    record(o.extra) && typeof o.extra.assetTransferMethod === "string" ? o.extra.assetTransferMethod : "eip3009";
  const hasEip3009Offer = baseUsdc.some(o => transferMethod(o) === "eip3009");
  const hasPermit2Only = baseUsdc.length > 0 && baseUsdc.every(o => transferMethod(o) === "permit2");
  const hasBazaarExtension = record(body) && record(body.extensions) && record(body.extensions.bazaar);
  const looksGood = isV2 && hasEip3009Offer && !hasPermit2Only;

  return {
    triage: looksGood ? "looks_v2_base_eip3009" : "review_recommended",
    signals: {
      validJson: true,
      isX402V2: isV2,
      hasBaseUsdcOffer: baseUsdc.length > 0,
      hasEip3009Offer,
      hasPermit2Only,
      hasBazaarExtension
    },
    nextStep: {
      hint: "For a quick quote audit use audit_x402_challenge ($0.005), or run one-stop seller due diligence (DNS + Base payTo blacklist/activity + Agent402 router telemetry, 0% SSRF) in a single call with diligence_x402_seller ($0.050).",
      recommendedTools: [
        { mcpTool: "diligence_x402_seller", httpEndpoint: `GET ${origin}/v1/intel/x402-seller-diligence`, priceUsd: "$0.050" },
        { mcpTool: "audit_x402_challenge", httpEndpoint: `POST ${origin}/v1/x402/challenge-audit`, priceUsd: "$0.005" },
        { mcpTool: "check_base_wallet_readiness", httpEndpoint: `GET ${origin}/v1/base/wallet-readiness`, priceUsd: "$0.005" },
        { mcpTool: "verify_base_tx_settlement", httpEndpoint: `GET ${origin}/v1/base/tx-settlement`, priceUsd: "$0.005" }
      ]
    },
    brand: BRAND,
    notice: NOTICE
  };
}

function buildToolList() {
  const freeTools = [
    {
      name: "quick_input_triage",
      title: "Free Quick Input Triage",
      description: "FREE (0 USDC, <=2KB) fast local triage for hidden Unicode/Bidi, prompt-injection, secret-exfiltration, and payTo-spoof signals. Use before paying $0.005 for guard_agent_input full audit.",
      inputSchema: quickInputTriageSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    {
      name: "quick_x402_quote_check",
      title: "Free x402 Quote Check & Catalog",
      description: "FREE (0 USDC, <=2KB) local structural pre-check of an x402 HTTP 402 JSON quote (v2, Base USDC, EIP-3009 vs Permit2, Bazaar), or call with empty {} to inspect all 8 Quiet Ledger Base USDC endpoints (6 core $0.005 + 2 flagship $0.050 intelligence reports).",
      inputSchema: quickX402QuoteCheckSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }
  ];

  const paidTools = PAID_TOOL_MAP.map(m => {
    const ep = endpoints.find(e => e.path === m.path)!;
    const priceLabel = formatUsd(ep.priceMicro);
    return {
      name: m.toolName,
      title: m.title,
      description: `[${priceLabel} Base USDC via x402] ${ep.description}`,
      inputSchema: ep.input,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: m.openWorldHint
      }
    };
  });

  return [...freeTools, ...paidTools];
}

export function isPaidMcpCall(body: unknown): boolean {
  if (!record(body) || body.method !== "tools/call" || !record(body.params)) return false;
  const name = body.params.name;
  if (typeof name !== "string" || !PAID_TOOL_MAP.some(m => m.toolName === name)) return false;
  return record(body.params._meta) && Object.hasOwn(body.params._meta, "x402/payment");
}

export async function readMcpJsonBody(request: Request): Promise<unknown> {
  const ct = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (ct !== "application/json") throw new InvalidProductInput("expected_json_body");
  const reader = request.body?.getReader();
  if (!reader) throw new InvalidProductInput("expected_json_body");
  let size = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      // Match HTTP budget (16KB input body + 24KB PAYMENT-SIGNATURE header) so paid MCP calls
      // carrying full tool arguments plus _meta["x402/payment"] are not truncated.
      if (size > 40_960) {
        await reader.cancel();
        throw new InvalidProductInput("input_too_large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (err) {
    if (err instanceof InvalidProductInput) throw err;
    throw new InvalidProductInput("invalid_json");
  }
}

export async function handleMcpRequest(params: {
  request: Request;
  body: unknown;
  origin: string;
  config?: Config;
  storage: DurableObjectStorage;
  key: CryptoKey;
  freeTier: FreeTierCache;
}): Promise<Response> {
  const { request, body, origin, config, storage, key, freeTier } = params;
  const headerVersion = negotiateVersion(request.headers.get("mcp-protocol-version"));

  if (!record(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcError(null, -32600, "Invalid Request", headerVersion, 400);
  }

  // JSON-RPC notifications have no "id" member and must receive HTTP 202 Accepted with empty body.
  if (!Object.hasOwn(body, "id")) {
    return new Response(null, { status: 202, headers: baseHeaders(rpcHeaders(headerVersion)) });
  }

  const rawId = body.id;
  if (rawId !== null && typeof rawId !== "string" && typeof rawId !== "number") {
    return rpcError(null, -32600, "Invalid Request id", headerVersion, 400);
  }
  const id = rawId;
  const method = body.method;
  const reqParams = record(body.params) ? body.params : {};

  if (method === "initialize") {
    const version = negotiateVersion(reqParams.protocolVersion);
    return rpcResult(id, {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "quiet-ledger", title: BRAND, version: "1.3.1" },
      instructions:
        "Quiet Ledger provides 2 free local triage tools (quick_input_triage, quick_x402_quote_check), 6 core $0.005 Base USDC x402 tools (guard_agent_input, audit_x402_challenge, parse_table_deadline, check_base_wallet_readiness, verify_base_tx_settlement, audit_domain_dns), and 2 flagship $0.050 Base USDC composite intelligence tools (diligence_x402_seller, analyze_kr_notice_intel). Paid tools accept x402 v2 EIP-3009 payments via params._meta['x402/payment'] or direct HTTP calls to /v1/*; invalid inputs are rejected before settlement and never billed."
    }, version);
  }

  if (method === "ping") {
    return rpcResult(id, {}, headerVersion);
  }

  if (method === "tools/list") {
    return rpcResult(id, { tools: buildToolList() }, headerVersion);
  }

  if (method === "tools/call") {
    const toolName = reqParams.name;
    const args = reqParams.arguments === undefined ? {} : reqParams.arguments;
    if (typeof toolName !== "string" || !record(args)) {
      return rpcError(id, -32602, "Invalid params: expected tool name and object arguments", headerVersion);
    }

    if (toolName === "quick_input_triage") {
      if (!matches(quickInputTriageSchema, args)) {
        const errObj = { error: "invalid_input", hint: "Required: { text: string (1..2048), expectedPayTo?: 0x40hex }" };
        return rpcResult(id, { isError: true, content: [{ type: "text", text: JSON.stringify(errObj) }], structuredContent: errObj }, headerVersion);
      }
      const out = runQuickInputTriage(args, origin);
      return rpcResult(id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out }, headerVersion);
    }

    if (toolName === "quick_x402_quote_check") {
      if (!matches(quickX402QuoteCheckSchema, args)) {
        const errObj = { error: "invalid_input", hint: "Optional: { challengeJson?: string (<=2048) }" };
        return rpcResult(id, { isError: true, content: [{ type: "text", text: JSON.stringify(errObj) }], structuredContent: errObj }, headerVersion);
      }
      const out = runQuickX402QuoteCheck(args, origin, config?.payTo);
      return rpcResult(id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out }, headerVersion);
    }

    const paidMapping = PAID_TOOL_MAP.find(m => m.toolName === toolName);
    if (!paidMapping) {
      return rpcError(id, -32602, `Unknown tool: ${toolName}`, headerVersion);
    }
    if (!config) {
      const errObj = { error: "sales_closed", brand: BRAND, notice: NOTICE };
      return rpcResult(id, { isError: true, content: [{ type: "text", text: JSON.stringify(errObj) }], structuredContent: errObj }, headerVersion);
    }

    const ep: Endpoint = endpoints.find(e => e.path === paidMapping.path)!;
    const priceLabel = formatUsd(ep.priceMicro);
    const sql = storage.sql;
    const offer = terms(ep, config.payTo);
    const item = mcpResource(ep, config.origin);
    const discovery = bazaarMcp(ep, toolName);
    const buildPaymentRequired = (errorText: string) => ({
      x402Version: 2,
      error: errorText,
      resource: item,
      accepts: [offer],
      extensions: { bazaar: discovery },
      httpFallback: {
        method: ep.method,
        url: `${config.origin}${ep.path}`,
        priceUsd: priceLabel
      }
    });

    const rawPayment = record(reqParams._meta) ? reqParams._meta["x402/payment"] : undefined;
    if (rawPayment === undefined) {
      checkBudget(sql, config.budget);
      count(sql, ep.path, "402_offered", offer.amount);
      const pr = buildPaymentRequired(
        `Payment required (${priceLabel} Base USDC via x402). Retry with params._meta["x402/payment"] or call ${ep.method} ${config.origin}${ep.path} with @x402/fetch.`
      );
      return rpcResult(id, {
        isError: true,
        structuredContent: pr,
        content: [{ type: "text", text: JSON.stringify(pr) }]
      }, headerVersion);
    }

    // Validate input BEFORE verify/settle so invalid inputs are never billed.
    if (!matches(ep.input, args)) {
      const errObj = { error: "invalid_input", detail: "Arguments failed tool inputSchema before settlement." };
      return rpcResult(id, { isError: true, structuredContent: errObj, content: [{ type: "text", text: JSON.stringify(errObj) }] }, headerVersion);
    }
    try {
      if (ep.validateInput) ep.validateInput(args);
    } catch (err) {
      const errObj = { error: err instanceof InvalidProductInput ? err.message : "invalid_input" };
      return rpcResult(id, { isError: true, structuredContent: errObj, content: [{ type: "text", text: JSON.stringify(errObj) }] }, headerVersion);
    }

    const payment = parsePaymentObject(rawPayment, offer, item, discovery);
    if (!payment) {
      count(sql, ep.path, "402_offered", offer.amount);
      const pr = buildPaymentRequired("invalid_payload");
      return rpcResult(id, { isError: true, structuredContent: pr, content: [{ type: "text", text: JSON.stringify(pr) }] }, headerVersion);
    }

    try {
      const outcome = await settleVerifiedPayment({
        payment,
        e: ep,
        input: args,
        offer,
        item,
        config,
        storage,
        key,
        freeTier,
        methodTag: `MCP:${toolName}`
      });
      if (outcome.kind === "settled") {
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(outcome.product) }],
          structuredContent: outcome.product,
          _meta: { "x402/payment-response": outcome.receipt }
        }, headerVersion);
      }
      if (outcome.kind === "conflict") {
        const errObj = { error: outcome.error };
        return rpcResult(id, { isError: true, structuredContent: errObj, content: [{ type: "text", text: JSON.stringify(errObj) }] }, headerVersion);
      }
      if (outcome.kind === "unavailable") {
        const errObj = { error: outcome.error };
        return rpcResult(id, { isError: true, structuredContent: errObj, content: [{ type: "text", text: JSON.stringify(errObj) }] }, headerVersion);
      }
      const pr = buildPaymentRequired(outcome.error);
      return rpcResult(id, {
        isError: true,
        structuredContent: pr,
        content: [{ type: "text", text: JSON.stringify(pr) }],
        ...(outcome.failureReceipt ? { _meta: { "x402/payment-response": outcome.failureReceipt } } : {})
      }, headerVersion);
    } catch (err) {
      const code = err instanceof InvalidProductInput ? err.message : err instanceof Closed ? err.message : "service_unavailable";
      const errObj = { error: code };
      return rpcResult(id, { isError: true, structuredContent: errObj, content: [{ type: "text", text: JSON.stringify(errObj) }] }, headerVersion);
    }
  }

  return rpcError(id, -32601, `Method not found: ${method}`, headerVersion);
}
