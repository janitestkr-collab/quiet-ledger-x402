import http from "node:http";
import { once } from "node:events";
import { createHmac, createHash, randomBytes } from "node:crypto";
import { origin, payTo } from "./runtime.mjs";

const network = "eip155:8453";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const payer = "0x" + "2".repeat(40);
const secret = randomBytes(32);
const fakeSignature = auth => "0x" + createHmac("sha512", secret).update(JSON.stringify(auth)).digest("hex") + "00";
export const pack = obj => Buffer.from(JSON.stringify(obj)).toString("base64");
export const unpack = header => JSON.parse(Buffer.from(header, "base64").toString("utf8"));

export function proof(offer, from = payer, window = {}) {
  const now = Math.floor(Date.now() / 1000);
  const authorization = { from, to: payTo, value: offer.accepts[0].amount, nonce: "0x" + randomBytes(32).toString("hex"),
    validAfter: String(now + (window.after ?? -10)), validBefore: String(now + (window.before ?? offer.accepts[0].maxTimeoutSeconds)) };
  return { x402Version: 2, resource: structuredClone(offer.resource), accepted: structuredClone(offer.accepts[0]),
    payload: { signature: fakeSignature(authorization), authorization }, extensions: structuredClone(offer.extensions) };
}

function handleBaseRpc(batch) {
  return batch.map(item => {
    const { id, method, params = [] } = item;
    if (method === "eth_blockNumber") return { jsonrpc: "2.0", id, result: "0x25317c0" };
    if (method === "eth_getBlockByNumber") return { jsonrpc: "2.0", id, result: { number: "0x25317c0", timestamp: "0x69350000" } };
    if (method === "eth_getBalance") return { jsonrpc: "2.0", id, result: "0x38d7ea4c68000" }; // 0.001 ETH
    if (method === "eth_getCode") return { jsonrpc: "2.0", id, result: "0x" };
    if (method === "eth_getTransactionCount") return { jsonrpc: "2.0", id, result: "0x3" };
    if (method === "eth_call") {
      const data = String(params[0]?.data ?? "").toLowerCase();
      if (data.startsWith("0x70a08231")) return { jsonrpc: "2.0", id, result: "0x" + (1_000_000n).toString(16).padStart(64, "0") }; // 1 USDC
      if (data.startsWith("0xfe575a87")) return { jsonrpc: "2.0", id, result: "0x" + "0".repeat(64) }; // not blacklisted
      if (data.startsWith("0xdd62ed3e")) return { jsonrpc: "2.0", id, result: "0x" + (50_000n).toString(16).padStart(64, "0") };
      if (data.startsWith("0xe94a0102")) {
        const used = data.endsWith("1") ? "1" : "0";
        return { jsonrpc: "2.0", id, result: "0x" + used.padStart(64, "0") };
      }
    }
    if (method === "eth_getTransactionReceipt") {
      const hash = String(params[0] ?? "").toLowerCase();
      if (hash.endsWith("dead")) return { jsonrpc: "2.0", id, result: null };
      return {
        jsonrpc: "2.0",
        id,
        result: {
          status: "0x1",
          blockNumber: "0x25317be",
          logs: [
            {
              address: USDC,
              logIndex: "0x2",
              topics: [
                "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
                "0x" + payer.slice(2).padStart(64, "0"),
                "0x" + payTo.slice(2).toLowerCase().padStart(64, "0")
              ],
              data: "0x" + (5000n).toString(16).padStart(64, "0")
            },
            {
              address: USDC,
              logIndex: "0x3",
              topics: [
                "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5",
                "0x" + payer.slice(2).padStart(64, "0"),
                "0x" + "1".padStart(64, "0")
              ],
              data: "0x"
            }
          ]
        }
      };
    }
    if (method === "eth_getTransactionByHash") {
      const hash = String(params[0] ?? "").toLowerCase();
      if (hash.endsWith("dead")) return { jsonrpc: "2.0", id, result: null };
      return { jsonrpc: "2.0", id, result: { hash } };
    }
    return { jsonrpc: "2.0", id, result: "0x0" };
  });
}

