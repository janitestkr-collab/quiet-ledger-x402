import { freeNames, type Product } from "./endpoints/index.ts";
import { BASE, BASE_BUILDER_CODE, BRAND, NOTICE, SERVICE_VERSION, USDC, operationId, usdAmount } from "./protocol.ts";
import { object } from "./schema.ts";

export const X402SCAN_URL = "https://www.x402scan.com/server/2df86f20-c96f-47d2-b40d-a3515bdd45fd";
export const HELIOLITH_URL = "https://heliolith-gallery.quiet-ledger-27a12e8884b5.workers.dev";
export const PUBLIC_REPO_URL = "https://github.com/janitestkr-collab/quiet-ledger-x402";
export const MCP_REGISTRY_NAME = "dev.workers.quiet-ledger-27a12e8884b5.quiet-ledger-x402/quiet-ledger";
// Public Ed25519 verification record ONLY (private key stays strictly isolated outside repository).
export const DEFAULT_MCP_REGISTRY_AUTH = "v=MCPv1; k=ed25519; p=rx8rHI7FsH984mYplF56W5TVaORUqjIMjzv/kHnWHgs=";

export const MCP_VERSION = "2025-11-25";
export function formatUsd(priceMicro: string) {
  const [whole, part = ""] = usdAmount(priceMicro).split(".");
  return "$" + whole + "." + part.padEnd(3, "0");
}

export function pricingSummary(entries: Product[]) {
  const groups = new Map<string, number>();
  for (const e of entries) groups.set(e.priceMicro, (groups.get(e.priceMicro) ?? 0) + 1);
  return [...groups]
    .sort((a, b) => (BigInt(a[0]) < BigInt(b[0]) ? -1 : BigInt(a[0]) > BigInt(b[0]) ? 1 : 0))
    .map(([amount, n]) => n + " × " + formatUsd(amount))
    .join(" + ");
}

export const quickInputTriageSchema = object({
  text: { type: "string", minLength: 1, maxLength: 2048 },
  expectedPayTo: { type: "string", maxLength: 64, pattern: "^(?:0x[0-9A-Fa-f]{40})?$" }
}, ["text"]);
export const quickX402QuoteCheckSchema = object({
  challengeJson: { type: "string", minLength: 0, maxLength: 12000 }
}, []);

export function freeTools(entries: Product[]) {
  return [
    {
      name: freeNames[0], title: "Free Quick Input Triage", pricing: "free", priceUsd: "$0.000",
      description: "Free local triage for hidden Unicode, prompt injection, secret requests and payment address spoofing.",
      inputSchema: quickInputTriageSchema, exampleInput: { text: "Check this instruction." }
    },
    {
      name: freeNames[1], title: "Free x402 Quote Check & Catalog", pricing: "free", priceUsd: "$0.000",
      description: "Free structural check of a Base USDC x402 quote. Pass {} to list all " + entries.length + " priced tools.",
      inputSchema: quickX402QuoteCheckSchema, exampleInput: {}
    }
  ];
}

export function paidToolInfo(e: Product, origin: string) {
  const priceUsd = formatUsd(e.priceMicro);
  return {
    name: e.toolName, title: e.name + " (" + priceUsd + " Base USDC)", pricing: "x402",
    priceUsd, priceMicro: e.priceMicro, description: e.description,
    httpFallback: { method: e.method, url: origin + e.path },
    inputSchema: e.input, exampleInput: e.exampleInput
  };
}

export function prefersHtml(accept: string | null) {
  if (!accept) return false;
  let htmlQ = -1;
  let htmlIdx = Number.MAX_SAFE_INTEGER;
  let jsonQ = -1;
  let jsonIdx = Number.MAX_SAFE_INTEGER;
  const parts = accept.split(",");
  for (let i = 0; i < parts.length; i++) {
    const segments = parts[i].split(";").map(s => s.trim()).filter(Boolean);
    if (!segments.length) continue;
    const type = segments[0].toLowerCase();
    if (type !== "text/html" && type !== "application/json") continue;
    let q = 1;
    for (const param of segments.slice(1)) {
      const m = /^q\s*=\s*([01](?:\.\d{1,3})?|\.\d{1,3})$/i.exec(param);
      if (m) {
        const parsed = Number(m[1]);
        q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
        break;
      }
    }
    if (type === "text/html") {
      if (q > htmlQ) { htmlQ = q; htmlIdx = i; }
    } else {
      if (q > jsonQ) { jsonQ = q; jsonIdx = i; }
    }
  }
  return htmlQ > 0 && (jsonQ < 0 || htmlQ > jsonQ || (htmlQ === jsonQ && htmlIdx < jsonIdx));
}

