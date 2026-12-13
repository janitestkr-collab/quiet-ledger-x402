import type { Endpoint } from "./index.ts";
import { BASE, USDC } from "../protocol.ts";
import { object, type Schema } from "../schema.ts";
import { array, choice, integer, InvalidProductInput, string } from "./fields.ts";
import { padAddress32 } from "./base-rpc.ts";
import { blockTag, call, nonzeroAddress, withSnapshot, word, type ReadBatch } from "./base-snapshot.ts";

// bytes32(uint256(keccak256("eip1967.proxy.<field>")) - 1)
const slots = [
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
  "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50"
];
const digest: Schema = { type: "string", pattern: "^[0-9a-f]{64}$", maxLength: 64 };
const input = object({ token: nonzeroAddress, holder: nonzeroAddress, expectedFingerprint: digest }, ["token"]);

function addressWord(raw: unknown, keepZero = false) {
  if (raw === undefined) return "";
  const hex = word(raw);
  if (!/^0x0{24}/.test(hex)) throw Error("invalid_address_word");
  return !keepZero && BigInt(hex) === 0n ? "" : "0x" + hex.slice(-40);
}
async function sha(bytes: Uint8Array) {
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(buf), n => n.toString(16).padStart(2, "0")).join("");
}
async function runtimeHash(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 98_306 || raw.length % 2 || !/^0x[0-9a-f]*$/i.test(raw)) {
    throw Error("invalid_runtime");
  }
  if (raw === "0x") return "";
  const bytes = new Uint8Array((raw.length - 2) / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(raw.slice(2 * i + 2, 2 * i + 4), 16);
  return sha(bytes);
}

async function proxyDetails(read: ReadBatch, tag: string, direct: string, beacon: string) {
  let implementation = direct, beaconSha256 = "";
  if (beacon) {
    // EIP-1967 beacon resolution is relevant only when the direct slot is empty.
    const [code, result] = await read([{ method: "eth_getCode", params: [beacon, tag] },
      ...(!direct ? [call(beacon, "0x5c60da1b", tag, true)] : [])]);
    beaconSha256 = await runtimeHash(code);
    if (!direct) implementation = addressWord(result);
  }
  const implementationSha256 = implementation
    ? await runtimeHash((await read([{ method: "eth_getCode", params: [implementation, tag] }]))[0]) : "";
  return { implementation, implementationSha256, beaconSha256 };
}

async function inspectToken(args: Record<string, unknown>) {
  const token = String(args.token).toLowerCase(), holder = String(args.holder ?? "").toLowerCase();
  return withSnapshot("latest", undefined, async (read, block) => {
    const tag = blockTag(block.number);
    const [code, directSlot, adminSlot, beaconSlot, rawOwner, rawPaused, rawDecimals, rawSupply, rawBalance] = await read([
      { method: "eth_getCode", params: [token, tag] },
      ...slots.map(slot => ({ method: "eth_getStorageAt" as const, params: [token, slot, tag] })),
      call(token, "0x8da5cb5b", tag, true), call(token, "0x5c975abb", tag, true),
      call(token, "0x313ce567", tag, true), call(token, "0x18160ddd", tag, true),
      ...(holder ? [call(token, "0x70a08231" + padAddress32(holder), tag, true)] : [])
    ]);
    const codeSha256 = await runtimeHash(code);
    if (!codeSha256) throw new InvalidProductInput("token_has_no_code");
    const direct = addressWord(directSlot), admin = addressWord(adminSlot), beacon = addressWord(beaconSlot);
    const proxy = await proxyDetails(read, tag, direct, beacon);
    const owner = addressWord(rawOwner, true);
    const pausedValue = rawPaused === undefined ? -1n : BigInt(word(rawPaused));
    const decimals = rawDecimals === undefined ? -1 : Number(BigInt(word(rawDecimals)));
    if (pausedValue > 1n || decimals > 255) throw Error("invalid_abi_value");
    const paused = pausedValue < 0n ? "unknown" : pausedValue ? "yes" : "no";
    const supply = rawSupply === undefined ? undefined : BigInt(word(rawSupply));
    const balance = rawBalance === undefined ? undefined : BigInt(word(rawBalance));
    const holderShareBps = supply && balance !== undefined && balance <= supply
      ? Number(balance * 10_000n / supply) : -1;
    // Exclude block, provider, supply and balances so periodic checks compare the same control surface.
    const controls = { chain: BASE, token, codeSha256, admin, beacon, ...proxy, owner, paused, decimals };
    const fingerprint = await sha(new TextEncoder().encode(JSON.stringify(controls)));
    const comparison = !args.expectedFingerprint ? "not_supplied" :
      args.expectedFingerprint === fingerprint ? "match" : "changed";
    const signals: string[] = [];
    if (comparison === "changed") signals.push("fingerprint_changed");
    if (direct) signals.push("implementation_slot_set");
    if (admin) signals.push("admin_slot_set");
    if (beacon) signals.push("beacon_slot_set");
    if (beacon && direct) signals.push("both_proxy_slots_set");
    if (beacon && !proxy.implementation) signals.push("beacon_unresolved");
    if (proxy.implementation && !proxy.implementationSha256) signals.push("implementation_has_no_code");
    signals.push(!owner ? "owner_unknown" : BigInt(owner) === 0n ? "zero_owner" : "owner_reported");
    if (paused === "yes") signals.push("paused");
    if (paused === "unknown") signals.push("pause_unknown");
    if (supply === undefined || decimals === -1) signals.push("partial_token_metadata");
    if (holder && holderShareBps === -1) signals.push("holder_share_unknown");
    return {
      ...controls, blockNumber: block.number, blockHash: block.hash, blockTimestamp: block.timestamp,
      totalSupplyRaw: supply?.toString() ?? "", holder, holderBalanceRaw: balance?.toString() ?? "",
      holderShareBps, fingerprint, comparison, signals
    };
  });
}

