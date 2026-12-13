import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { endpoints } from "../src/endpoints/index.ts";
import { BASE_RPCS } from "../src/endpoints/base-rpc.ts";
import { InvalidProductInput } from "../src/endpoints/fields.ts";
import { matches } from "../src/schema.ts";
import { prepare } from "../src/product.ts";
import {
  addr, word, token, owner, holder, admin, implementation, beacon, blockHash, selectors,
  snapshotReply, a, b, c, log, sampleLogs, flowInput, flowReply
} from "./base-fixture.mjs";

const watch = "/v1/base/token-diligence", reconcile = "/v1/base/usdc-flow-reconcile";
function route(path) {
  const e = endpoints.find(ep => ep.path === path);
  assert.ok(e, "missing payable " + path);
  return e;
}
const hash = hex => createHash("sha256").update(Buffer.from(hex.slice(2), "hex")).digest("hex");

function mockRpc(t, handler) {
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const raw = JSON.parse(options.body);
    const requests = Array.isArray(raw) ? raw : [raw];
    seen.push({ url, options, requests });
    const reply = await handler(requests, url, Array.isArray(raw), options);
    if (reply instanceof Response) return reply;
    return Response.json(Array.isArray(raw) ? reply.toReversed() : reply[0]);
  });
  t.after(() => {
    for (const { url, options, requests } of seen) {
      assert.ok(BASE_RPCS.some(e => e.url === url));
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "manual");
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(new Headers(options.headers).get("authorization"), null);
      assert.equal(new Headers(options.headers).get("payment-signature"), null);
      assert.ok(requests.every(q => ["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_getStorageAt",
        "eth_getLogs", "eth_call"].includes(q.method)));
    }
  });
  return seen;
}
const simulate = (t, responder, settings = {}) => mockRpc(t,
  requests => requests.map(req => responder(req, settings)));

test("new products reject bad shapes, zero addresses, ambiguous ranges and duplicate wallets", () => {
  const first = route(watch), second = route(reconcile);
  assert.equal(first.method, "GET");
  assert.equal(first.priceMicro, "3000");
  assert.equal(second.method, "POST");
  assert.equal(second.priceMicro, "100000");
  const valid = (ep, args) => {
    if (!matches(ep.input, args)) return false;
    try { ep.validateInput?.(args); return true; }
    catch (err) { assert.ok(err instanceof InvalidProductInput); return false; }
  };
  for (const ep of [first, second]) assert.ok(valid(ep, ep.exampleInput));
  for (const bad of ["", addr("0"), "0x1234", "0x" + "a".repeat(41), token + "\n", "https://bad.test", "<script>", 42]) {
    assert.ok(!valid(first, { token: bad }));
    assert.ok(!valid(first, { token, holder: bad }));
    assert.ok(!valid(second, { ...flowInput, addresses: [bad] }));
  }
  for (const bad of [{ expectedFingerprint: word(1) }, { url: "https://bad.test" }]) {
    assert.ok(!valid(first, { token, ...bad }));
  }
  for (const bad of [{ addresses: [] }, { addresses: [token, "0x" + token.slice(2).toUpperCase()] },
    { addresses: [a,b,c,token,owner,holder] }, { blockCount: 101 }, { blockCount: 0 }, { blockCount: 1.5 },
    { endBlock: 9 }, { endBlock: 1e25 }, { expectedNetMicro: "-0" }, { expectedNetMicro: "03" },
    { expectedNetMicro: "0.1" }, { expectedNetMicro: "1e6" }, { rpc: "https://bad.test" }]) {
    assert.ok(!valid(second, { ...flowInput, ...bad }), JSON.stringify(bad));
  }
});