function handleDoh(url) {
  const name = (url.searchParams.get("name") ?? "").toLowerCase();
  const type = (url.searchParams.get("type") ?? "A").toUpperCase();
  const ans = [];
  if (type === "A" && !name.startsWith("_")) ans.push({ type: 1, data: "93.184.215.14" });
  if (type === "AAAA" && !name.startsWith("_")) ans.push({ type: 28, data: "2606:2800:21f:cb07:6820:80da:af6b:8b2c" });
  if (type === "MX" && !name.startsWith("_")) ans.push({ type: 15, data: "10 mail.example.com." });
  if (type === "NS" && !name.startsWith("_")) ans.push({ type: 2, data: "ns1.example.com." });
  if (type === "CAA" && !name.startsWith("_")) ans.push({ type: 257, data: '0 issue "letsencrypt.org"' });
  if (type === "TXT") {
    if (name.startsWith("_dmarc.")) {
      ans.push({ type: 16, data: '"v=DMARC1; p=reject; sp=reject; pct=100"' });
    } else if (name.startsWith("google._domainkey.")) {
      ans.push({ type: 16, data: '"v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC"' });
    } else if (!name.includes("._domainkey.")) {
      ans.push({ type: 16, data: '"v=spf1 include:_spf.example.com -all"' });
    }
  }
  return { Status: 0, AD: true, Answer: ans };
}