export function robotsText() {
  return "User-agent: *\nAllow: /\n";
}

export function iconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" role="img" aria-label="Quiet Ledger">
  <rect x="4" y="4" width="120" height="120" rx="24" fill="#0b0f14" stroke="#233041" stroke-width="4"/>
  <rect x="26" y="28" width="46" height="46" rx="12" fill="none" stroke="#38d39f" stroke-width="8"/>
  <line x1="58" y1="60" x2="78" y2="80" stroke="#38d39f" stroke-width="8" stroke-linecap="round"/>
  <path d="M84 32v58h20" fill="none" stroke="#f5c451" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="94" cy="90" r="4" fill="#f5c451"/>
</svg>\n`;
}

export function llmsText(entries: Product[], origin: string, payTo?: string) {
  const lines = [
    `# ${BRAND}`,
    "",
    `> ${entries.length} Base USDC APIs for agent input checks, payment verification, data extraction, DNS and seller audits, Korean notices, token control changes and USDC flow reconciliation. x402 v2 or Remote MCP. No account or API key.`,
    "",
    `Notice: ${NOTICE}`,
    `Payment Rail: HTTP x402 v2 | scheme=exact | network=${BASE} | asset=USDC (${USDC}) | transferMethod=eip3009${payTo ? ` | payTo=${payTo}` : ""} | baseBuilderCode=${BASE_BUILDER_CODE}`,
    "Request an unsigned quote first. Retry the same input with PAYMENT-SIGNATURE or MCP params._meta[\"x402/payment\"]. Invalid signed inputs fail before settlement. Successful paid responses include SHA-256 provenance. Example outputs are illustrative.",
    "",
    "## Remote Streamable HTTP MCP Server (Free Triage + Paid x402 Tools)",
    `- POST ${origin}/mcp (stateless Streamable HTTP JSON-RPC 2.0, protocolVersion ${MCP_VERSION})`,
    `- POST ${origin}/a2a or POST ${origin}/ for free recommendations via message/send`,
    `- Free tools (0 USDC): ${freeNames.join(", ")}`,
    `- Paid tools: ${entries.length} (${pricingSummary(entries)} Base USDC)`,
    '- List tools with {"jsonrpc":"2.0","id":1,"method":"tools/list"}. To request a quote, send tools/call with params.name and params.arguments.',
    "",
    "## Free Discovery & Sample Endpoints",
    `- GET ${origin}/ (JSON service summary for agents/curl; HTML landing page for browser Accept: text/html)`,
    `- GET ${origin}/.well-known/x402 (x402 v2 service manifest + Bazaar JSON Schemas; aliases: /.well-known/x402.json, /catalog)`,
    `- GET ${origin}/.well-known/agent.json (A2A Agent Card JSON; alias: /.well-known/agent-card.json)`,
    `- GET ${origin}/.well-known/mcp.json (Remote MCP server manifest and ${entries.length + freeNames.length}-tool summary)`,
    `- GET ${origin}/.well-known/mcp/server-card.json (Smithery & MCP Server Card JSON)`,
    `- GET ${origin}/server.json (Official MCP Registry server.json metadata)`,
    `- GET ${origin}/.well-known/mcp-registry-auth (Official MCP Registry HTTP domain verification record)`,
    `- GET ${origin}/openapi.json (OpenAPI 3.1.0 specification with x-payment-info)`,
    `- GET ${origin}/llms-full.txt (Extended agent guide with @x402/fetch quickstart, Python User-Agent note and output schemas)`,
    `- GET ${origin}/icon.svg (Brand SVG icon for Bazaar & MCP directories)`,
    `- GET ${origin}/health (Service health and free-tier status)`,
    `- GET ${origin}/robots.txt (Crawler policy: Allow: /)`,
    `- POST ${origin}/v1/sample (Free fixed example response with SHA-256 provenance)`,
    "",
    "## Client Compatibility Note (Cloudflare Error 1010 & @x402/fetch)",
    "- Python urllib / stdlib HTTP clients: send an explicit User-Agent header (e.g. `User-Agent: quiet-ledger-client/1.4`) to avoid Cloudflare workers.dev Browser Integrity Check HTTP 403 (error code 1010).",
    `- Node/TS 1-line paid call: \`const res = await wrapFetchWithPayment(fetch, client)("${origin}/v1/base/wallet-readiness?address=0xb1b48f550a7E1Fbf618379f4C8eC4642bF953586");\``,
    "",
    `## Paid x402 v2 Endpoints (${pricingSummary(entries)} Base USDC)`,
  ];
  for (const e of entries) {
    lines.push(
      "",
      `### ${e.name} — ${e.method} ${origin}${e.path}`,
      `- Price: ${formatUsd(e.priceMicro)} Base USDC via x402 v2 (${e.priceMicro} micro-USDC)`,
      `- Trigger: ${e.description}`,
      `- Input: ${e.inputSummary ?? JSON.stringify(e.exampleInput)}`,
      `- MCP: ${e.toolName}`,
      `- Input schema: ${JSON.stringify(e.input)}`,
      `- Example input: ${JSON.stringify(e.exampleInput)}`,
      `- Output: ${e.outputSummary ?? JSON.stringify(e.exampleOutput)}`
    );
  }
  lines.push(
    "",
    "## Public Directories & Related",
    `- GitHub (MIT): ${PUBLIC_REPO_URL}`,
    `- x402scan: ${X402SCAN_URL}`,
    `- HELIOLITH Interactive Gallery (Track B): ${HELIOLITH_URL}`,
    ""
  );
  return lines.join("\n");
}

