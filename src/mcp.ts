import { endpoints, freeNames, type Product } from "./endpoints/index.ts";
import { inspectInput } from "./endpoints/agent-input.ts";
import { InvalidProductInput } from "./endpoints/fields.ts";
import { formatUsd, freeTools, MCP_VERSION, paidToolInfo, pricingSummary, quickInputTriageSchema, quickX402QuoteCheckSchema } from "./discovery.ts";
import { Closed, checkBudget } from "./guards.ts";
import { BASE, BASE_BUILDER_CODE, BRAND, NOTICE, SERVICE_VERSION, USDC, bazaarMcp, baseHeaders, mcpResource, noticeFields, rawJson, terms } from "./protocol.ts";
import { matches, record } from "./schema.ts";
import { count } from "./telemetry.ts";
import { FreeTierCache, parsePaymentObject, selectFacilitator, settleVerifiedPayment, type Config } from "./x402.ts";

const SUPPORTED_VERSIONS = [MCP_VERSION, "2025-06-18", "2025-03-26"] as const;
const DEFAULT_PROTOCOL_VERSION = MCP_VERSION;

function recommendation(e: Product, origin: string) {
  return { mcpTool: e.toolName, httpEndpoint: e.method + " " + origin + e.path, priceUsd: formatUsd(e.priceMicro) };
}

const byName = new Map(endpoints.map(e => [e.toolName, e]));
const entry = byName.get("check_base_wallet_readiness")!;
const core = byName.get("guard_agent_input")!;
const diligence = byName.get("diligence_x402_seller")!;
const flow = byName.get("reconcile_base_usdc_flow")!;

function paidExampleHint(e: Product, origin: string) {
  const qs = e.method === "GET" ? "?" + new URLSearchParams(Object.entries(e.exampleInput).map(([k, v]) => [k, String(v)])).toString() : "";
  const url = `${origin}${e.path}${qs}`;
  return {
    mcpTool: e.toolName,
    priceUsd: formatUsd(e.priceMicro),
    method: e.method,
    url,
    arguments: e.exampleInput,
    x402Fetch: e.method === "GET"
      ? `await payFetch("${url}", { headers: { "user-agent": "quiet-ledger-client/1.4" } })`
      : `await payFetch("${url}", { method: "POST", headers: { "content-type": "application/json", "user-agent": "quiet-ledger-client/1.4" }, body: JSON.stringify(${JSON.stringify(e.exampleInput)}) })`
  };
}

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
      hint: "For offsets, finding severities, a sanitized preview and SHA-256 provenance, call " + core.toolName + ".",
      ...recommendation(core, origin),
      paymentRail: `${BASE} USDC exact EIP-3009 (${pricingSummary(endpoints)})`,
      flagshipReports: endpoints.filter(e => BigInt(e.priceMicro) >= 50_000n).map(e => recommendation(e, origin))
    },
    nextPaidExample: paidExampleHint(core, origin),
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
      pricingTiers: {
        entryUtilityUsd: formatUsd(entry.priceMicro),
        coreUtilityUsd: formatUsd(core.priceMicro),
        flagshipIntelligenceUsd: formatUsd(diligence.priceMicro),
        reconciliationUsd: formatUsd(flow.priceMicro)
      },
      guarantee: "Invalid inputs return HTTP 400 (or MCP isError) before settlement and are never billed.",
      nextPaidExample: paidExampleHint(entry, origin),
      paidTools: endpoints.map(e => ({
        mcpTool: e.toolName, method: e.method, httpUrl: origin + e.path,
        priceUsd: formatUsd(e.priceMicro), priceMicro: e.priceMicro, description: e.description,
        inputSchema: e.input, exampleInput: e.exampleInput
      })),
      discovery: {
        manifest: `${origin}/.well-known/x402`,
        manifestJson: `${origin}/.well-known/x402.json`,
        mcpManifest: `${origin}/.well-known/mcp.json`,
        mcpServerCard: `${origin}/.well-known/mcp/server-card.json`,
        serverJson: `${origin}/server.json`,
        openapi: `${origin}/openapi.json`,
        llms: `${origin}/llms.txt`,
        llmsFull: `${origin}/llms-full.txt`,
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
        hint: "Supply a JSON quote for a full CLEAR/HOLD/ABORT audit.",
        ...recommendation(byName.get("audit_x402_challenge")!, origin)
      },
      nextPaidExample: paidExampleHint(byName.get("audit_x402_challenge")!, origin),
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
      hint: "Inspect a quote before signing, review a seller, check a payment or reconcile USDC across wallets.",
      recommendedTools: ["diligence_x402_seller", "audit_x402_challenge", "check_base_wallet_readiness",
        "verify_base_tx_settlement", "reconcile_base_usdc_flow"].map(name => recommendation(byName.get(name)!, origin))
    },
    nextPaidExample: paidExampleHint(byName.get("audit_x402_challenge")!, origin),
    brand: BRAND,
    notice: NOTICE
  };
}

