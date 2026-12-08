import type { Endpoint } from "./endpoints/index.ts";
import { object, type Schema } from "./schema.ts";

export const BRAND = "Quiet Ledger";
export const NOTICE = "AS-IS digital data, provided without warranty.";
export const BASE_BUILDER_CODE = "bc_6pdsvjzd";
export const BASE = "eip155:8453";
export const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const PAYAI = "https://facilitator.payai.network";
export const address = /^0x[0-9a-fA-F]{40}$/;
export const hash32 = /^0x[0-9a-fA-F]{64}$/;
export const noticeFields = { brand: BRAND, notice: NOTICE };
export const seconds = 300;

export function encode(value: unknown) {
  return btoa(Array.from(new TextEncoder().encode(JSON.stringify(value)), c => String.fromCharCode(c)).join(""));
}

export function baseHeaders(extra: Record<string, string> = {}) {
  return {
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, accept, payment-signature, mcp-protocol-version, mcp-session-id",
    "access-control-expose-headers": "payment-required, payment-response, mcp-protocol-version, x-service-brand, x-service-notice",
    "x-service-brand": BRAND,
    "x-service-notice": NOTICE,
    ...extra
  };
}

function jsonResponse(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}) {
  return Response.json(body, { status, headers: baseHeaders(extra) });
}

export function json(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}) {
  return jsonResponse(status, { ...body, ...noticeFields }, extra);
}

export function rawJson(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}) {
  return jsonResponse(status, body, extra);
}

export function terms(e: Endpoint, payTo: string) {
  return {
    scheme: "exact",
    network: BASE,
    asset: USDC,
    amount: e.priceMicro,
    payTo,
    maxTimeoutSeconds: seconds,
    extra: { name: "USD Coin", version: "2", assetTransferMethod: "eip3009" }
  };
}

export function resource(e: Endpoint, origin: string) {
  const tags = (e.tags ?? ["x402", "base-usdc"])
    .filter(t => /^[\x20-\x7e]{1,32}$/.test(t))
    .slice(0, 5);
  return {
    url: origin + e.path,
    mimeType: "application/json",
    serviceName: BRAND,
    name: `${BRAND} — ${e.name}`,
    iconUrl: origin + "/icon.svg",
    tags,
    description: `${BRAND} — ${e.name}. ${e.description} ${NOTICE}`
  };
}

export function mcpResource(e: Endpoint, origin: string) {
  const tags = (e.tags ?? ["x402", "base-usdc", "mcp"])
    .filter(t => /^[\x20-\x7e]{1,32}$/.test(t))
    .slice(0, 5);
  return {
    url: origin + "/mcp",
    mimeType: "application/json",
    serviceName: BRAND,
    name: `${BRAND} — ${e.name}`,
    iconUrl: origin + "/icon.svg",
    tags,
    description: `${BRAND} — ${e.name}. ${e.description} ${NOTICE}`
  };
}

function literal(value: string): Schema { return { type: "string", const: value }; }

export function productSchema(e: Endpoint) {
  return object({
    data: e.output,
    brand: literal(BRAND),
    notice: literal(NOTICE),
    provenance: object({
      source: { type: "string" },
      fetched_at: { type: "string" },
      block_or_version: { type: "string" },
      sha256: { type: "string", minLength: 64, maxLength: 64 }
    })
  });
}

export function bazaar(e: Endpoint) {
  const field = e.method === "GET" ? "queryParams" : "body";
  const bodyType = e.method === "POST" ? { bodyType: "json" } : {};
  const inputProps: Record<string, Schema> = { type: literal("http"), method: literal(e.method), [field]: e.input };
  if (e.method === "POST") inputProps.bodyType = literal("json");
  const provenance = { source: e.source, fetched_at: "2026-01-01T00:00:00.000Z", block_or_version: e.version, sha256: e.exampleSha256 };
  const example = { data: e.exampleOutput, provenance, ...noticeFields };
  const output = productSchema(e);
  return {
    info: {
      input: { type: "http", method: e.method, ...bodyType, [field]: e.exampleInput },
      output: { type: "json", example }
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      ...object({ input: object(inputProps), output: object({ type: literal("json"), example: output }) })
    }
  };
}