test("token diligence reads a single Base block, hashes bytecode and separates administrative drift from balances", async t => {
  const ep = route(watch);
  const opts = {};
  const seen = simulate(t, snapshotReply, opts);
  const report = (await prepare(ep, { token, holder })).data;
  assert.equal(report.chain, "eip155:8453");
  assert.equal(report.blockHash, blockHash);
  assert.equal(report.blockNumber, 68);
  assert.equal(report.owner, owner);
  assert.equal(report.admin, admin);
  assert.equal(report.implementation, implementation);
  assert.equal(report.beacon, "");
  assert.equal(report.paused, "no");
  assert.equal(report.codeSha256, hash("0x60016000"));
  assert.equal(report.implementationSha256, hash("0x610001"));
  assert.equal(report.decimals, 6);
  assert.equal(report.totalSupplyRaw, "1000000");
  assert.equal(report.holderBalanceRaw, "127899");
  assert.equal(report.holderShareBps, 1278);
  assert.equal(report.comparison, "not_supplied");
  assert.match(report.fingerprint, /^[a-f0-9]{64}$/);
  const reads = seen.flatMap(x => x.requests);
  assert.equal(reads.filter(q => q.method === "eth_getBlockByNumber").length, 2);
  assert.ok(reads.some(q => q.method === "eth_chainId"));
  opts.holding = 333n; opts.supply = 555n;
  const args = { token, expectedFingerprint: report.fingerprint };
  assert.equal((await ep.run(args)).comparison, "match");
  for (const [field, value] of [["logic", "0xabcd"], ["owner", 0], ["paused", 1], ["code", "0x02"]]) {
    opts[field] = value;
    const changed = await ep.run(args);
    assert.equal(changed.comparison, "changed");
    assert.ok(changed.signals.includes("fingerprint_changed"));
    if (field === "paused") assert.ok(changed.signals.includes("paused"));
    delete opts[field];
  }
});

test("beacon proxies resolve logic, unsupported optional getters stay unknown, zero supply has no ratio", async t => {
  const ep = route(watch);
  const opts = { slots: { implementation: 0, beacon }, reverts: [selectors.owner], missing: [selectors.paused],
    holding: 0, supply: 0 };
  simulate(t, snapshotReply, opts);
  const data = (await prepare(ep, { token, holder })).data;
  assert.equal(data.beacon, beacon);
  assert.equal(data.beaconSha256, hash("0x6080"));
  assert.equal(data.implementation, implementation);
  assert.equal(data.owner, "");
  assert.equal(data.paused, "unknown");
  assert.equal(data.holderShareBps, -1);
  assert.ok(data.signals.includes("owner_unknown"));
  assert.ok(data.signals.includes("pause_unknown"));
  opts.slots = { implementation: 0, admin: 0 };
  opts.reverts = [];
  opts.owner = 0;
  const direct = await ep.run({ token });
  assert.equal(direct.owner, addr("0"));
  assert.equal(direct.implementation, "");
  assert.equal(direct.holderBalanceRaw, "");
  assert.equal(direct.holderShareBps, -1);
  opts.code = "0x";
  await assert.rejects(ep.run({ token }), InvalidProductInput);
});

test("RPC fallback retries the complete snapshot on throttling, timeout or wrong chain and supports single calls", async t => {
  const ep = route(watch);
  const seen = mockRpc(t, (batch, url, isBatch) => {
    if (url === BASE_RPCS[0].url) throw new DOMException("timed out", "TimeoutError");
    if (url === BASE_RPCS[1].url) return new Response("", { status: 429 });
    if (url === BASE_RPCS[2].url) return batch.map(q => snapshotReply(q, { chain: "0x1" }));
    if (isBatch) return new Response("", { status: 400 });
    return batch.map(q => snapshotReply(q));
  });
  assert.equal((await ep.run({ token })).rpcSource, BASE_RPCS[3].label);
  assert.ok(seen.length <= 36);
});

test("stale, inconsistent, overlong, malformed or ambiguous RPC replies never become paid token reports", async t => {
  const ep = route(watch);
  let kind;
  const seen = mockRpc(t, batch => {
    if (kind === "redirect") return new Response(null, { status: 302, headers: { location: "https://bad.test" } });
    if (kind === "oversize") return new Response(" ".repeat(524288) + "[]");
    const data = batch.map(q => snapshotReply(q, {
      timestamp: Math.floor(Date.now()/1000) + (kind === "future" ? 600 : kind === "old" ? -900 : 0),
      reorg: kind === "reorg", code: kind === "hex" ? "0xf" : undefined, paused: kind === "bool" ? 2 : 0
    }));
    if (kind === "wrongId") data[0].id = -1;
    if (kind === "duplicate" && data.length > 1) data[1].id = data[0].id;
    if (kind === "missing") delete data[0].result;
    if (kind === "version") data[0].jsonrpc = "1.0";
    if (kind === "provider" && batch.some(q => q.params[0]?.data === selectors.owner)) {
      const idx = batch.findIndex(q => q.params[0]?.data === selectors.owner);
      data[idx] = { jsonrpc: "2.0", id: data[idx].id, error: { code: -32005, message: "quota" } };
    }
    return data;
  });
  for (kind of ["old","future","reorg","hex","bool","wrongId","duplicate","missing","version","provider","redirect","oversize"]) {
    const start = seen.length;
    await assert.rejects(prepare(ep, { token }), /product_unavailable/, kind);
    assert.ok(seen.length > start && seen.length - start <= 36);
  }
});

