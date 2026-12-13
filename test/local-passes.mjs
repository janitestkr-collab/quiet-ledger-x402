import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { runtime, root, origin, payTo } from "./runtime.mjs";
import { facilitator, proof, pack, unpack } from "./facilitator.mjs";
import { snapshotReply, flowReply, token, holder, flowInput, a, b, word, addr } from "./base-fixture.mjs";
import { endpoints } from "../src/endpoints/index.ts";
import { BASE, USDC } from "../src/protocol.ts";
import { canonical } from "../src/product.ts";

const Ajv = createRequire(import.meta.url)("ajv/dist/2020").default;
const validator = new Ajv({ strict: true });
const tokenTool = "check_base_token_diligence", flowTool = "reconcile_base_usdc_flow";
const intel = endpoints.filter(e => [tokenTool, flowTool].includes(e.toolName));
const hash = data => createHash("sha256").update(JSON.stringify(canonical(data))).digest("hex");
let app, mock, dir, count = 0;
const offers = new Map(), mcpOffers = new Map();
const call = (...args) => { count++; return app.call(...args); };
const settles = () => mock.state.calls.filter(p => p === "/settle").length;
const traffic = () => [mock.state.calls, mock.state.rpcCalls, mock.state.dohCalls,
  mock.state.agent402Calls, mock.state.unexpected].map(list => list.length);
const auth = p => ({ "payment-signature": pack(p) });

