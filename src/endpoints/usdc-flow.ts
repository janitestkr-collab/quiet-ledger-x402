import type { Endpoint } from "./index.ts";
import { address, BASE, USDC } from "../protocol.ts";
import { object, record, type Schema } from "../schema.ts";
import { InvalidProductInput, array, choice, integer, string } from "./fields.ts";
import { padAddress32 } from "./base-rpc.ts";
import { blockRead, blockTag, call, nonzeroAddress, parseBlock, quantity, withSnapshot, word } from "./base-snapshot.ts";

const transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const maxWallets = 5, maxBlocks = 100, maxRows = 128, maxPeers = 12;
const input = object({
  addresses: { type: "array", items: nonzeroAddress, minItems: 1, maxItems: maxWallets, uniqueItems: true },
  blockCount: integer(maxBlocks, 1), endBlock: integer(Number.MAX_SAFE_INTEGER, 1),
  expectedNetMicro: { type: "string", maxLength: 79, pattern: "^(?:0|-?[1-9][0-9]{0,77})$" }
}, ["addresses", "blockCount"]);

function validateInput(args: Record<string, unknown>) {
  const wallets = (args.addresses as string[]).map(s => s.toLowerCase());
  if (new Set(wallets).size !== wallets.length) throw new InvalidProductInput("duplicate_address");
  if (args.endBlock !== undefined && Number(args.endBlock) < Number(args.blockCount)) {
    throw new InvalidProductInput("invalid_block_range");
  }
}

function topicAddress(raw: unknown) {
  const hex = word(raw);
  if (!/^0x0{24}/.test(hex)) throw Error("invalid_address_topic");
  return "0x" + hex.slice(-40);
}

// A transfer between watched accounts appears in both filters. Require both legs, then count it once.
function transfers(sides: unknown[], group: Set<string>, from: number, to: number, endHash: string) {
  const events = new Map<string, { sender: string; recipient: string; value: bigint; block: number; hash: string; mask: number }>();
  const positions = new Map<string, string>(), hashes = new Map<number, string>([[to, endHash]]);
  for (const [side, logs] of sides.entries()) {
    if (!Array.isArray(logs) || logs.length > maxRows) throw Error("invalid_log_window");
    for (const entry of logs) {
      if (!record(entry) || entry.removed !== false || typeof entry.address !== "string" ||
          !address.test(entry.address) || entry.address.toLowerCase() !== USDC.toLowerCase() ||
          !Array.isArray(entry.topics) || entry.topics.length !== 3 || word(entry.topics[0]) !== transfer) {
        throw Error("invalid_transfer");
      }
      const sender = topicAddress(entry.topics[1]), recipient = topicAddress(entry.topics[2]);
      const block = quantity(entry.blockNumber), hash = word(entry.blockHash);
      const tx = word(entry.transactionHash), index = quantity(entry.logIndex), value = BigInt(word(entry.data));
      const key = tx + "/" + index, position = block + "/" + index;
      if (!group.has(side === 0 ? sender : recipient) || block < from || block > to ||
          !BigInt(tx) || !BigInt(hash) || (hashes.has(block) && hashes.get(block) !== hash) ||
          (positions.has(position) && positions.get(position) !== tx)) throw Error("unrelated_transfer");
      hashes.set(block, hash);
      positions.set(position, tx);
      const prior = events.get(key);
      if (prior && (prior.sender !== sender || prior.recipient !== recipient || prior.value !== value ||
          prior.block !== block || prior.hash !== hash)) throw Error("conflicting_transfer");
      events.set(key, { sender, recipient, value, block, hash, mask: (prior?.mask ?? 0) | (1 << side) });
    }
  }
  return events;
}

