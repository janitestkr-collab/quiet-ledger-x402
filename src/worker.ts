import { DurableObject } from "cloudflare:workers";
import { endpoints, type Endpoint } from "./endpoints/index.ts";
import { admit, cdpMonthlyUsage, Closed, initBudget, RateLimited, salesConfig, usage, type Env } from "./guards.ts";
import { prepare } from "./product.ts";
import { InvalidProductInput } from "./endpoints/fields.ts";
import { baseHeaders, catalog, json, openApi } from "./protocol.ts";
import {
  agentCard,
  DEFAULT_MCP_REGISTRY_AUTH,
  iconSvg,
  landingHtml,
  llmsFullText,
  llmsText,
  mcpManifest,
  mcpServerCard,
  prefersHtml,
  robotsText,
  rootJson,
  serverJson
} from "./discovery.ts";
import { handleMcpRequest, isPaidMcpCall, readMcpJsonBody } from "./mcp.ts";
import { handleA2aRequest } from "./a2a.ts";
import { record } from "./schema.ts";
import { initTelemetry, loadHashKey } from "./telemetry.ts";
import { FreeTierCache, selectFacilitator, sell } from "./x402.ts";

class InputError extends Error {}

function textResponse(body: string, contentType: string, extra: Record<string, string> = {}) {
  return new Response(body, {
    status: 200,
    headers: { ...baseHeaders(extra), "content-type": contentType }
  });
}

function optionalConfig(env: Env) {
  try { return salesConfig(env); } catch { return undefined; }
}

async function inputFor(request: Request, e: Endpoint, url: URL) {
  if (e.method === "GET") {
    const fields = Object.fromEntries(url.searchParams);
    if (Object.keys(fields).length !== [...url.searchParams].length) throw new InputError("duplicate_query");
    return fields;
  }
  if (url.search || request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new InputError("expected_json_body");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new InputError("expected_json_body");
  let size = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16_384) {
        await reader.cancel();
        throw new InputError("input_too_large");
      }
      text += decoder.decode(value, { stream: true });
    }
    const data: unknown = JSON.parse(text + decoder.decode());
    if (record(data)) return data;
  } catch (e) { if (e instanceof InputError) throw e; }
  throw new InputError("invalid_json");
}

// Serve static discovery, icons, auth proofs, samples, and 404/405 responses outside the Durable Object
// so crawlers and registry health checks consume 0 DO requests and 0 SQLite writes.
async function handleStatic(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (request.method === "OPTIONS") {
    return json(200, { methods: ["GET", "POST", "OPTIONS"] });
  }
  if (url.pathname === "/") {
    const cfg = optionalConfig(env);
    const displayOrigin = cfg?.origin ?? url.origin;
    if (request.method === "POST") {
      if (cfg && url.origin !== cfg.origin) return json(421, { error: "incorrect_origin" });
      return await handleA2aRequest(request, displayOrigin, cfg?.payTo);
    }
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET, POST, OPTIONS" });
    if (prefersHtml(request.headers.get("accept"))) {
      return textResponse(landingHtml(endpoints, displayOrigin, cfg?.payTo), "text/html; charset=utf-8", {
        vary: "accept",
        "referrer-policy": "no-referrer",
        "x-frame-options": "DENY",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      });
    }
    return json(200, rootJson(endpoints, displayOrigin, cfg?.payTo), { vary: "accept" });
  }
  if (url.pathname === "/a2a") {
    if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { allow: "POST, OPTIONS" });
    const cfg = optionalConfig(env);
    if (cfg && url.origin !== cfg.origin) return json(421, { error: "incorrect_origin" });
    return await handleA2aRequest(request, cfg?.origin ?? url.origin, cfg?.payTo);
  }
  if (url.pathname === "/robots.txt") {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    return textResponse(robotsText(), "text/plain; charset=utf-8");
  }
  if (url.pathname === "/llms.txt") {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    const cfg = optionalConfig(env);
    return textResponse(llmsText(endpoints, cfg?.origin ?? url.origin, cfg?.payTo), "text/plain; charset=utf-8");
  }
  if (url.pathname === "/llms-full.txt") {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    const cfg = optionalConfig(env);
    return textResponse(llmsFullText(endpoints, cfg?.origin ?? url.origin, cfg?.payTo), "text/plain; charset=utf-8");
  }
  if (url.pathname === "/icon.svg") {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    return textResponse(iconSvg(), "image/svg+xml; charset=utf-8", { "cache-control": "public, max-age=86400" });
  }
  if (url.pathname === "/favicon.ico") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json(405, { error: "method_not_allowed" }, { allow: "GET, HEAD" });
    }
    return new Response(request.method === "HEAD" ? null : iconSvg(), {
      status: 200,
      headers: { ...baseHeaders({ "cache-control": "public, max-age=86400" }), "content-type": "image/svg+xml; charset=utf-8" }
    });
  }
  if (url.pathname === "/.well-known/mcp-registry-auth") {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    const proof = (env.MCP_REGISTRY_AUTH?.trim() || DEFAULT_MCP_REGISTRY_AUTH) + "\n";
    return textResponse(proof, "text/plain; charset=utf-8", { "cache-control": "public, max-age=300" });
  }
  if (url.pathname === "/.well-known/mcp.json") {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    const cfg = optionalConfig(env);
    return json(200, mcpManifest(endpoints, cfg?.origin ?? url.origin, cfg?.payTo), { "cache-control": "public, max-age=300" });
  }
  if (url.pathname === "/.well-known/mcp/server-card.json") {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    const cfg = optionalConfig(env);
    return json(200, mcpServerCard(endpoints, cfg?.origin ?? url.origin, cfg?.payTo), { "cache-control": "public, max-age=300" });
  }
  if (url.pathname === "/server.json") {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    const cfg = optionalConfig(env);
    return json(200, serverJson(endpoints, cfg?.origin ?? url.origin, cfg?.payTo), { "cache-control": "public, max-age=300" });
  }
  if (url.pathname === "/v1/sample") {
    if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { allow: "POST" });
    const demo = endpoints[0];
    return json(200, await prepare(demo, demo.exampleInput));
  }
  if (url.pathname === "/mcp" && request.method !== "POST") {
    return json(405, { error: "method_not_allowed" }, { allow: "POST, OPTIONS" });
  }

  const isAgentCard = ["/.well-known/agent.json", "/.well-known/agent-card.json"].includes(url.pathname);
  const isCatalog = ["/.well-known/x402", "/.well-known/x402.json", "/catalog", "/openapi.json"].includes(url.pathname);
  if (isAgentCard || isCatalog) {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    let config;
    try { config = salesConfig(env); } catch (e) {
      return json(503, { error: e instanceof Closed ? e.message : "service_unavailable" });
    }
    if (url.origin !== config.origin) return json(421, { error: "incorrect_origin" });
    if (isAgentCard) return json(200, agentCard(endpoints, config.origin, config.payTo));
    if (url.pathname === "/openapi.json") return openApi(endpoints, config.origin);
    return json(200, catalog(endpoints, config.origin, config.payTo));
  }

  // Reject unknown paths and wrong HTTP methods on known DO paths without touching DO SQLite.
  if (url.pathname === "/health") {
    if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { allow: "GET" });
    return null;
  }
  if (url.pathname === "/mcp") return null;
  const endpoint = endpoints.find(e => e.path === url.pathname);
  if (!endpoint) return json(404, { error: "not_found" });
  if (request.method !== endpoint.method) return json(405, { error: "method_not_allowed" }, { allow: endpoint.method });
  return null;
}