export async function facilitator() {
  const state = {
    calls: [],
    cdpCalls: [],
    cdpAuthHeaders: [],
    cdpRequests: [],
    mode: "ok",
    credits: "available",
    rate: "2.16",
    upcoming: [],
    stale: false,
    requests: [],
    rpcCalls: [],
    baseReply: null,
    unexpected: [],
    dohCalls: [],
    agent402Calls: []
  };
  const server = http.createServer({ requireHostHeader: false }, async (req, res) => {
    const url = new URL(req.url);
    const reply = (body, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

    // Mock hardcoded Base mainnet RPC upstreams for local E2E testing (zero live internet dependency).
    if ([
      "https://mainnet.base.org",
      "https://base-rpc.publicnode.com",
      "https://base.gateway.tenderly.co",
      "https://base-mainnet.g.alchemy.com",
      "https://base-mainnet.public.blastapi.io"
    ].includes(url.origin)) {
      state.rpcCalls.push(url.origin);
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (req.headers.authorization || req.headers["payment-signature"] || req.headers["x-api-key"]) {
        state.unexpected.push("private_header");
        return reply({}, 403);
      }
      if (state.baseReply) {
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        const result = batch.map(item => state.baseReply(item, url));
        return reply(Array.isArray(parsed) ? result.reverse() : result[0]);
      }
      return reply(Array.isArray(parsed) ? handleBaseRpc(parsed) : handleBaseRpc([parsed])[0]);
    }

    // Mock hardcoded DoH upstreams for local E2E testing.
    if (["https://cloudflare-dns.com", "https://dns.google"].includes(url.origin)) {
      state.dohCalls.push(url.origin);
      return reply(handleDoh(url));
    }

    // Mock hardcoded agent402.tools public index API for local E2E testing.
    if (url.origin === "https://agent402.tools" && url.pathname === "/api/index") {
      const seller = (url.searchParams.get("seller") ?? "").toLowerCase();
      state.agent402Calls.push(seller);
      if (seller === "degraded.example") return reply({ error: "upstream_down" }, 503);
      if (seller === "unlisted.example") return reply({ error: "seller not found in the index", seller }, 404);
      return reply({
        origin: "https://" + seller,
        displayName: seller,
        toolCount: 8,
        paidToolCount: 8,
        health: 1,
        routable: true,
        networks: [network],
        paywall: { ok: true, status: 402, ms: 95 },
        reputation: { recordState: "ready", verdict: "not-enough-data" },
        error: null
      });
    }

    // Mock Coinbase CDP x402 Facilitator API for local dual-facilitator testing.
    if (url.origin === "https://api.cdp.coinbase.com") {
      const authHeader = String(req.headers.authorization ?? "");
      if (!authHeader.startsWith("Bearer ") || authHeader.slice(7).split(".").length !== 3) {
        return reply({ error: "unauthorized" }, 401);
      }
      if (req.method !== "POST" || !["/platform/v2/x402/verify", "/platform/v2/x402/settle"].includes(url.pathname)) {
        return reply({}, 404);
      }
      state.cdpCalls.push(url.pathname);
      state.cdpAuthHeaders.push(authHeader);
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const b = JSON.parse(Buffer.concat(chunks));
      state.cdpRequests.push(b);
      const p = b.paymentPayload;
      const a = p.payload.authorization;
      const validResource = p.resource.url.startsWith(origin + "/v1/") || p.resource.url === origin + "/mcp";
      const valid = b.x402Version === 2 && p.x402Version === 2 && validResource &&
        p.payload.signature === fakeSignature(a) && b.paymentRequirements.amount === a.value && b.paymentRequirements.payTo === payTo;
      if (url.pathname.endsWith("/verify")) return reply({ isValid: valid, payer: a.from }, valid ? 200 : 400);
      if (!valid || !req.headers["idempotency-key"]) return reply({ success: false }, 400);
      if (state.mode === "lost") { req.socket.destroy(); return; }
      if (state.mode === "reject") return reply({ success: false, payer: a.from, network, transaction: "", errorReason: "insufficient_funds" }, 422);
      const tx = "0x" + createHash("sha256").update("cdp:" + p.payload.signature).digest("hex");
      return reply({ success: true, payer: a.from, network, transaction: tx });
    }

    if (url.origin !== "https://facilitator.payai.network" || req.headers.authorization ||
        req.headers["x-api-key"]) { state.unexpected.push(url.origin); res.writeHead(403).end(); return; }
    state.calls.push(url.pathname);
    if (url.pathname === "/free-credits") return reply({ status: state.credits, exhausted: state.credits === "exhausted",
      addressType: "evm", payTo: url.searchParams.get("payTo"), network: url.searchParams.get("network") });
    if (url.pathname === "/pricing") return reply({ asOf: new Date(Date.now() - (state.stale ? 180_000 : 0)).toISOString(),
      rates: [{ network, scheme: "exact", transferMethod: "eip3009", credits: state.rate, published: true }], upcoming: state.upcoming });
    if (req.method !== "POST" || !["/verify", "/settle"].includes(url.pathname)) return reply({}, 404);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const b = JSON.parse(Buffer.concat(chunks));
    state.requests.push(b);
    const p = b.paymentPayload;
    const a = p.payload.authorization;
    const validResource = p.resource.url.startsWith(origin + "/v1/") || p.resource.url === origin + "/mcp";
    const valid = b.x402Version === 2 && p.x402Version === 2 && validResource &&
      p.payload.signature === fakeSignature(a) && b.paymentRequirements.amount === a.value && b.paymentRequirements.payTo === payTo;
    if (url.pathname === "/verify") return reply({ isValid: valid, payer: a.from }, valid ? 200 : 400);
    if (!valid || !req.headers["idempotency-key"]) return reply({ success: false }, 400);
    if (state.mode === "lost") { req.socket.destroy(); return; }
    if (state.mode === "reject") return reply({ success: false, payer: a.from, network, transaction: "", errorReason: "insufficient_funds" }, 422);
    if (state.mode === "pending") return reply({ success: false, payer: a.from, network, transaction: "", errorReason: "settlement_pending" }, 503);
    const tx = "0x" + createHash("sha256").update(p.payload.signature).digest("hex");
    return reply({ success: true, payer: state.mode === "wrong_payer" ? payTo : a.from,
      network: state.mode === "wrong_chain" ? "eip155:1" : network, transaction: state.mode === "bad_tx" ? "" : tx });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { state, port: server.address().port, close: () => new Promise(resolve => server.close(resolve)) };
}