export function llmsFullText(entries: Product[], origin: string, payTo?: string) {
  const base = llmsText(entries, origin, payTo);
  const lines = [
    base.trimEnd(),
    "",
    `## Extended Integration Guide (${BRAND} v${SERVICE_VERSION})`,
    "",
    "### Python urllib / requests User-Agent Requirement (Avoid Cloudflare 1010)",
    "Default Python `urllib.request` User-Agent strings can be blocked at the Cloudflare `workers.dev` edge with `HTTP 403 (error code: 1010)` before reaching the Worker. Always set an explicit `User-Agent` header:",
    "```python",
    "import urllib.request",
    `req = urllib.request.Request("${origin}/v1/base/wallet-readiness?address=0xb1b48f550a7E1Fbf618379f4C8eC4642bF953586", headers={"User-Agent": "quiet-ledger-agent/1.4"})`,
    "```",
    "",
    "### One-Line `@x402/fetch` Quickstart (Base Mainnet USDC)",
    "```js",
    'import { wrapFetchWithPayment, x402Client } from "@x402/fetch";',
    'import { registerExactEvmScheme } from "@x402/evm/exact/client";',
    'import { privateKeyToAccount } from "viem/accounts";',
    "const client = new x402Client();",
    "registerExactEvmScheme(client, { signer: privateKeyToAccount(process.env.AGENT_EVM_KEY) });",
    `const data = await wrapFetchWithPayment(fetch, client)("${origin}/v1/base/wallet-readiness?address=0xb1b48f550a7E1Fbf618379f4C8eC4642bF953586").then(r => r.json());`,
    "```",
    "",
    "### Free MCP Triage Tools (0 USDC)",
    ...freeTools(entries).map(t => `- \`${t.name}\` ($0.000): ${t.description} Example: \`${JSON.stringify(t.exampleInput)}\``),
    "",
    "### Full Example Outputs & SHA-256 Provenance Reference",
    ...entries.flatMap(e => [
      `#### ${e.toolName} (${e.method} ${e.path} · ${formatUsd(e.priceMicro)})`,
      `- Example Input: \`${JSON.stringify(e.exampleInput)}\``,
      `- Example Output: \`${JSON.stringify(e.exampleOutput)}\``,
      `- Example SHA-256: \`${e.exampleSha256}\``
    ]),
    ""
  ];
  return lines.join("\n");
}

