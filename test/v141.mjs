import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { buildCdpJwt } from "../src/cdp-auth.ts";
import { parseTable, validateTableInput } from "../src/endpoints/table-deadline.ts";
import { endpoints } from "../src/endpoints/index.ts";
import { cdpMonthKey } from "../src/guards.ts";
import { bazaar, SERVICE_VERSION } from "../src/protocol.ts";
import { llmsFullText, mcpServerCard, serverJson } from "../src/discovery.ts";
import { runtime, root, origin, payTo } from "./runtime.mjs";
import { facilitator, proof, pack, unpack } from "./facilitator.mjs";

function b64UrlDecode(str) {
  const pad = str + "=".repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(pad.replaceAll("-", "+").replaceAll("_", "/"), "base64");
}

function derToPem(derBytes, label) {
  const b64 = Buffer.from(derBytes).toString("base64").match(/.{1,64}/g).join("\n");
  return `-----${label}-----\n${b64}\n-----END ${label.replace(/^BEGIN /, "")}-----`;
}

test("v1.4.1 pricing & discovery SSOT: $0.002 wallet-readiness, $0.003 token-diligence, toolName in Bazaar, server-card & llms-full", () => {
  assert.equal(SERVICE_VERSION, "1.4.1");
  const wallet = endpoints.find(e => e.path === "/v1/base/wallet-readiness");
  const token = endpoints.find(e => e.path === "/v1/base/token-diligence");
  const table = endpoints.find(e => e.path === "/v1/parse/table-deadline-json");
  assert.equal(wallet.priceMicro, "2000");
  assert.equal(token.priceMicro, "3000");
  assert.equal(table.priceMicro, "5000");

  for (const e of endpoints) {
    const b = bazaar(e);
    assert.equal(b.toolName, e.toolName);
    assert.equal(b.info.input.toolName, e.toolName);
    assert.ok(typeof b.description === "string" && b.description.startsWith("Quiet Ledger — "));
  }

  const card = mcpServerCard(endpoints, origin, payTo);
  assert.equal(card.version, "1.4.1");
  assert.equal(card.serverInfo.version, "1.4.1");
  assert.equal(card.transport.url, `${origin}/mcp`);
  assert.equal(card.toolCount, 12);

  const srv = serverJson(endpoints, origin, payTo);
  assert.equal(srv.version, "1.4.1");
  assert.equal(srv.remotes[0].url, `${origin}/mcp`);
  assert.equal(srv.toolCount, 12);

  const full = llmsFullText(endpoints, origin, payTo);
  assert.ok(full.includes("User-Agent"));
  assert.ok(full.includes("1010"));
  assert.ok(full.includes("@x402/fetch"));
  assert.ok(full.includes("$0.002") && full.includes("$0.003"));
});

test("v1.4.1 1-field table-deadline-json ergonomics works with {text} while preserving {content, format}", () => {
  const csvMin = parseTable({ text: "Deadline,Amount\n2026-12-15,10 USD" });
  assert.equal(csvMin.detectedFormat, "csv");
  assert.deepEqual(csvMin.extractedDeadlines, ["2026-12-15"]);
  assert.deepEqual(csvMin.extractedAmounts, ["10 USD"]);

  const mdMin = parseTable({ text: "| Deadline | Budget |\n|---|---|\n| 2026-12-20 | 500만원 |" });
  assert.equal(mdMin.detectedFormat, "markdown");
  assert.deepEqual(mdMin.extractedDeadlines, ["2026-12-20"]);
  assert.deepEqual(mdMin.extractedAmounts, ["5000000 KRW"]);

  const htmlMin = parseTable({ text: "<table><tr><th>Due Date</th><th>Fee</th></tr><tr><td>2026-12-25</td><td>$25</td></tr></table>" });
  assert.equal(htmlMin.detectedFormat, "html");
  assert.deepEqual(htmlMin.extractedDeadlines, ["2026-12-25"]);
  assert.deepEqual(htmlMin.extractedAmounts, ["25 USD"]);

  const contentOnly = parseTable({ content: "Deadline,Amount\n2026-12-15,10 USD" });
  assert.deepEqual(contentOnly, csvMin);

  assert.throws(() => validateTableInput({}), /missing_content_or_text/);
  assert.throws(() => validateTableInput({ text: "a,b\n1,2", content: "a,b\n1,2" }), /ambiguous_content_and_text/);
});