export const tokenDiligence: Endpoint = {
  path: "/v1/base/token-diligence", method: "GET", name: "Base Token Controls & Upgrade Watch",
  priceMicro: "3000",
  description: "Use when an agent monitors Base ERC-20 runtime, EIP-1967 implementation, admin or beacon changes, owner and pause signals. Compare a prior fingerprint and optionally measure a holder's share. No trade simulation or safety verdict.",
  tags: ["base", "erc20", "proxy-upgrade", "token-risk", "owner"],
  examples: ["Did this Base token's proxy implementation or pause state change?", "What fraction of supply does this address hold?"],
  inputSummary: "token (nonzero Base address), optional holder and expectedFingerprint (64 lowercase hex characters)",
  outputSummary: "Pinned block and runtime SHA-256, proxy slots and logic hash, owner, pause state, supply, holder share in bps and control fingerprint. Empty optional values or -1 mean unavailable. A zero owner does not rule out other controllers.",
  source: "base:public-rpc/token-controls", version: "ql-base-controls-v1",
  input,
  output: object({
    chain: choice(BASE), token: nonzeroAddress, blockNumber: integer(Number.MAX_SAFE_INTEGER),
    blockHash: string(66,66), blockTimestamp: integer(Number.MAX_SAFE_INTEGER),
    codeSha256: digest, admin: string(42), beacon: string(42), beaconSha256: string(64),
    implementation: string(42), implementationSha256: string(64), owner: string(42),
    paused: choice("yes","no","unknown"), decimals: integer(255,-1), totalSupplyRaw: string(78),
    holder: string(42), holderBalanceRaw: string(78), holderShareBps: integer(10000,-1),
    fingerprint: digest, comparison: choice("not_supplied","match","changed"), signals: array(string(40), 12),
    rpcSource: string(64,1)
  }),
  exampleInput: { token: USDC, holder: "0x" + "c".repeat(40) },
  exampleOutput: {
    chain: BASE, token: USDC.toLowerCase(), blockNumber: 68, blockHash: "0x" + "1".repeat(64),
    blockTimestamp: 1767225600, codeSha256: "33d34248ed4f2b6266d6fc2f4fa6be82f843c439534b3ac929e88f252292e23a",
    admin: "0x" + "7".repeat(40), beacon: "", beaconSha256: "", implementation: "0x" + "6".repeat(40),
    implementationSha256: "b32fda8337e9a70666eb44a0e9bd3e5639aae28459d5f6b472cdd7a479b46c7a",
    owner: "0x" + "b".repeat(40), paused: "no", decimals: 6, totalSupplyRaw: "1000000",
    holder: "0x" + "c".repeat(40), holderBalanceRaw: "127899", holderShareBps: 1278,
    fingerprint: "fdf30d257bda26e0aae111633c593993dab9e120db1314d0874ff069a3fd2e3d", comparison: "not_supplied",
    signals: ["implementation_slot_set", "admin_slot_set", "owner_reported"], rpcSource: "mainnet.base.org"
  },
  exampleSha256: "e76d02006483bb0b5ffbc65a6ae127655f076b54fecd36bef82f0b52c9379bfe",
  run: inspectToken
};