function aggregate(events: ReturnType<typeof transfers>, wallets: string[], balances: unknown[]) {
  let incoming = 0n, outgoing = 0n, internal = 0n, self = 0n;
  const changes = new Map(wallets.map(w => [w, 0n]));
  const peers = new Map<string, { incoming: bigint; outgoing: bigint }>();
  for (const { sender, recipient, value, mask } of events.values()) {
    const debit = changes.has(sender), credit = changes.has(recipient);
    if (debit) changes.set(sender, changes.get(sender)! - value);
    if (credit) changes.set(recipient, changes.get(recipient)! + value);
    if (debit && credit) {
      if (mask !== 3) throw Error("incomplete_internal_transfer");
      if (sender === recipient) self += value;
      else internal += value;
      continue;
    }
    const peer = debit ? recipient : sender;
    const totals = peers.get(peer) ?? { incoming: 0n, outgoing: 0n };
    if (debit) { totals.outgoing += value; outgoing += value; }
    else { totals.incoming += value; incoming += value; }
    peers.set(peer, totals);
  }

  const rows = wallets.map((wallet, i) => {
    const opening = BigInt(word(balances[2*i])), closing = BigInt(word(balances[2*i+1]));
    const net = closing - opening;
    if (net !== changes.get(wallet)) throw Error("unreconciled_wallet");
    return { address: wallet, openingMicro: String(opening), closingMicro: String(closing), netMicro: String(net) };
  });
  const ranked = [...peers].sort(([a, x], [b, y]) => {
    const diff = x.incoming + x.outgoing - y.incoming - y.outgoing;
    return diff === 0n ? (a < b ? -1 : a === b ? 0 : 1) : diff > 0n ? -1 : 1;
  });
  let otherIn = incoming, otherOut = outgoing;
  const counterparties = ranked.slice(0, maxPeers).map(([peer, totals]) => {
    otherIn -= totals.incoming;
    otherOut -= totals.outgoing;
    return { address: peer, inMicro: String(totals.incoming), outMicro: String(totals.outgoing),
      netMicro: String(totals.incoming - totals.outgoing) };
  });
  return {
    transferCount: events.size, externalInMicro: String(incoming), externalOutMicro: String(outgoing),
    internalMicro: String(internal), selfMicro: String(self), netMicro: String(incoming - outgoing),
    wallets: rows, counterpartyCount: peers.size, counterparties, otherInMicro: String(otherIn),
    otherOutMicro: String(otherOut)
  };
}

async function reconcile(args: Record<string, unknown>) {
  const wallets = (args.addresses as string[]).map(s => s.toLowerCase());
  const topics = wallets.map(w => "0x" + padAddress32(w));
  const expected = String(args.expectedNetMicro ?? "");
  return withSnapshot("finalized", args.endBlock as number | undefined, async (read, block) => {
    const before = block.number - Number(args.blockCount);
    if (before < 0) throw new InvalidProductInput("invalid_block_range");
    const start = blockTag(before), end = blockTag(block.number);
    const filter = { address: USDC, fromBlock: blockTag(before + 1), toBlock: end };
    const [initial, outgoing, incoming, ...balances] = await read([
      blockRead(start),
      { method: "eth_getLogs", params: [{ ...filter, topics: [transfer, topics, null] }] },
      { method: "eth_getLogs", params: [{ ...filter, topics: [transfer, null, topics] }] },
      ...wallets.flatMap(w => [start, end].map(tag => call(USDC, "0x70a08231" + padAddress32(w), tag)))
    ]);
    const opening = parseBlock(initial, before);
    const events = transfers([outgoing, incoming], new Set(wallets), before + 1, block.number, block.hash);
    const totals = aggregate(events, wallets, balances);
    const delta = expected ? String(BigInt(totals.netMicro) - BigInt(expected)) : "";
    return {
      chain: BASE, token: USDC, fromBlock: before + 1, openingBlockHash: opening.hash,
      toBlock: block.number, toBlockHash: block.hash, blockTimestamp: block.timestamp, ...totals,
      expectedNetMicro: expected, deltaMicro: delta, comparison: !expected ? "not_supplied" : delta === "0" ? "match" : "mismatch"
    };
  });
}