export function bazaarMcp(e: Endpoint, toolName: string) {
  const provenance = { source: e.source, fetched_at: "2026-01-01T00:00:00.000Z", block_or_version: e.version, sha256: e.exampleSha256 };
  const example = { data: e.exampleOutput, provenance, ...noticeFields };
  const output = productSchema(e);
  return {
    info: {
      input: {
        type: "mcp",
        toolName,
        transport: "streamable-http",
        inputSchema: e.input,
        example: e.exampleInput
      },
      output: { type: "json", example }
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        input: {
          type: "object",
          properties: {
            type: { type: "string", const: "mcp" },
            toolName: { type: "string", const: toolName },
            transport: { type: "string", const: "streamable-http" },
            inputSchema: { type: "object" },
            example: e.input
          },
          required: ["type", "toolName", "transport", "inputSchema", "example"],
          additionalProperties: false
        },
        output: object({ type: literal("json"), example: output })
      },
      required: ["input", "output"],
      additionalProperties: false
    }
  };
}

export function openApi(entries: Endpoint[], origin: string) {
  const paths = Object.fromEntries(entries.map(e => {
    const schema = e.input;
    const input = e.method === "POST"
      ? { requestBody: { required: true, content: { "application/json": { schema, example: e.exampleInput } } } }
      : {
        parameters: schema.type === "object"
          ? Object.entries(schema.properties).map(([name, field]) => ({
            in: "query",
            name,
            schema: field,
            required: schema.required.includes(name),
            ...(Object.hasOwn(e.exampleInput, name) && e.exampleInput[name] !== "" ? { example: e.exampleInput[name] } : {})
          }))
          : []
      };
    return [e.path, {
      [e.method.toLowerCase()]: {
        operationId: e.path.slice(1).replace(/[^a-z0-9]+/g, "_"),
        summary: e.name,
        description: e.description,
        tags: (e.tags ?? ["x402", "base-usdc"]).filter(t => /^[\x20-\x7e]{1,32}$/.test(t)).slice(0, 5),
        security: [],
        ...input,
        "x-payment-info": {
          protocols: [{ x402: {} }],
          price: { mode: "fixed", currency: "USD", amount: String(Number(e.priceMicro) / 1_000_000) }
        },
        responses: {
          "200": { description: "Settled Base USDC payment.", content: { "application/json": { schema: productSchema(e) } } },
          "402": {
            description: "Read PAYMENT-REQUIRED, then retry with PAYMENT-SIGNATURE.",
            headers: { "PAYMENT-REQUIRED": { schema: { type: "string" }, description: "Base64-encoded x402 v2 challenge." } }
          }
        }
      }
    }];
  }));
  return jsonResponse(200, {
    openapi: "3.1.0",
    info: { title: BRAND, version: "1.3.1", description: NOTICE },
    servers: [{ url: origin }],
    paths
  });
}

export function catalog(entries: Endpoint[], origin: string, payTo: string) {
  return {
    spec: "agent402-service-manifest/1",
    version: 1,
    resources: entries.map(e => origin + e.path),
    resourceCount: entries.length,
    x402Version: 2,
    name: BRAND,
    description: NOTICE,
    homepage: origin,
    iconUrl: origin + "/icon.svg",
    primaryResource: origin + entries[0].path,
    mcpEndpoint: origin + "/mcp",
    mcp: {
      transport: "streamable-http",
      url: origin + "/mcp",
      manifest: origin + "/.well-known/mcp.json"
    },
    baseBuilderCode: BASE_BUILDER_CODE,
    payment: { x402: { primaryNetwork: BASE, asset: "USDC", payTo } },
    items: entries.map(e => {
      const res = resource(e, origin);
      return {
        resource: res.url,
        type: "http",
        x402Version: 2,
        serviceName: e.name,
        iconUrl: res.iconUrl,
        tags: res.tags,
        description: res.description,
        method: e.method,
        mimeType: "application/json",
        accepts: [terms(e, payTo)],
        extensions: { bazaar: bazaar(e) }
      };
    })
  };
}
