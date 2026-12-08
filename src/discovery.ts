import type { Endpoint } from "./endpoints/index.ts";
import { BASE, BASE_BUILDER_CODE, BRAND, NOTICE, USDC } from "./protocol.ts";

export const X402SCAN_URL = "https://www.x402scan.com/server/2df86f20-c96f-47d2-b40d-a3515bdd45fd";
export const HELIOLITH_URL = "https://heliolith-gallery.quiet-ledger-27a12e8884b5.workers.dev";
// Public Ed25519 verification record ONLY (private key stays strictly isolated outside repository).
export const DEFAULT_MCP_REGISTRY_AUTH = "v=MCPv1; k=ed25519; p=rx8rHI7FsH984mYplF56W5TVaORUqjIMjzv/kHnWHgs=";

export function formatUsd(priceMicro: string) {
  const n = BigInt(priceMicro);
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, "0");
  const trimmed = frac.replace(/0+$/, "");
  const padded = trimmed.length < 3 ? trimmed.padEnd(3, "0") : trimmed;
  return `$${whole}.${padded}`;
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

export function llmsText(entries: Endpoint[], origin: string, payTo?: string) {
  const lines = [
    `# ${BRAND}`,
    "",
    `> Deterministic security-guard, x402 pre-sign audit, table/deadline extraction, live Base USDC wallet/settlement verification, live DNS/SPF/DMARC/DKIM audit, plus one-stop $0.05 composite intelligence APIs (x402 seller due diligence & Korean public notice/HWPX intelligence) for autonomous AI agents. Dual-tier Base USDC pricing ($0.005 core utilities / $0.050 composite intelligence reports) via HTTP x402 v2 or Remote Streamable HTTP MCP (/mcp) with zero account or API key.`,
    "",
    `Notice: ${NOTICE}`,
    `Payment Rail: HTTP x402 v2 | scheme=exact | network=${BASE} | asset=USDC (${USDC}) | transferMethod=eip3009${payTo ? ` | payTo=${payTo}` : ""} | baseBuilderCode=${BASE_BUILDER_CODE}`,
    "Safety Guarantee: Invalid JSON, schema-failing, or reserved/internal domain inputs return HTTP 400 before settlement and are never billed. All 200 responses include deterministic SHA-256 provenance.",
    "",
    "## Remote Streamable HTTP MCP Server (Free Triage + Paid x402 Tools)",
    "- POST " + origin + "/mcp (Stateless MCP Streamable HTTP JSON-RPC 2.0; protocolVersion 2025-11-25)",
    "- POST " + origin + "/a2a (Stateless A2A JSON-RPC 2.0 message/send endpoint; also accepted at POST " + origin + "/)",
    `- Free tools (0 USDC): quick_input_triage, quick_x402_quote_check`,
    `- Paid core x402 tools ($0.005 Base USDC each): guard_agent_input, audit_x402_challenge, parse_table_deadline, check_base_wallet_readiness, verify_base_tx_settlement, audit_domain_dns`,
    `- Paid flagship intelligence tools ($0.050 Base USDC each): diligence_x402_seller, analyze_kr_notice_intel`,
    "",
    "## Free Discovery & Sample Endpoints",
    `- GET ${origin}/ (JSON service summary for agents/curl; HTML landing page for browser Accept: text/html)`,
    `- GET ${origin}/.well-known/x402 (x402 v2 service manifest + Bazaar JSON Schemas)`,
    `- GET ${origin}/.well-known/agent.json (A2A Agent Card JSON; alias: /.well-known/agent-card.json)`,
    `- GET ${origin}/.well-known/mcp.json (Stateless Remote MCP server manifest & 10-tool summary)`,
    `- GET ${origin}/.well-known/mcp-registry-auth (Official MCP Registry HTTP domain verification record)`,
    `- GET ${origin}/openapi.json (OpenAPI 3.1.0 specification with x-payment-info)`,
    `- GET ${origin}/catalog (Alias of /.well-known/x402)`,
    `- GET ${origin}/icon.svg (Brand SVG icon for Bazaar & MCP directories)`,
    `- GET ${origin}/health (Service health and free-tier status)`,
    `- GET ${origin}/robots.txt (Crawler policy: Allow: /)`,
    `- POST ${origin}/v1/sample (Free fixed example response with SHA-256 provenance)`,
    "",
    "## Paid x402 v2 Endpoints (Dual-Tier Base USDC: 6 Core $0.005 + 2 Intelligence $0.050)",
  ];
  for (const e of entries) {
    lines.push(
      "",
      `### ${e.name} — ${e.method} ${origin}${e.path}`,
      `- Price: ${formatUsd(e.priceMicro)} Base USDC via x402 v2 (${e.priceMicro} micro-USDC)`,
      `- Trigger: ${e.description}`,
      `- Input: ${e.inputSummary ?? JSON.stringify(e.exampleInput)}`,
      `- Output: ${e.outputSummary ?? JSON.stringify(e.exampleOutput)}`
    );
  }
  lines.push(
    "",
    "## Public Directories & Related",
    `- x402scan: ${X402SCAN_URL}`,
    `- HELIOLITH Interactive Gallery (Track B): ${HELIOLITH_URL}`,
    ""
  );
  return lines.join("\n");
}