const amount: Schema = { type: "string", maxLength: 82, pattern: "^(?:0|-?[1-9][0-9]*)$" };
const demoA = "0x" + "1".repeat(40), demoB = "0x" + "2".repeat(40);
export const usdcFlow: Endpoint = {
  path: "/v1/base/usdc-flow-reconcile", method: "POST", priceMicro: "100000",
  name: "Base USDC Multi-Wallet Flow Reconciliation",
  description: "Use when an agent reconciles Base USDC across 1-5 wallets over 1-100 finalized blocks. Deduplicate Transfer logs, isolate internal and self transfers, check each balance delta and compare expected net inflow.",
  tags: ["base", "usdc", "net-flow", "reconciliation", "treasury"],
  examples: ["How much USDC entered these wallets from outside our group?", "Reconcile the last 50 finalized blocks with our expected net amount."],
  inputSummary: "addresses (1-5 distinct nonzero wallets), blockCount (1-100), optional inclusive endBlock (defaults to latest finalized) and signed integer string expectedNetMicro",
  outputSummary: "Exact micro-USDC in/out, internal and self totals, actual minus expected, wallet balances, top 12 peers by gross flow and remainder. A balance match cannot detect all offsetting omissions. Over 128 logs per direction or inconsistent data stops settlement.",
  source: "base:public-rpc/usdc-transfers-and-balances", version: "ql-base-usdc-flow-v1",
  input, validateInput, run: reconcile,
  output: object({
    chain: choice(BASE), token: choice(USDC), fromBlock: integer(Number.MAX_SAFE_INTEGER,1),
    toBlock: integer(Number.MAX_SAFE_INTEGER,1), openingBlockHash: string(66,66), toBlockHash: string(66,66),
    blockTimestamp: integer(Number.MAX_SAFE_INTEGER), transferCount: integer(maxRows * 2),
    externalInMicro: amount, externalOutMicro: amount, internalMicro: amount, selfMicro: amount, netMicro: amount,
    expectedNetMicro: string(79), deltaMicro: string(82), comparison: choice("not_supplied","match","mismatch"),
    wallets: array(object({ address: nonzeroAddress, openingMicro: amount, closingMicro: amount, netMicro: amount }), maxWallets),
    counterpartyCount: integer(maxRows * 2),
    counterparties: array(object({ address: string(42,42), inMicro: amount, outMicro: amount, netMicro: amount }), maxPeers),
    otherInMicro: amount, otherOutMicro: amount, rpcSource: string(64,1)
  }),
  exampleInput: { addresses: [demoA, demoB], blockCount: 10, expectedNetMicro: "8000000" },
  exampleOutput: {
    chain: BASE, token: USDC, fromBlock: 59, openingBlockHash: "0x" + "3a".padStart(64,"0"),
    toBlock: 68, toBlockHash: "0x" + "44".padStart(64,"0"), blockTimestamp: 1767225600,
    transferCount: 3, externalInMicro: "10000000", externalOutMicro: "2000000", internalMicro: "7000000",
    selfMicro: "0", netMicro: "8000000", expectedNetMicro: "8000000", deltaMicro: "0", comparison: "match",
    wallets: [
      { address: demoA, openingMicro: "100000000", closingMicro: "103000000", netMicro: "3000000" },
      { address: demoB, openingMicro: "100000000", closingMicro: "105000000", netMicro: "5000000" }
    ],
    counterpartyCount: 1, counterparties: [{ address: "0x" + "3".repeat(40), inMicro: "10000000", outMicro: "2000000", netMicro: "8000000" }],
    otherInMicro: "0", otherOutMicro: "0", rpcSource: "mainnet.base.org"
  },
  exampleSha256: "8dfb3b7aab1976ab4c6d1555d19748989fb48c23761428b44002d6e46d3aa10e"
};