test("v1.4.1 buildCdpJwt signs cryptographically valid EdDSA (Ed25519 raw & PEM) and ES256 (P-256) JWTs", async () => {
  // 1. Ed25519 key (test both raw 64-byte base64 CDP format and PKCS#8 PEM format)
  const edPair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const edPkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", edPair.privateKey));
  const edRawPub = new Uint8Array(await crypto.subtle.exportKey("raw", edPair.publicKey));
  const edSeed = edPkcs8.slice(-32);
  const ed64 = new Uint8Array(64);
  ed64.set(edSeed, 0);
  ed64.set(edRawPub, 32);

  const pemLabel = "BEGIN " + "PRIVATE KEY";
  for (const secret of [Buffer.from(ed64).toString("base64"), derToPem(edPkcs8, pemLabel)]) {
    const jwt = await buildCdpJwt({
      apiKeyId: "test-cdp-key-ed25519",
      apiKeySecret: secret,
      requestMethod: "POST",
      requestHost: "api.cdp.coinbase.com",
      requestPath: "/platform/v2/x402/settle",
      nowSec: 1800000000
    });
    const [h, p, s] = jwt.split(".");
    const header = JSON.parse(b64UrlDecode(h).toString("utf8"));
    const payload = JSON.parse(b64UrlDecode(p).toString("utf8"));
    assert.equal(header.alg, "EdDSA");
    assert.equal(header.typ, "JWT");
    assert.equal(header.kid, "test-cdp-key-ed25519");
    assert.match(header.nonce, /^[0-9a-f]{32}$/);
    assert.equal(payload.iss, "cdp");
    assert.equal(payload.sub, "test-cdp-key-ed25519");
    assert.deepEqual(payload.uris, ["POST api.cdp.coinbase.com/platform/v2/x402/settle"]);
    assert.equal(payload.nbf, 1800000000);
    assert.equal(payload.exp, 1800000120);
    const ok = await crypto.subtle.verify("Ed25519", edPair.publicKey, b64UrlDecode(s), new TextEncoder().encode(`${h}.${p}`));
    assert.equal(ok, true);
  }

  // 2. ECDSA P-256 key (PKCS#8 PEM -> ES256)
  const ecPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const ecPkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", ecPair.privateKey));
  const ecJwt = await buildCdpJwt({
    apiKeyId: "organizations/test/apiKeys/es256-key",
    apiKeySecret: derToPem(ecPkcs8, "BEGIN " + "PRIVATE KEY"),
    requestMethod: "POST",
    requestHost: "api.cdp.coinbase.com",
    requestPath: "/platform/v2/x402/verify",
    nowSec: 1800000000
  });
  const [eh, ep, es] = ecJwt.split(".");
  const ecHeader = JSON.parse(b64UrlDecode(eh).toString("utf8"));
  assert.equal(ecHeader.alg, "ES256");
  const ecOk = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    ecPair.publicKey,
    b64UrlDecode(es),
    new TextEncoder().encode(`${eh}.${ep}`)
  );
  assert.equal(ecOk, true);
});