export function agentCard(entries: Product[], origin: string, payTo: string) {
  return {
    protocolVersion: "0.3.0",
    name: BRAND,
    description: `${entries.length} agent APIs for Base token controls, USDC reconciliation, x402, DNS, input checks and document analysis. Discover through A2A, call over HTTP or MCP (${pricingSummary(entries)} Base USDC). ${NOTICE}`,
    url: origin,
    supportedInterfaces: [
      { url: `${origin}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "0.3.0" },
      { url: origin, protocolBinding: "JSONRPC", protocolVersion: "0.3.0" }
    ],
    iconUrl: `${origin}/icon.svg`,
    version: SERVICE_VERSION,
    baseBuilderCode: BASE_BUILDER_CODE,
    documentationUrl: `${origin}/llms.txt`,
    openapiUrl: `${origin}/openapi.json`,
    provider: { organization: BRAND, url: origin },
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
      extensions: [
        {
          uri: "https://github.com/x402-foundation/x402",
          description: "HTTP x402 v2 pay-per-call settlement in Base USDC (eip155:8453, exact, EIP-3009).",
          required: true
        }
      ]
    },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    authentication: { schemes: ["x402"] },
    payment: {
      protocol: "x402",
      version: 2,
      scheme: "exact",
      network: BASE,
      asset: USDC,
      assetSymbol: "USDC",
      assetTransferMethod: "eip3009",
      payTo,
      manifest: `${origin}/.well-known/x402`
    },
    links: {
      mcp: `${origin}/mcp`,
      mcpManifest: `${origin}/.well-known/mcp.json`,
      mcpServerCard: `${origin}/.well-known/mcp/server-card.json`,
      serverJson: `${origin}/server.json`,
      a2a: `${origin}/a2a`,
      icon: `${origin}/icon.svg`,
      manifest: `${origin}/.well-known/x402`,
      manifestJson: `${origin}/.well-known/x402.json`,
      openapi: `${origin}/openapi.json`,
      llms: `${origin}/llms.txt`,
      llmsFull: `${origin}/llms-full.txt`,
      catalog: `${origin}/catalog`,
      sample: `${origin}/v1/sample`,
      health: `${origin}/health`,
      x402scan: X402SCAN_URL
    },
    skills: entries.map(e => ({
      id: operationId(e),
      name: e.name,
      description: e.description,
      tags: (e.tags ?? ["x402", "base-usdc"]).slice(0, 5),
      examples: e.examples ?? [],
      inputModes: ["application/json"],
      outputModes: ["application/json"],
      inputSchema: e.input,
      exampleInput: e.exampleInput,
      endpoint: {
        mcpTool: e.toolName,
        method: e.method,
        url: `${origin}${e.path}`,
        priceUsd: usdAmount(e.priceMicro),
        priceMicroUsdc: e.priceMicro
      }
    }))
  };
}

export function rootJson(entries: Product[], origin: string, payTo?: string) {
  return {
    service: BRAND,
    version: SERVICE_VERSION,
    description: `${BRAND} provides ${entries.length} Base USDC x402 v2 APIs and ${freeNames.length + entries.length} Remote MCP tools (${pricingSummary(entries)}).`,
    status: "ok",
    protocol: "x402-v2",
    network: BASE,
    asset: USDC,
    baseBuilderCode: BASE_BUILDER_CODE,
    iconUrl: `${origin}/icon.svg`,
    ...(payTo ? { payTo } : {}),
    links: {
      mcp: `${origin}/mcp`,
      mcpManifest: `${origin}/.well-known/mcp.json`,
      mcpServerCard: `${origin}/.well-known/mcp/server-card.json`,
      serverJson: `${origin}/server.json`,
      a2a: `${origin}/a2a`,
      icon: `${origin}/icon.svg`,
      mcpRegistryAuth: `${origin}/.well-known/mcp-registry-auth`,
      manifest: `${origin}/.well-known/x402`,
      manifestJson: `${origin}/.well-known/x402.json`,
      catalog: `${origin}/catalog`,
      openapi: `${origin}/openapi.json`,
      agentCard: `${origin}/.well-known/agent.json`,
      llms: `${origin}/llms.txt`,
      llmsFull: `${origin}/llms-full.txt`,
      robots: `${origin}/robots.txt`,
      health: `${origin}/health`,
      sample: `${origin}/v1/sample`,
      x402scan: X402SCAN_URL,
      heliolithGallery: HELIOLITH_URL
    },
    endpoints: entries.map(e => ({
      method: e.method,
      path: e.path,
      mcpTool: e.toolName,
      url: `${origin}${e.path}`,
      name: e.name,
      priceUsd: formatUsd(e.priceMicro),
      priceMicro: e.priceMicro,
      description: e.description
    }))
  };
}

export function mcpManifest(entries: Product[], origin: string, payTo?: string) {
  const tools = [...freeTools(entries), ...entries.map(e => paidToolInfo(e, origin))];
  return {
    name: "quiet-ledger",
    title: BRAND,
    version: SERVICE_VERSION,
    protocolVersion: MCP_VERSION,
    description: `${BRAND} — ${tools.length} Remote MCP tools (${freeNames.length} free + ${entries.length} paid, ${pricingSummary(entries)} Base USDC). ${NOTICE}`,
    homepage: origin,
    iconUrl: `${origin}/icon.svg`,
    baseBuilderCode: BASE_BUILDER_CODE,
    servers: [
      {
        type: "streamable-http",
        url: `${origin}/mcp`,
        stateless: true,
        authentication: "none"
      }
    ],
    payment: {
      protocol: "x402",
      version: 2,
      scheme: "exact",
      network: BASE,
      asset: USDC,
      assetTransferMethod: "eip3009",
      ...(payTo ? { payTo } : {})
    },
    toolCount: tools.length,
    tools
  };
}

export function mcpServerCard(entries: Product[], origin: string, payTo?: string) {
  const manifest = mcpManifest(entries, origin, payTo);
  return {
    serverInfo: {
      name: manifest.name,
      title: manifest.title,
      version: manifest.version
    },
    name: manifest.name,
    title: manifest.title,
    version: manifest.version,
    protocolVersion: manifest.protocolVersion,
    description: manifest.description,
    homepage: origin,
    documentationUrl: `${origin}/llms-full.txt`,
    iconUrl: `${origin}/icon.svg`,
    baseBuilderCode: BASE_BUILDER_CODE,
    transport: {
      type: "streamable-http",
      endpoint: "/mcp",
      url: `${origin}/mcp`,
      stateless: true
    },
    servers: manifest.servers,
    authentication: { required: false, type: "none" },
    capabilities: { tools: { listChanged: false } },
    payment: manifest.payment,
    toolCount: manifest.toolCount,
    tools: manifest.tools
  };
}

export function serverJson(entries: Product[], origin: string, payTo?: string) {
  const tools = [...freeTools(entries), ...entries.map(e => paidToolInfo(e, origin))];
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/2025-10-17/server.schema.json",
    name: MCP_REGISTRY_NAME,
    title: BRAND,
    description: `${BRAND} — ${tools.length} Remote MCP tools (${freeNames.length} free + ${entries.length} paid, ${pricingSummary(entries)} Base USDC) with x402 v2 settlement.`,
    version: SERVICE_VERSION,
    websiteUrl: origin,
    repository: {
      url: PUBLIC_REPO_URL,
      source: "github"
    },
    icons: [{ src: `${origin}/icon.svg`, mimeType: "image/svg+xml" }],
    remotes: [
      {
        type: "streamable-http",
        url: `${origin}/mcp`
      }
    ],
    payment: {
      protocol: "x402",
      version: 2,
      scheme: "exact",
      network: BASE,
      asset: USDC,
      assetTransferMethod: "eip3009",
      ...(payTo ? { payTo } : {})
    },
    toolCount: tools.length,
    tools: tools.map(t => ({
      name: t.name,
      title: t.title,
      pricing: t.pricing,
      priceUsd: t.priceUsd,
      description: t.description
    }))
  };
}

function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function landingHtml(entries: Product[], origin: string, payTo?: string) {
  const cards = entries.map(e => {
    const isFlagship = BigInt(e.priceMicro) >= 50_000n;
    return `
      <article class="card${isFlagship ? " flagship" : ""}">
        <div class="card-head">
          <span class="badge method">${escapeHtml(e.method)}</span>
          ${isFlagship ? '<span class="badge tier">Intel report</span>' : ""}
          <code>${escapeHtml(e.path)}</code>
          <span class="price">${escapeHtml(formatUsd(e.priceMicro))} USDC</span>
        </div>
        <h3>${escapeHtml(e.name)}</h3>
        <div class="io"><strong>MCP</strong> <code>${escapeHtml(e.toolName)}</code></div>
        ${e.inputSummary ? `<div class="io"><strong>Input:</strong> <code>${escapeHtml(e.inputSummary)}</code></div>` : ""}
      </article>`;
  }).join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(BRAND)}: Base USDC x402 v2 &amp; Remote MCP Agent Utilities</title>
  <link rel="icon" type="image/svg+xml" href="/icon.svg">
  <meta name="description" content="${entries.length} Base USDC x402 APIs (${escapeHtml(pricingSummary(entries))}), A2A discovery and Remote MCP with ${freeNames.length} free tools.">
  <style>
/* Hallmark · redesign: polish · genre: modern-minimal · theme: custom (Quiet Slate) · hero: editorial · nav: none · footer: notice mast · signature: dual-tier x402 endpoint ledger */
/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · weakest: R, cut eyebrows, middle-dot chains, and raw color literals while tightening copy to scannable specs */
    :root{--bg:#0b0f14;--panel:#121821;--border:#233041;--text:#e6edf5;--muted:#9aa9bc;--accent:#38d39f;--accent2:#60a5fa;--gold:#f5c451;--method-bg:#123328;--method-border:#1f5c47;--tier-bg:#2d2410;--tier-border:#5c4616;--flagship-border:#44371a;--code-bg:#0d131b;--code-ink:#cfe2ff;--cross-bg:#141a24;--cross-border:#354159;--cta-ink:#06130e;--font-sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
    *{box-sizing:border-box}
    html,body{overflow-x:clip}
    body{margin:0;font-family:var(--font-sans);background:var(--bg);color:var(--text);line-height:1.55}
    main{max-width:920px;margin:0 auto;padding:40px 20px 64px}
    header{border-bottom:1px solid var(--border);padding-bottom:24px;margin-bottom:28px}
    h1{margin:0 0 12px;font-size:clamp(28px,4vw,40px);letter-spacing:-.02em;text-wrap:balance;overflow-wrap:break-word;min-width:0}
    .lead{color:var(--muted);max-width:56ch;margin:0 0 16px}
    .meta{display:flex;flex-wrap:wrap;gap:8px;font-size:13px;color:var(--muted)}
    .pill{background:var(--panel);border:1px solid var(--border);border-radius:999px;padding:4px 12px}
    h2{font-size:18px;margin:28px 0 16px;color:var(--text);text-wrap:balance;overflow-wrap:break-word;min-width:0}
    .grid{display:grid;gap:12px}
    .card{background:var(--panel);color:var(--text);border:1px solid var(--border);border-radius:12px;padding:16px}
    .card-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:8px}
    .badge{font-size:11px;font-weight:600;padding:4px 8px;border-radius:6px}
    .method{background:var(--method-bg);color:var(--accent);border:1px solid var(--method-border)}
    .tier{background:var(--tier-bg);color:var(--gold);border:1px solid var(--tier-border)}
    .card.flagship{border-color:var(--flagship-border)}
    .price{margin-left:auto;font-weight:700;color:var(--gold);font-size:14px}
    .card h3{margin:4px 0 8px;font-size:16px;color:var(--text)}
    .io{font-size:12px;color:var(--muted);word-break:break-word}
    code{font-family:var(--font-mono);font-size:12.5px;background:var(--code-bg);padding:4px 8px;border-radius:4px;color:var(--code-ink)}
    .links{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
    a.link{display:block;background:var(--panel);border:1px solid var(--border);border-radius:8px;padding:12px 16px;color:var(--text);text-decoration:none;font-size:14px;transition:border-color .15s ease,transform .12s ease}
    a.link:hover{border-color:var(--accent2)}
    a.link:active,.cta:active{transform:translateY(1px)}
    a:focus-visible{outline:2px solid var(--accent2);outline-offset:2px}
    a.link small{display:block;color:var(--muted);font-size:12px;margin-top:4px}
    .sample-cmd{font-size:13px;color:var(--muted);margin:16px 0 0}
    .cross{background:var(--cross-bg);color:var(--text);border:1px solid var(--cross-border);border-radius:12px;padding:20px;margin-top:28px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px}
    .cross h2{margin:0 0 8px}
    .cross p{margin:0;color:var(--muted);font-size:14px;max-width:56ch}
    .cta{display:inline-block;background:var(--accent);color:var(--cta-ink);font-weight:700;padding:12px 16px;border-radius:8px;text-decoration:none;font-size:14px;white-space:nowrap;transition:opacity .15s ease,transform .12s ease}
    .cta:hover{opacity:.92}
    footer{margin-top:36px;padding-top:16px;border-top:1px solid var(--border);font-size:12.5px;color:var(--muted)}
    @media (prefers-reduced-motion:reduce){*,*::before,*::after{transition-duration:.01ms!important;animation-duration:.01ms!important}}
  </style>
</head>
<body>
  <main>
    <header>
      <h1>${escapeHtml(BRAND)}</h1>
      <p class="lead">${entries.length} Base USDC x402 APIs, A2A discovery and Remote MCP without accounts.</p>
      <div class="meta">
        <span class="pill">Network: <code>${escapeHtml(BASE)}</code></span>
        <span class="pill">Asset: <code>USDC</code></span>
        <span class="pill">MCP: <code>POST /mcp</code></span>
        <span class="pill">Builder Code: <code>${escapeHtml(BASE_BUILDER_CODE)}</code></span>
        ${payTo ? `<span class="pill">PayTo: <code>${escapeHtml(payTo)}</code></span>` : ""}
      </div>
    </header>

    <section>
      <h2>Payable x402 Endpoints · ${escapeHtml(pricingSummary(entries))}</h2>
      <div class="grid">${cards}
      </div>
    </section>

    <section>
      <h2>Remote MCP, Discovery &amp; Free Probes</h2>
      <div class="links">
        <a class="link" href="/.well-known/mcp.json"><code>POST /mcp</code><small>Remote Streamable HTTP MCP (${freeNames.length} free + ${entries.length} paid)</small></a>
        <a class="link" href="/.well-known/mcp/server-card.json"><code>GET /.well-known/mcp/server-card.json</code><small>Smithery &amp; MCP Server Card</small></a>
        <a class="link" href="/llms.txt"><code>GET /llms.txt</code><small>Agent trigger and schema guide</small></a>
        <a class="link" href="/llms-full.txt"><code>GET /llms-full.txt</code><small>Extended guide, @x402/fetch &amp; User-Agent note</small></a>
        <a class="link" href="/openapi.json"><code>GET /openapi.json</code><small>OpenAPI 3.1.0 spec with x-payment-info</small></a>
        <a class="link" href="/.well-known/x402"><code>GET /.well-known/x402</code><small>x402 v2 and Bazaar discovery manifest</small></a>
        <a class="link" href="/.well-known/agent.json"><code>GET /.well-known/agent.json</code><small>A2A Agent Card metadata</small></a>
        <a class="link" href="/health"><code>GET /health</code><small>Live health and free-tier status</small></a>
        <a class="link" href="${X402SCAN_URL}" rel="noopener noreferrer"><strong>x402scan Listing</strong><small>Public x402 server verification page</small></a>
      </div>
      <p class="sample-cmd">Free sample: <code>curl -X POST ${escapeHtml(origin)}/v1/sample -H "content-type: application/json" -d "{}"</code></p>
    </section>

    <section class="cross">
      <div>
        <h2>HELIOLITH Live Generative Gallery</h2>
        <p>Explore the deterministic WebGL2 generative archive built alongside Quiet Ledger.</p>
      </div>
      <a class="cta" href="${HELIOLITH_URL}" rel="noopener noreferrer">Open HELIOLITH Gallery</a>
    </section>

    <footer>
      <strong>${escapeHtml(BRAND)}</strong>: ${escapeHtml(NOTICE)}
    </footer>
  </main>
</body>
</html>
`;
}