before(async () => {
  dir = await mkdtemp(path.join(root, ".local-e2e-"));
  mock = await facilitator();
  app = await runtime(dir, mock.port);
});
after(async () => {
  try { await app?.stop(); } finally {
    try { await mock?.close(); } finally {
      if (dir && path.dirname(dir) === path.resolve(root) && /^\.local-e2e-[\w-]+$/.test(path.basename(dir))) {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  }
});

function headers(r) {
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["referrer-policy"], "no-referrer");
  assert.equal(r.headers["x-frame-options"], "DENY");
  assert.match(r.headers["content-security-policy"], /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(r.headers["access-control-allow-credentials"], undefined);
  assert.equal(r.headers["x-service-brand"], "Quiet Ledger");
  assert.equal(r.headers["set-cookie"], undefined);
}

function publicOnly(body) {
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /(?:[A-Za-z]:\\{2,}|(?:research|wiki)\/|\u20a9|\b(?:10|127)\.\d+\.\d+\.\d+|\b192\.168\.|\b172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|BEGIN [\w ]*PRIVATE KEY|gh[pousr]_[\w-]{30,}|sk-[\w-]{30,}|AKIA[0-9A-Z]{16}|[\w.-]+@[\w.-]+\.[a-z]{2,}|[a-z]+_API_KEY\s*=)/i);
}
async function rpc(method, params, target = "/mcp") {
  const r = await call(target, "POST", { jsonrpc: "2.0", id: count + 1, method, params });
  headers(r);
  assert.equal(r.status, 200);
  assert.equal(r.body.error, undefined, JSON.stringify(r.body.error));
  return r.body.result;
}
const tool = (e, args, payment) => rpc("tools/call", { name: e.toolName, arguments: args,
  ...(payment ? { _meta: { "x402/payment": payment } } : {}) });
function http(e, args, payment) {
  const route = e.method === "GET" ? e.path + "?" + new URLSearchParams(args) : e.path;
  return call(route, e.method, e.method === "POST" ? args : undefined, payment ? auth(payment) : {});
}
function validate(schema, value) {
  assert.ok(validator.validate(schema, value), validator.errorsText());
}
function paidResult(e, product, receipt) {
  assert.equal(receipt.success, true);
  assert.equal(receipt.network, BASE);
  assert.match(receipt.transaction, /^0x[0-9a-f]{64}$/);
  assert.equal(hash(product.data), product.provenance.sha256);
  validate(offers.get(e).extensions.bazaar.schema.properties.output.properties.example, product);
  publicOnly(product);
}

test("Pass 1 Macro — discovery to unsigned HTTP and MCP quotes on all routes, A2A recommendations", async t => {
  const start = count;
  assert.equal(endpoints.length, 10);
  assert.equal(intel.length, 2);
  const docs = {};
  for (const p of ["/", "/catalog", "/.well-known/x402", "/.well-known/x402.json", "/.well-known/agent.json",
    "/.well-known/agent-card.json", "/.well-known/mcp.json", "/.well-known/mcp/server-card.json", "/server.json",
    "/llms.txt", "/llms-full.txt", "/openapi.json"]) {
    const r = await call(p);
    assert.equal(r.status, 200, p);
    headers(r);
    publicOnly(r.body);
    docs[p] = r.body;
  }
  assert.deepEqual(docs["/catalog"], docs["/.well-known/x402"]);
  assert.deepEqual(docs["/.well-known/x402"], docs["/.well-known/x402.json"]);
  assert.deepEqual(docs["/.well-known/agent.json"], docs["/.well-known/agent-card.json"]);
  assert.equal(docs["/.well-known/mcp/server-card.json"].toolCount, 12);
  assert.equal(docs["/server.json"].toolCount, 12);
  assert.ok(docs["/llms-full.txt"].includes("User-Agent") && docs["/llms-full.txt"].includes("@x402/fetch"));
  const version = docs["/openapi.json"].info.version;
  const init = await rpc("initialize", { protocolVersion: "2025-11-25" });
  assert.equal(init.serverInfo.version, version);
  assert.match(init.instructions, /10 paid/);
  const { tools } = await rpc("tools/list", {});
  const free = (await rpc("tools/call", { name: "quick_x402_quote_check", arguments: {} })).structuredContent;
  assert.equal(free.paidTools.length, 10);
  assert.equal(tools.length, 12);
  publicOnly(tools);
  publicOnly(free);
  const sizes = [];
  for (const [i,e] of endpoints.entries()) {
    const item = docs["/catalog"].items[i];
    const operation = docs["/openapi.json"].paths[e.path][e.method.toLowerCase()];
    const card = docs["/.well-known/agent.json"].skills[i];
    const summary = docs["/.well-known/mcp.json"].tools[i+2];
    const info = tools[i+2], meta = info._meta;
    assert.equal(docs["/"].endpoints[i].mcpTool, e.toolName);
    assert.equal(item.mcpTool, e.toolName);
    assert.equal(operation["x-mcp-tool"], e.toolName);
    assert.equal(card.endpoint.mcpTool, e.toolName);
    assert.equal(info.name, e.toolName);
    assert.equal(info.name, summary.name);
    assert.equal(free.paidTools[i].priceMicro, e.priceMicro);
    assert.equal(free.paidTools[i].mcpTool, e.toolName);
    assert.ok(docs["/llms.txt"].includes("- MCP: " + e.toolName));
    assert.deepEqual(meta["quiet-ledger/httpFallback"], { method: e.method, url: origin + e.path });
    assert.deepEqual(meta["x402/price"], { amount: e.priceMicro, priceUsd: summary.priceUsd, network: BASE, asset: USDC });
    for (const input of [summary.inputSchema, card.inputSchema, info.inputSchema, free.paidTools[i].inputSchema]) {
      assert.deepEqual(input, e.input);
    }
    assert.deepEqual(meta["quiet-ledger/exampleInput"], e.exampleInput);
    if (e.method === "GET") {
      assert.deepEqual(Object.fromEntries(operation.parameters.map(p => [p.name, p.schema])), e.input.properties);
      assert.deepEqual(operation.parameters.filter(p => p.required).map(p => p.name), e.input.required);
    } else assert.deepEqual(operation.requestBody.content["application/json"].schema, e.input);
    const r = await http(e, e.exampleInput);
    assert.equal(r.status, 402);
    headers(r);
    assert.equal(r.headers["cache-control"], "private, no-store");
    sizes.push(r.headers["payment-required"].length);
    const offer = unpack(r.headers["payment-required"]);
    offers.set(e, offer);
    const { brand, notice, ...challenge } = r.body;
    assert.deepEqual(challenge, offer);
    assert.deepEqual(offer.accepts, item.accepts);
    assert.equal(offer.accepts[0].amount, e.priceMicro);
    assert.equal(offer.accepts[0].network, BASE);
    assert.equal(offer.accepts[0].asset, USDC);
    assert.equal(offer.accepts[0].payTo, payTo);
    assert.equal(offer.accepts[0].extra.assetTransferMethod, "eip3009");
    assert.equal(offer.extensions.bazaar.toolName, e.toolName);
    assert.equal(offer.extensions.bazaar.info.input.toolName, e.toolName);
    assert.deepEqual(offer.extensions, item.extensions);
    const m = await tool(e, e.exampleInput);
    assert.equal(m.isError, true);
    const mo = m.structuredContent;
    mcpOffers.set(e, mo);
    assert.deepEqual(JSON.parse(m.content[0].text), mo);
    assert.deepEqual(mo.accepts, offer.accepts);
    assert.equal(mo.extensions.bazaar.info.input.toolName, info.name);
    assert.deepEqual(mo.extensions.bazaar.info.input.inputSchema, e.input);
    assert.equal(mo.httpFallback.url, item.resource);
    for (const entry of [offer, mo]) {
      const bazaar = entry.extensions.bazaar;
      validate(bazaar.schema, bazaar.info);
      validate(operation.responses["200"].content["application/json"].schema, bazaar.info.output.example);
      publicOnly(entry);
    }
  }
  assert.ok(Math.max(...sizes) < 16384);
  for (const [q, expected] of [["What x402 capabilities are available?", endpoints],
    ["Monitor a Base proxy upgrade", [intel[0]]], ["여러 지갑의 순유입 대사", [intel[1]]]]) {
    const reply = await rpc("message/send", { message: { role: "user", parts: [{ kind: "text", text: q }] } }, "/a2a");
    const message = reply.artifacts[0].parts[0].text;
    for (const e of expected) assert.ok(message.includes(e.path) && message.includes(e.toolName), e.path);
    if (expected.length === 1) assert.ok(!message.includes("/v1/dns/domain-audit"));
  }
  assert.deepEqual(traffic(), [0,0,0,0,0]);
  t.diagnostic("Macro: " + (count-start) + " loopback requests, 10 HTTP + 10 MCP quotes, largest header " + Math.max(...sizes) + " bytes, 0 upstream calls");
});

const nonDefaults = {
  guard_agent_input: { text: "Review the quiet catalog.", expectedPayTo: a },
  audit_x402_challenge: { challengeJson: JSON.stringify({ x402Version: 2, accepts: [] }), maxBudgetMicro: "12500" },
  parse_table_deadline: { format: "markdown", content: "| Deadline | USD |\n|---|---|\n| 2027-01-03 | 10 USD |" },
  check_base_wallet_readiness: { address: b, requiredUsdcMicro: "12000", spender: a },
  verify_base_tx_settlement: { txHash: word(44), expectedAmountMicro: "5000", expectedTo: payTo },
  audit_domain_dns: { domain: "example.org", dkimSelector: "alpha" },
  diligence_x402_seller: { domain: "example.org", payTo },
  analyze_kr_notice_intel: { content: "공고명: 테스트 모집공고\n주관기관: 예시\n마감: 2027-01-15 18:00", referenceDate: "2027-01-10" },
  check_base_token_diligence: { token, holder, expectedFingerprint: "0".repeat(64) },
  reconcile_base_usdc_flow: { ...flowInput, endBlock: 67, expectedNetMicro: "9000000" }
};

async function quotes(entries) {
  for (const e of entries) {
    if (!offers.has(e)) offers.set(e, unpack((await http(e, e.exampleInput)).headers["payment-required"]));
    if (!mcpOffers.has(e)) mcpOffers.set(e, (await tool(e, e.exampleInput)).structuredContent);
  }
}
function selectFixture(e) {
  mock.state.baseReply = e.toolName === tokenTool ? q => snapshotReply(q) :
    e.toolName === flowTool ? q => flowReply(q) : null;
}
function checkObservation(e, data) {
  if (e.toolName === tokenTool) {
    assert.equal(data.comparison, "changed");
    assert.equal(data.fingerprint, e.exampleOutput.fingerprint);
    assert.equal(data.holderShareBps, 1278);
  }
  if (e.toolName === flowTool) {
    assert.equal(data.comparison, "mismatch");
    assert.equal(data.deltaMicro, "-1000000");
    assert.equal(data.netMicro, "8000000");
    assert.equal(data.internalMicro, "7000000");
  }
}

test("Pass 2 Meso — 10 non-default HTTP + 10 MCP deliveries, race, replay, SQLite accounting", async t => {
  await quotes(endpoints);
  const start = count, before = settles();
  for (const e of endpoints) {
    selectFixture(e);
    const input = nonDefaults[e.toolName];
    assert.notDeepEqual(input, e.exampleInput);
    const quote = offers.get(e), payment = proof(quote);
    const result = await http(e, input, payment);
    assert.equal(result.status, 200, e.path + ": " + result.body?.error);
    headers(result);
    paidResult(e, result.body, unpack(result.headers["payment-response"]));
    checkObservation(e, result.body.data);
    const m = await tool(e, input, proof(mcpOffers.get(e)));
    assert.ok(!m.isError, e.path + ": " + m.structuredContent?.error);
    paidResult(e, m.structuredContent, m._meta["x402/payment-response"]);
    checkObservation(e, m.structuredContent.data);
    assert.deepEqual(JSON.parse(m.content[0].text), m.structuredContent);
    const recent = mock.state.requests.slice(-4);
    assert.equal(recent.length, 4);
    for (const req of recent) assert.deepEqual(req.paymentRequirements, quote.accepts[0]);
    assert.deepEqual(recent[0], recent[1]);
    assert.deepEqual(recent[2], recent[3]);
  }
  assert.equal(settles() - before, 20);
  for (const e of intel) {
    selectFixture(e);
    const p = proof(offers.get(e)), n = settles(), args = nonDefaults[e.toolName];
    const race = await Promise.all(Array.from({ length: 4 }, () => http(e, args, p)));
    const fulfilled = race.find(r => r.status === 200);
    assert.ok(fulfilled, e.path + " lost race");
    assert.ok(race.every(r => r.status === 200 || r.status === 409 ||
      (r.status === 503 && r.body.error === "payment_already_reserved")));
    assert.equal(settles(), n+1);
    const beforeReplay = traffic();
    const replay = await http(e, args, p);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, fulfilled.body);
    const conflict = await http(e, e.exampleInput, p);
    assert.equal(conflict.status, 409);
    assert.deepEqual(traffic(), beforeReplay);
  }
  mock.state.baseReply = null;
  assert.deepEqual(mock.state.unexpected, []);
  const delta = settles()-before;
  assert.equal(delta, 22);
  await app.stop();
  app = undefined;
  const dbRoot = path.join(dir, "db");
  const dbFile = (await readdir(dbRoot, { recursive: true })).find(p => p.endsWith(".sqlite"));
  const db = new DatabaseSync(path.join(dbRoot, dbFile), { readOnly: true });
  try {
    const rows = db.prepare("SELECT endpoint, settle_ok, revenue_micro FROM endpoint_metrics").all();
    for (const e of endpoints) {
      const row = rows.find(r => r.endpoint === e.path);
      const expected = intel.includes(e) ? 3 : 2;
      assert.equal(row.settle_ok, expected);
      assert.equal(row.revenue_micro, Number(e.priceMicro) * expected);
    }
  } finally { db.close(); }
  app = await runtime(dir, mock.port);
  t.diagnostic("Meso: " + (count-start) + " loopback calls, 20 verified deliveries, 2 four-way races, " + delta + " mock settlements, 10 SQLite totals matched");
});