test("v1.4.1 dual-facilitator (payai|cdp|auto) + <=950/mo hard cap + 1-field table E2E on local workerd", async () => {
  const dir = await mkdtemp(path.join(root, ".local-e2e-"));
  const mock = await facilitator();
  let app;
  const stop = async () => { if (app) { const cur = app; app = null; await cur.stop(); } };

  try {
    // Generate ephemeral Ed25519 key for offline mock CDP testing
    const edPair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
    const edPkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", edPair.privateKey));
    const edRawPub = new Uint8Array(await crypto.subtle.exportKey("raw", edPair.publicKey));
    const ed64 = new Uint8Array(64);
    ed64.set(edPkcs8.slice(-32), 0);
    ed64.set(edRawPub, 32);
    const cdpSecret = Buffer.from(ed64).toString("base64");

    // 1. Default when CDP keys unset even if FACILITATOR_MODE=auto -> safely routes to PayAI
    app = await runtime(dir, mock.port, { FACILITATOR_MODE: "auto" });
    const hDefault = await app.call("/health");
    assert.equal(hDefault.status, 200);
    assert.equal(hDefault.body.facilitator.mode, "auto");
    assert.equal(hDefault.body.facilitator.active, "payai");
    assert.equal(hDefault.body.facilitator.cdpConfigured, false);

    // Verify 1-field table-deadline-json works end-to-end through HTTP 402 -> 200
    const tQuote = await app.call("/v1/parse/table-deadline-json", "POST", {});
    assert.equal(tQuote.status, 402);
    const tOffer = unpack(tQuote.headers["payment-required"]);
    assert.equal(tOffer.extensions.bazaar.toolName, "parse_table_deadline");
    const tPaid = await app.call(
      "/v1/parse/table-deadline-json",
      "POST",
      { text: "Deadline,Amount\n2026-12-15,10 USD" },
      { "payment-signature": pack(proof(tOffer)) }
    );
    assert.equal(tPaid.status, 200, JSON.stringify(tPaid.body));
    assert.deepEqual(tPaid.body.data.extractedDeadlines, ["2026-12-15"]);
    assert.equal(mock.state.cdpCalls.length, 0);
    assert.ok(mock.state.calls.includes("/settle"));

    // Invalid FACILITATOR_MODE or CDP_MONTHLY_FREE_CAP > 950 must fail closed (503)
    await stop();
    app = await runtime(dir, mock.port, { FACILITATOR_MODE: "invalid" });
    assert.equal((await app.call("/v1/base/wallet-readiness", "GET")).status, 503);
    await stop();
    app = await runtime(dir, mock.port, { FACILITATOR_MODE: "cdp", CDP_API_KEY_ID: "k1", CDP_API_KEY_SECRET: cdpSecret, CDP_MONTHLY_FREE_CAP: "951" });
    assert.equal((await app.call("/v1/base/wallet-readiness", "GET")).status, 503);

    // 2. FACILITATOR_MODE=cdp with valid credentials routes verify+settle to CDP with Bearer JWT
    await stop();
    app = await runtime(dir, mock.port, {
      FACILITATOR_MODE: "cdp",
      CDP_API_KEY_ID: "cdp-key-local",
      CDP_API_KEY_SECRET: cdpSecret
    });
    const hCdp = await app.call("/health");
    assert.equal(hCdp.body.facilitator.active, "cdp");
    assert.equal(hCdp.body.facilitator.cdpMonthlyCap, 950);
    const payaiSettlesBefore = mock.state.calls.filter(c => c === "/settle").length;

    const wQuote = await app.call("/v1/base/wallet-readiness", "GET");
    assert.equal(wQuote.status, 402);
    const wOffer = unpack(wQuote.headers["payment-required"]);
    assert.equal(wOffer.accepts[0].amount, "2000");
    const wProof = proof(wOffer);
    const wPaid = await app.call(
      `/v1/base/wallet-readiness?address=${payTo}`,
      "GET",
      undefined,
      { "payment-signature": pack(wProof) }
    );
    assert.equal(wPaid.status, 200, JSON.stringify(wPaid.body));
    assert.deepEqual(mock.state.cdpCalls, ["/platform/v2/x402/verify", "/platform/v2/x402/settle"]);
    assert.equal(mock.state.calls.filter(c => c === "/settle").length, payaiSettlesBefore);
    assert.equal((await app.call("/health")).body.facilitator.cdpMonthlyAttempts, 1);

    // 3. Hard <=950/mo free cap boundary: seed current month to 949 -> 950th uses CDP, 951st auto-falls back to PayAI!
    await stop();
    const dbFiles = await readdir(path.join(dir, "db"), { recursive: true });
    const dbFile = dbFiles.find(f => f.endsWith(".sqlite"));
    const db = new DatabaseSync(path.join(dir, "db", dbFile));
    try {
      db.prepare("INSERT OR REPLACE INTO cdp_monthly_quota(month, attempts) VALUES (?, 949)").run(cdpMonthKey());
    } finally { db.close(); }

    app = await runtime(dir, mock.port, {
      FACILITATOR_MODE: "auto",
      CDP_API_KEY_ID: "cdp-key-local",
      CDP_API_KEY_SECRET: cdpSecret
    });
    const cdpSettlesBefore = mock.state.cdpCalls.filter(c => c.endsWith("/settle")).length;
    const payaiBeforeRace = mock.state.calls.filter(c => c === "/settle").length;

    // Concurrent race at 949: at most 1 settles via CDP (hitting 950), the other MUST auto-fallback to PayAI!
    const [rA, rB] = await Promise.all([
      app.call(`/v1/base/wallet-readiness?address=${payTo}`, "GET", undefined, { "payment-signature": pack(proof(wOffer)) }),
      app.call(`/v1/base/wallet-readiness?address=${payTo}`, "GET", undefined, { "payment-signature": pack(proof(wOffer)) })
    ]);
    assert.equal(rA.status, 200, JSON.stringify(rA.body));
    assert.equal(rB.status, 200, JSON.stringify(rB.body));
    assert.equal(mock.state.cdpCalls.filter(c => c.endsWith("/settle")).length, cdpSettlesBefore + 1);
    assert.equal(mock.state.calls.filter(c => c === "/settle").length, payaiBeforeRace + 1);

    const hAfterCap = await app.call("/health");
    assert.equal(hAfterCap.body.facilitator.cdpMonthlyAttempts, 950);
    assert.equal(hAfterCap.body.facilitator.active, "payai");

    // 951st call strictly stays on PayAI (zero additional CDP calls)
    const cdpCallsAtCap = mock.state.cdpCalls.length;
    const r951 = await app.call(`/v1/base/wallet-readiness?address=${payTo}`, "GET", undefined, { "payment-signature": pack(proof(wOffer)) });
    assert.equal(r951.status, 200, JSON.stringify(r951.body));
    assert.equal(mock.state.cdpCalls.length, cdpCallsAtCap);
    assert.equal(mock.state.calls.filter(c => c === "/settle").length, payaiBeforeRace + 2);
  } finally {
    await stop();
    await mock.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