export class SalesLedger extends DurableObject<Env> {
  private hashKey: Promise<CryptoKey>;
  private readonly freeTier = new FreeTierCache();
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    initBudget(ctx.storage.sql);
    initTelemetry(ctx.storage.sql);
    this.hashKey = loadHashKey(ctx.storage.sql);
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/health" && request.method === "GET") {
        admit(this.ctx.storage.sql, this.env, "paid");
        let sales = "closed";
        let facilitator: Record<string, unknown> | undefined;
        try {
          const cfg = salesConfig(this.env);
          sales = "free-only";
          const cdpUsage = cdpMonthlyUsage(this.ctx.storage.sql);
          facilitator = {
            mode: cfg.facilitator.mode,
            active: selectFacilitator(cfg, this.ctx.storage.sql),
            cdpConfigured: cfg.facilitator.cdpConfigured,
            cdpMonth: cdpUsage.month,
            cdpMonthlyAttempts: cdpUsage.attempts,
            cdpMonthlyCap: cfg.facilitator.cdpMonthlyCap
          };
        } catch { /* closed is a valid operator setting */ }
        return json(200, {
          status: "ok",
          sales,
          budget: usage(this.ctx.storage.sql),
          ...(facilitator ? { facilitator } : {})
        });
      }
      if (url.pathname === "/mcp" && request.method === "POST") {
        const body = await readMcpJsonBody(request);
        const bucket = isPaidMcpCall(body) ? "paid" : "free";
        admit(this.ctx.storage.sql, this.env, bucket);
        const cfg = optionalConfig(this.env);
        if (cfg && url.origin !== cfg.origin) return json(421, { error: "incorrect_origin" });
        return await handleMcpRequest({
          request,
          body,
          origin: cfg?.origin ?? url.origin,
          config: cfg,
          storage: this.ctx.storage,
          key: await this.hashKey,
          freeTier: this.freeTier
        });
      }

      admit(this.ctx.storage.sql, this.env, "paid");
      const endpoint = endpoints.find(e => e.path === url.pathname);
      if (!endpoint) return json(404, { error: "not_found" });
      if (request.method !== endpoint.method) return json(405, { error: "method_not_allowed" }, { allow: endpoint.method });
      const config = salesConfig(this.env);
      if (url.origin !== config.origin) return json(421, { error: "incorrect_origin" });
      return await sell(request, endpoint, config, this.ctx.storage, await this.hashKey, this.freeTier,
        () => inputFor(request, endpoint, url));
    } catch (e) {
      if (e instanceof InputError || e instanceof InvalidProductInput) return json(400, { error: e.message });
      if (e instanceof RateLimited) return json(429, { error: e.message });
      return json(503, { error: e instanceof Closed ? e.message : "service_unavailable" });
    }
  }
}

export default {
  async fetch(request: Request, env: Env) {
    try {
      const url = new URL(request.url);
      const staticRes = await handleStatic(request, env, url);
      if (staticRes) return staticRes;
      return await env.LEDGER.getByName("base-usdc-free-ledger-v1").fetch(request);
    } catch {
      return json(503, { error: "ledger_unavailable" });
    }
  }
} satisfies ExportedHandler<Env>;