test("Pass 3 Micro — invalid signed inputs, tampering, SSRF, XSS, headers and unavailable providers fail closed", async t => {
  await quotes(endpoints);
  const start = count, initial = traffic();
  const [watch, flow] = intel;
  const unsafe = "<img src=x onerror=alert(1)>";
  const privateUrl = "http://" + [169,254,169,254].join(".") + "/latest/meta-data/";
  const invalid = [
    ...endpoints.map(e => [e, { ...e.exampleInput, rpcUrl: privateUrl }]),
    ...["", "0xdead", addr("0"), token + "\n", unsafe, "https://localhost", privateUrl]
      .flatMap(value => [[watch, { token: value }], [watch, { token, holder: value }],
        [flow, { ...flowInput, addresses: [value] }]]),
    [watch, { token, expectedFingerprint: unsafe }],
    [flow, { ...flowInput, addresses: [a, a] }],
    [flow, { ...flowInput, addresses: [] }],
    [flow, { ...flowInput, blockCount: 101 }],
    [flow, { ...flowInput, blockCount: 1.1 }],
    [flow, { ...flowInput, expectedNetMicro: "1e2" }],
    [flow, { ...flowInput, expectedNetMicro: 1 }],
    [flow, { ...flowInput, endBlock: 3 }],
    [endpoints[5], { domain: "metadata.google.internal" }],
    [endpoints[6], { domain: "localhost" }]
  ];
  for (const [e, args] of invalid) {
    const r = await http(e, args, proof(offers.get(e)));
    assert.equal(r.status, 400, e.path);
    headers(r);
    assert.equal(r.body.data, undefined);
    assert.equal(r.headers["payment-response"], undefined);
    assert.ok(!JSON.stringify(r.body).includes(unsafe));
    const m = await tool(e, args, proof(mcpOffers.get(e)));
    assert.equal(m.isError, true, e.path);
    assert.equal(m.structuredContent.data, undefined);
    assert.equal(m._meta, undefined);
    assert.ok(!JSON.stringify(m).includes(unsafe));
  }
  for (const e of intel) {
    const p = proof(offers.get(e));
    p.payload.authorization.value = p.accepted.amount = "5000";
    assert.equal((await http(e, e.exampleInput, p)).status, 402);
    const m = proof(mcpOffers.get(e));
    m.accepted.network = "eip155:1";
    assert.equal((await tool(e, e.exampleInput, m)).structuredContent.error, "invalid_payload");
    const badHost = await call(e.path, e.method, undefined, {}, "https://wrong.test");
    assert.equal(badHost.status, 421);
    const preflight = await call(e.path, "OPTIONS");
    headers(preflight);
    assert.equal(preflight.status, 200);
    assert.match(preflight.headers["access-control-allow-headers"], /payment-signature/);
  }
  const duplicate = await call(watch.path + "?token=" + token + "&token=" + token, "GET", undefined, auth(proof(offers.get(watch))));
  assert.equal(duplicate.status, 400);
  for (const data of ["{", "x".repeat(16385), '{"__proto__":{"polluted":true}}']) {
    assert.equal((await call(flow.path, "POST", data, auth(proof(offers.get(flow))))).status, 400);
  }
  const html = await call("/?q=" + encodeURIComponent(unsafe), "GET", undefined, { accept: "text/html" });
  headers(html);
  assert.ok(!html.body.includes(unsafe));
  publicOnly(html.body);
  const reflected = await call("/mcp", "POST", { id: 12, jsonrpc: "2.0", method: "tools/call", params: { name: unsafe } });
  assert.equal(reflected.body.error.code, -32602);
  assert.ok(!JSON.stringify(reflected.body).includes(unsafe));
  assert.deepEqual(traffic(), initial);

  for (const e of intel) {
    const forged = proof(offers.get(e));
    forged.payload.signature = "0x01";
    const before = traffic();
    const rejected = await http(e, e.exampleInput, forged);
    assert.equal(rejected.status, 402);
    assert.equal(rejected.body.error, "payment_invalid");
    assert.deepEqual(mock.state.calls.slice(before[0]), ["/verify"]);
    assert.equal(mock.state.rpcCalls.length, before[1]);
    const verifyBefore = mock.state.calls.length;
    mock.state.baseReply = e === watch
      ? q => snapshotReply(q, { chain: "0x1" })
      : q => flowReply(q, { mutateLogs: () => [] });
    const failed = await http(e, e.exampleInput, proof(offers.get(e)));
    headers(failed);
    assert.equal(failed.status, 503);
    assert.equal(failed.body.error, "product_unavailable");
    assert.equal(failed.body.data, undefined);
    assert.equal(failed.headers["payment-response"], undefined);
    const m = await tool(e, e.exampleInput, proof(mcpOffers.get(e)));
    assert.equal(m.isError, true);
    assert.equal(m.structuredContent.error, "product_unavailable");
    assert.equal(m._meta, undefined);
    assert.deepEqual(mock.state.calls.slice(verifyBefore), ["/verify", "/verify"]);
  }
  mock.state.baseReply = null;
  assert.deepEqual(mock.state.unexpected, []);
  assert.equal(mock.state.calls.slice(initial[0]).filter(p => p === "/settle").length, 0);
  t.diagnostic("Micro: " + (count-start) + " loopback calls, " + invalid.length + " invalid cases × 2 transports, 0 settlements, 0 unexpected destinations");
});