test("USDC flow cancels internal transfers, keeps different logs of one transaction and checks actual per-wallet balances", async t => {
  const ep = route(reconcile);
  const opts = { mutateLogs: logs => [...logs, ...logs] };
  const seen = simulate(t, flowReply, opts);
  const report = (await prepare(ep, flowInput)).data;
  assert.equal(report.fromBlock, 59);
  assert.equal(report.toBlock, 68);
  assert.equal(report.toBlockHash, word(68));
  assert.equal(report.transferCount, 3);
  assert.equal(report.externalInMicro, "10000000");
  assert.equal(report.externalOutMicro, "2000000");
  assert.equal(report.internalMicro, "7000000");
  assert.equal(report.netMicro, "8000000");
  assert.equal(report.comparison, "match");
  assert.equal(report.deltaMicro, "0");
  assert.equal(report.counterpartyCount, 1);
  assert.deepEqual(report.counterparties, [{ address: c, inMicro: "10000000", outMicro: "2000000", netMicro: "8000000" }]);
  assert.deepEqual(report.wallets.map(w => [w.address, w.openingMicro, w.closingMicro, w.netMicro]),
    [[a, "100000000", "103000000", "3000000"], [b, "100000000", "105000000", "5000000"]]);
  assert.equal(seen.flatMap(x => x.requests).filter(q => q.method === "eth_getLogs").length, 2);
  const changed = await ep.run({ ...flowInput, expectedNetMicro: "-1", endBlock: 67 });
  assert.equal(changed.comparison, "mismatch");
  assert.equal(changed.deltaMicro, "8000001");
  assert.equal(changed.fromBlock, 58);
  assert.equal(changed.toBlock, 67);
  await assert.rejects(ep.run({ ...flowInput, endBlock: 69 }), InvalidProductInput);
});

test("USDC flow preserves high precision, isolates self transfers and bounds the counterparty list", async t => {
  const ep = route(reconcile);
  const big = 10n ** 35n;
  const opts = { logs: [log(a,a,12345,0), log(a,c,big,1)], initial: big + 1n };
  simulate(t, flowReply, opts);
  const report = (await prepare(ep, { addresses: [a], blockCount: 3 })).data;
  assert.equal(report.netMicro, String(-big));
  assert.equal(report.internalMicro, "0");
  assert.equal(report.selfMicro, "12345");
  assert.equal(report.comparison, "not_supplied");
  assert.equal(report.deltaMicro, "");
  opts.logs = [];
  const none = await ep.run(flowInput);
  assert.equal(none.transferCount, 0);
  assert.equal(none.netMicro, "0");
  assert.equal(none.comparison, "mismatch");
  opts.logs = Array.from({ length: 20 }, (_, i) => log("0x" + (i+1).toString(16).padStart(40,"0"),a,i+1,i));
  const many = (await prepare(ep, flowInput)).data;
  assert.equal(many.counterpartyCount, 20);
  assert.equal(many.counterparties.length, 12);
  assert.equal(many.counterparties[0].inMicro, "20");
  assert.equal(many.externalInMicro, "210");
  assert.equal(many.otherInMicro, "36");
});

test("USDC flow fails closed on mismatched balance, missing internal leg, unrelated, removed or contradictory events", async t => {
  const ep = route(reconcile);
  const opts = {};
  simulate(t, flowReply, opts);
  for (const mutate of [
    logs => [],
    (logs, slot) => slot === 1 ? logs.slice(1) : logs,
    logs => [...logs, log(a, b, 1, 1)],
    logs => [...logs, log(c, holder, 0, 84)],
    logs => [...logs, ...Array(140).fill(logs[0])],
    ...[{ address: addr("9") }, { removed: true }, { blockNumber: "0x2" }, { topics: [] }, { data: "0x3" },
        { blockHash: word(17) }, { transactionHash: "0xf" }, { logIndex: "-1" }]
      .map(change => logs => [{ ...logs[0], ...change }, ...logs.slice(1)])
  ]) {
    opts.mutateLogs = mutate;
    await assert.rejects(prepare(ep, flowInput), /product_unavailable/);
  }
  delete opts.mutateLogs;
  opts.logs = sampleLogs;
  opts.reorg = true;
  await assert.rejects(prepare(ep, flowInput), /product_unavailable/);
});