export function agentCard(entries: Endpoint[], origin: string, payTo: string) {
  return {
    protocolVersion: "0.3.0",
    name: BRAND,
    description: `Deterministic security-guard, x402 pre-sign audit, table/deadline parser, live Base USDC wallet/settlement verification, live DNS/SPF/DMARC/DKIM audit, and $0.05 composite intelligence reports (x402 seller due diligence & Korean notice/HWPX extractor) for autonomous AI agents. Dual-tier $0.005 / $0.05 Base USDC via HTTP x402 v2, A2A (/a2a), and Remote Streamable HTTP MCP (/mcp). ${NOTICE}`,
    url: origin,
    supportedInterfaces: [
      { url: `${origin}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "0.3.0" },
      { url: origin, protocolBinding: "JSONRPC", protocolVersion: "0.3.0" }
    ],
    iconUrl: `${origin}/icon.svg`,
    version: "1.3.1",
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
      a2a: `${origin}/a2a`,
      icon: `${origin}/icon.svg`,
      manifest: `${origin}/.well-known/x402`,
      openapi: `${origin}/openapi.json`,
      llms: `${origin}/llms.txt`,
      catalog: `${origin}/catalog`,
      sample: `${origin}/v1/sample`,
      health: `${origin}/health`,
      x402scan: X402SCAN_URL
    },
    skills: entries.map(e => ({
      id: e.path.slice(1).replace(/[^a-z0-9]+/g, "_"),
      name: e.name,
      description: e.description,
      tags: (e.tags ?? ["x402", "base-usdc"]).slice(0, 5),
      examples: e.examples ?? [],
      inputModes: ["application/json"],
      outputModes: ["application/json"],
      endpoint: {
        method: e.method,
        url: `${origin}${e.path}`,
        priceUsd: String(Number(e.priceMicro) / 1_000_000),
        priceMicroUsdc: e.priceMicro
      }
    }))
  };
}

export function rootJson(entries: Endpoint[], origin: string, payTo?: string) {
  return {
    service: BRAND,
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
      a2a: `${origin}/a2a`,
      icon: `${origin}/icon.svg`,
      mcpRegistryAuth: `${origin}/.well-known/mcp-registry-auth`,
      manifest: `${origin}/.well-known/x402`,
      catalog: `${origin}/catalog`,
      openapi: `${origin}/openapi.json`,
      agentCard: `${origin}/.well-known/agent.json`,
      llms: `${origin}/llms.txt`,
      robots: `${origin}/robots.txt`,
      health: `${origin}/health`,
      sample: `${origin}/v1/sample`,
      x402scan: X402SCAN_URL,
      heliolithGallery: HELIOLITH_URL
    },
    endpoints: entries.map(e => ({
      method: e.method,
      path: e.path,
      url: `${origin}${e.path}`,
      name: e.name,
      priceUsd: formatUsd(e.priceMicro),
      priceMicro: e.priceMicro,
      description: e.description
    }))
  };
}

const MCP_PAID_TOOL_BY_PATH: Record<string, string> = {
  "/v1/guard/agent-input": "guard_agent_input",
  "/v1/x402/challenge-audit": "audit_x402_challenge",
  "/v1/parse/table-deadline-json": "parse_table_deadline",
  "/v1/base/wallet-readiness": "check_base_wallet_readiness",
  "/v1/base/tx-settlement": "verify_base_tx_settlement",
  "/v1/dns/domain-audit": "audit_domain_dns",
  "/v1/intel/x402-seller-diligence": "diligence_x402_seller",
  "/v1/kr/notice-intel": "analyze_kr_notice_intel"
};

export function mcpManifest(entries: Endpoint[], origin: string, payTo?: string) {
  const freeTools = [
    {
      name: "quick_input_triage",
      title: "Free Quick Input Triage",
      pricing: "free",
      priceUsd: "$0.000",
      description: "Free local triage for hidden Unicode/Bidi, prompt-injection, secret-exfiltration, and payTo-spoof signals."
    },
    {
      name: "quick_x402_quote_check",
      title: "Free x402 Quote Check & Catalog",
      pricing: "free",
      priceUsd: "$0.000",
      description: "Free local x402 HTTP 402 quote check or full 8-endpoint Quiet Ledger Base USDC catalog summary."
    }
  ];
  const paidTools = entries.map(e => ({
    name: MCP_PAID_TOOL_BY_PATH[e.path] ?? e.path.slice(1).replace(/[^a-z0-9]+/g, "_"),
    title: `${BRAND} — ${e.name}`,
    pricing: "x402",
    priceUsd: formatUsd(e.priceMicro),
    priceMicro: e.priceMicro,
    httpFallback: { method: e.method, url: `${origin}${e.path}` },
    description: e.description
  }));
  return {
    name: "quiet-ledger",
    title: BRAND,
    version: "1.3.1",
    protocolVersion: "2025-11-25",
    description: `${BRAND} — 10 Remote MCP tools (2 free triage + 6 core $0.005 Base USDC + 2 flagship $0.050 composite intelligence reports). ${NOTICE}`,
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
    toolCount: freeTools.length + paidTools.length,
    tools: [...freeTools, ...paidTools]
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

export function landingHtml(entries: Endpoint[], origin: string, payTo?: string) {
  const cards = entries.map(e => {
    const isFlagship = BigInt(e.priceMicro) >= 50_000n;
    return `
      <article class="card${isFlagship ? " flagship" : ""}">
        <div class="card-head">
          <span class="badge method">${escapeHtml(e.method)}</span>
          ${isFlagship ? '<span class="badge tier">INTEL REPORT</span>' : ""}
          <code>${escapeHtml(e.path)}</code>
          <span class="price">${escapeHtml(formatUsd(e.priceMicro))} USDC</span>
        </div>
        <h3>${escapeHtml(e.name)}</h3>
        <p>${escapeHtml(e.description)}</p>
        ${e.inputSummary ? `<div class="io"><strong>Input:</strong> <code>${escapeHtml(e.inputSummary)}</code></div>` : ""}
      </article>`;
  }).join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(BRAND)} — Base USDC x402 v2 &amp; Remote MCP Agent Utilities</title>
  <link rel="icon" type="image/svg+xml" href="/icon.svg">
  <meta name="description" content="8 Base USDC x402 v2 APIs (6 core $0.005 utilities + 2 flagship $0.05 composite intelligence reports), A2A (/a2a), and Remote Streamable HTTP MCP (/mcp) with 2 free triage tools for autonomous AI agents.">
  <style>
    :root{--bg:#0b0f14;--panel:#121821;--border:#233041;--text:#e6edf5;--muted:#9aa9bc;--accent:#38d39f;--accent2:#60a5fa;--gold:#f5c451}
    *{box-sizing:border-box}
    body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text);line-height:1.55}
    main{max-width:920px;margin:0 auto;padding:40px 20px 64px}
    header{border-bottom:1px solid var(--border);padding-bottom:24px;margin-bottom:28px}
    .eyebrow{color:var(--accent);font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
    h1{margin:8px 0 10px;font-size:clamp(28px,4vw,40px);letter-spacing:-.02em}
    .lead{color:var(--muted);max-width:740px;margin:0 0 16px}
    .meta{display:flex;flex-wrap:wrap;gap:10px;font-size:13px;color:var(--muted)}
    .pill{background:var(--panel);border:1px solid var(--border);border-radius:999px;padding:4px 12px}
    h2{font-size:18px;margin:28px 0 14px;color:var(--text)}
    .grid{display:grid;gap:14px}
    .card{background:var(--panel);border:1px solid var(--border);border-radius:12px;padding:18px}
    .card-head{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:8px}
    .badge{font-size:11px;font-weight:700;padding:2px 8px;border-radius:6px;letter-spacing:.04em}
    .method{background:#123328;color:var(--accent);border:1px solid #1f5c47}
    .tier{background:#2d2410;color:var(--gold);border:1px solid #5c4616}
    .card.flagship{border-color:#44371a}
    .price{margin-left:auto;font-weight:700;color:var(--gold);font-size:14px}
    .card h3{margin:4px 0 8px;font-size:16px}
    .card p{margin:0 0 10px;color:var(--muted);font-size:14px}
    .io{font-size:12px;color:var(--muted);word-break:break-word}
    code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;background:#0d131b;padding:2px 6px;border-radius:5px;color:#cfe2ff}
    .links{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
    a.link{display:block;background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:12px 14px;color:var(--text);text-decoration:none;font-size:14px}
    a.link:hover{border-color:var(--accent2)}
    a.link small{display:block;color:var(--muted);font-size:12px;margin-top:2px}
    .cross{background:linear-gradient(135deg,#151b26,#1a1728);border:1px solid #354159;border-radius:12px;padding:20px;margin-top:28px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:16px}
    .cta{display:inline-block;background:var(--accent);color:#06130e;font-weight:700;padding:10px 16px;border-radius:8px;text-decoration:none;font-size:14px}
    footer{margin-top:36px;padding-top:18px;border-top:1px solid var(--border);font-size:12.5px;color:var(--muted)}
  </style>
</head>
<body>
  <main>
    <header>
      <div class="eyebrow">HTTP x402 v2 &middot; Remote Streamable HTTP MCP &middot; Base Mainnet USDC</div>
      <h1>${escapeHtml(BRAND)}</h1>
      <p class="lead">8 Base USDC x402 v2 endpoints for autonomous AI agents: 6 core $0.005 utilities (security guard, x402 pre-sign audit, table/deadline parser, live Base wallet &amp; USDC settlement checks, live DNS/SPF/DMARC/DKIM audit) plus 2 flagship $0.050 composite intelligence reports (x402 seller due diligence &amp; Korean notice/HWPX extractor). Connect via HTTP x402 v2, A2A (<code>POST /a2a</code>), or Remote MCP (<code>POST /mcp</code>) with 2 free local triage tools.</p>
      <div class="meta">
        <span class="pill">Network: <code>${escapeHtml(BASE)}</code></span>
        <span class="pill">Asset: <code>USDC</code></span>
        <span class="pill">MCP: <code>POST /mcp</code></span>
        ${payTo ? `<span class="pill">PayTo: <code>${escapeHtml(payTo)}</code></span>` : ""}
      </div>
    </header>

    <section>
      <h2>Track A &mdash; Payable x402 Endpoints (6 Core $0.005 + 2 Intelligence $0.050)</h2>
      <div class="grid">${cards}
      </div>
    </section>

    <section>
      <h2>Remote MCP, Machine-Readable Discovery &amp; Free Probes</h2>
      <div class="links">
        <a class="link" href="/llms.txt"><code>POST /mcp</code><small>Remote Streamable HTTP MCP (2 free + 8 paid tools)</small></a>
        <a class="link" href="/llms.txt"><code>GET /llms.txt</code><small>Agent-ready trigger &amp; schema guide</small></a>
        <a class="link" href="/openapi.json"><code>GET /openapi.json</code><small>OpenAPI 3.1.0 spec with x-payment-info</small></a>
        <a class="link" href="/.well-known/x402"><code>GET /.well-known/x402</code><small>x402 v2 &amp; Bazaar discovery manifest</small></a>
        <a class="link" href="/.well-known/agent.json"><code>GET /.well-known/agent.json</code><small>A2A Agent Card metadata</small></a>
        <a class="link" href="/health"><code>GET /health</code><small>Live health &amp; free-tier status</small></a>
        <a class="link" href="${X402SCAN_URL}" rel="noopener noreferrer"><strong>x402scan Listing</strong><small>Public x402 server verification page</small></a>
      </div>
      <p style="font-size:13px;color:var(--muted);margin-top:12px">Free deterministic sample: <code>curl -X POST ${escapeHtml(origin)}/v1/sample -H "content-type: application/json" -d "{}"</code></p>
    </section>

    <section class="cross">
      <div>
        <div class="eyebrow" style="color:#f5c451">Track B &middot; Interactive Showcase</div>
        <h2 style="margin:6px 0 6px">HELIOLITH Live Generative Gallery</h2>
        <p style="margin:0;color:var(--muted);font-size:14px;max-width:560px">Explore the deterministic on-chain generative art collection and interactive live viewer built alongside Quiet Ledger.</p>
      </div>
      <a class="cta" href="${HELIOLITH_URL}" rel="noopener noreferrer">Open HELIOLITH Gallery &rarr;</a>
    </section>

    <footer>
      <strong>${escapeHtml(BRAND)}</strong> &mdash; ${escapeHtml(NOTICE)}
    </footer>
  </main>
</body>
</html>
`;
}