function buildToolList(origin: string) {
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const free = freeTools(endpoints).map(({ name, title, description, inputSchema, exampleInput }) => ({
    name, title, description, inputSchema, annotations, _meta: { "quiet-ledger/exampleInput": exampleInput }
  }));
  const paid = endpoints.map(e => {
    const meta = paidToolInfo(e, origin);
    return {
      name: meta.name, title: meta.title,
      description: `[${meta.priceUsd} Base USDC via x402] ${e.description}`,
      inputSchema: e.input,
      annotations: { ...annotations, openWorldHint: e.openWorldHint },
      _meta: {
        "x402/price": { network: BASE, asset: USDC, amount: e.priceMicro, priceUsd: meta.priceUsd },
        "quiet-ledger/exampleInput": e.exampleInput,
        "quiet-ledger/httpFallback": meta.httpFallback
      }
    };
  });
  return [...free, ...paid];
}

export function isPaidMcpCall(body: unknown): boolean {
  if (!record(body) || body.method !== "tools/call" || !record(body.params)) return false;
  const name = body.params.name;
  if (typeof name !== "string" || !byName.has(name)) return false;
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
      serverInfo: { name: "quiet-ledger", title: BRAND, version: SERVICE_VERSION },
      instructions: `${BRAND} provides ${freeNames.length} free tools (${freeNames.join(", ")}) and ${endpoints.length} paid tools (${pricingSummary(endpoints)} Base USDC). Use tools/list for inputSchema, prices and examples. Request an unsigned quote, then retry the same arguments with x402 v2 EIP-3009 in params._meta["x402/payment"]. Invalid inputs fail before settlement.`
    }, version);
  }

  if (method === "ping") {
    return rpcResult(id, {}, headerVersion);
  }

  if (method === "tools/list") {
    return rpcResult(id, { tools: buildToolList(origin) }, headerVersion);
  }

  if (method === "tools/call") {
    const toolName = reqParams.name;
    const args = reqParams.arguments === undefined ? {} : reqParams.arguments;
    if (typeof toolName !== "string" || !record(args)) {
      return rpcError(id, -32602, "Invalid params: expected tool name and object arguments", headerVersion);
    }

    if (toolName === freeNames[0]) {
      if (!matches(quickInputTriageSchema, args)) {
        const errObj = { error: "invalid_input", hint: "Required: { text: string (1..2048), expectedPayTo?: 0x40hex }" };
        return rpcResult(id, { isError: true, content: [{ type: "text", text: JSON.stringify(errObj) }], structuredContent: errObj }, headerVersion);
      }
      const out = runQuickInputTriage(args, origin);
      return rpcResult(id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out }, headerVersion);
    }

    if (toolName === freeNames[1]) {
      if (!matches(quickX402QuoteCheckSchema, args)) {
        const errObj = { error: "invalid_input", hint: "Optional: { challengeJson?: string (<=12000) }" };
        return rpcResult(id, { isError: true, content: [{ type: "text", text: JSON.stringify(errObj) }], structuredContent: errObj }, headerVersion);
      }
      const out = runQuickX402QuoteCheck(args, origin, config?.payTo);
      return rpcResult(id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out }, headerVersion);
    }

    const ep = byName.get(toolName);
    if (!ep) {
      return rpcError(id, -32602, "Unknown tool", headerVersion);
    }
    if (!config) {
      const errObj = { error: "sales_closed", brand: BRAND, notice: NOTICE };
      return rpcResult(id, { isError: true, content: [{ type: "text", text: JSON.stringify(errObj) }], structuredContent: errObj }, headerVersion);
    }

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
      if (selectFacilitator(config, sql) === "payai") checkBudget(sql, config.budget);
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
        const product = { ...outcome.product, ...noticeFields };
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(product) }],
          structuredContent: product,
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

  return rpcError(id, -32601, "Method not found", headerVersion);
}
