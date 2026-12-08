import type { Endpoint } from "./index.ts";
import { BASE, USDC } from "../protocol.ts";
import { object, record } from "../schema.ts";
import { array, choice, integer, string } from "./fields.ts";
import { baseRpcBatch, formatUnits, hexToBigInt, hexToSafeInt, padAddress32, parseDecimalToMicro } from "./base-rpc.ts";

const version = "ql-base-wallet-2026.12";
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";
const DEFAULT_REQUIRED_USDC_MICRO = 5000n;

// Circle FiatTokenV2_2 (Base USDC) selectors:
// balanceOf(address) = 0x70a08231
// isBlacklisted(address) = 0xfe575a87
// allowance(address,address) = 0xdd62ed3e
const SEL_BALANCE_OF = "0x70a08231";
const SEL_IS_BLACKLISTED = "0xfe575a87";
const SEL_ALLOWANCE = "0xdd62ed3e";

export async function checkWalletReadiness(input: Record<string, unknown>) {
  const addr = String(input.address).toLowerCase();
  const spender = typeof input.spender === "string" && input.spender.length > 0 ? input.spender.toLowerCase() : "";
  const reqMicroStr = typeof input.requiredUsdcMicro === "string" ? input.requiredUsdcMicro : "";
  const minUsdcStr = typeof input.minUsdc === "string" ? input.minUsdc : "";

  const requiredMicro = reqMicroStr !== ""
    ? BigInt(reqMicroStr)
    : minUsdcStr !== ""
      ? parseDecimalToMicro(minUsdcStr)
      : DEFAULT_REQUIRED_USDC_MICRO;

  const calls = [
    { id: 1, method: "eth_getBlockByNumber", params: ["latest", false] },
    { id: 2, method: "eth_getBalance", params: [addr, "latest"] },
    { id: 3, method: "eth_getCode", params: [addr, "latest"] },
    { id: 4, method: "eth_getTransactionCount", params: [addr, "latest"] },
    { id: 5, method: "eth_call", params: [{ to: USDC, data: SEL_BALANCE_OF + padAddress32(addr) }, "latest"] },
    { id: 6, method: "eth_call", params: [{ to: USDC, data: SEL_IS_BLACKLISTED + padAddress32(addr) }, "latest"] }
  ];
  if (spender) {
    calls.push({
      id: 7,
      method: "eth_call",
      params: [{ to: USDC, data: SEL_ALLOWANCE + padAddress32(addr) + padAddress32(spender) }, "latest"]
    });
  }

  const { rpcSource, results } = await baseRpcBatch(calls);
  const block = results.get(1);
  if (!record(block)) throw new Error("invalid_block_response");
  const blockNumber = hexToSafeInt(block.number);
  const blockTimestamp = hexToSafeInt(block.timestamp);
  const ethWei = hexToBigInt(results.get(2), 0n);

  const codeRaw = results.get(3);
  if (typeof codeRaw !== "string" || !/^0x[0-9a-fA-F]*$/.test(codeRaw) || codeRaw.length % 2 !== 0) {
    throw new Error("invalid_code_response");
  }
  const codeLower = codeRaw.toLowerCase();
  const codeSizeBytes = Math.min(1_000_000, (codeLower.length - 2) / 2);
  const accountType = codeSizeBytes === 0
    ? "eoa"
    : codeLower.startsWith("0xef0100") && codeSizeBytes === 23
      ? "eip7702_delegated"
      : "contract";

  const nonce = hexToSafeInt(results.get(4));
  const usdcMicro = hexToBigInt(results.get(5), 0n);
  const usdcBlacklisted = hexToBigInt(results.get(6), 0n) !== 0n;
  const spenderAllowance = spender ? hexToBigInt(results.get(7), 0n) : 0n;

  const isZero = addr === ZERO_ADDR;
  const hasEnoughUsdc = usdcMicro >= requiredMicro;
  const shortfallMicro = hasEnoughUsdc ? 0n : requiredMicro - usdcMicro;
  const canPayX402Eip3009 = !isZero && !usdcBlacklisted && hasEnoughUsdc;
  const readyForX402 = canPayX402Eip3009 && accountType !== "contract";
  const canPayDirectGas = !isZero && ethWei > 0n;

  const reasons: string[] = [];
  if (isZero) reasons.push("zero_address");
  if (usdcBlacklisted) reasons.push("usdc_blacklisted");
  if (!hasEnoughUsdc) reasons.push("insufficient_usdc_balance");
  if (accountType === "contract") reasons.push("smart_contract_wallet_requires_erc1271_facilitator");
  if (accountType === "eip7702_delegated") reasons.push("eip7702_delegated_eoa");
  if (ethWei === 0n) reasons.push("zero_eth_gas_balance");
  if (reasons.length === 0) reasons.push("ready_for_base_usdc_x402");

  return {
    chain: BASE,
    address: addr,
    blockNumber,
    blockTimestamp,
    accountType,
    codeSizeBytes,
    nonce,
    ethBalanceWei: ethWei.toString(),
    ethBalance: formatUnits(ethWei, 18),
    usdcBalanceMicro: usdcMicro.toString(),
    usdcBalanceUsd: formatUnits(usdcMicro, 6),
    usdcBlacklisted,
    spenderAllowanceMicro: spenderAllowance.toString(),
    requiredUsdcMicro: requiredMicro.toString(),
    hasEnoughUsdc,
    shortfallUsdcMicro: shortfallMicro.toString(),
    canPayX402Eip3009,
    readyForX402,
    canPayDirectGas,
    reasons: reasons.slice(0, 8),
    rpcSource
  };
}

const exampleInput = {
  address: "0xb1b48f550a7E1Fbf618379f4C8eC4642bF953586",
  minUsdc: "0.005"
};

const exampleOutput = {
  chain: BASE,
  address: "0xb1b48f550a7e1fbf618379f4c8ec4642bf953586",
  blockNumber: 39000000,
  blockTimestamp: 1765000000,
  accountType: "eoa",
  codeSizeBytes: 0,
  nonce: 0,
  ethBalanceWei: "1000000000000000",
  ethBalance: "0.001000000000000000",
  usdcBalanceMicro: "1000000",
  usdcBalanceUsd: "1.000000",
  usdcBlacklisted: false,
  spenderAllowanceMicro: "0",
  requiredUsdcMicro: "5000",
  hasEnoughUsdc: true,
  shortfallUsdcMicro: "0",
  canPayX402Eip3009: true,
  readyForX402: true,
  canPayDirectGas: true,
  reasons: ["ready_for_base_usdc_x402"],
  rpcSource: "mainnet.base.org"
};

export const walletReadiness: Endpoint = {
  path: "/v1/base/wallet-readiness",
  method: "GET",
  name: "Base wallet x402 readiness",
  priceMicro: "5000",
  description: "Use when an agent is about to send or receive Base USDC (x402 EIP-3009 or direct transfer) and needs one live on-chain check at a cited blockNumber for ETH and USDC balances, EOA vs contract vs EIP-7702 account type, Circle USDC isBlacklisted status, optional spender allowance, and exact x402 payment readiness.",
  source: "rpc:base-mainnet/wallet-readiness",
  version,
  tags: ["x402", "base-usdc", "wallet", "blacklist", "eip7702"],
  examples: [
    "Check whether a Base wallet holds enough USDC and is not USDC-blacklisted before signing an x402 payment.",
    "Inspect whether a counterparty payTo address is an EOA, EIP-7702 delegated account, or smart contract on Base."
  ],
  inputSummary: "GET ?address=0x40hex (required) &minUsdc=0.005 (optional) &requiredUsdcMicro=5000 (optional) &spender=0x40hex (optional)",
  outputSummary: '{"data":{"chain":"eip155:8453","address":"0x...","blockNumber":"int","blockTimestamp":"int","accountType":"eoa|eip7702_delegated|contract","ethBalance":"string","usdcBalanceMicro":"string","usdcBalanceUsd":"string","usdcBlacklisted":"bool","readyForX402":"bool","reasons":"string[]","rpcSource":"string"},"provenance":{...}}',
  input: object({
    address: { type: "string", minLength: 42, maxLength: 42, pattern: "^0x[0-9a-fA-F]{40}$" },
    minUsdc: { type: "string", minLength: 0, maxLength: 20, pattern: "^(?:\\d{1,12}(?:\\.\\d{1,6})?)?$" },
    requiredUsdcMicro: { type: "string", minLength: 0, maxLength: 18, pattern: "^[0-9]{0,18}$" },
    spender: { type: "string", minLength: 0, maxLength: 42, pattern: "^(?:0x[0-9a-fA-F]{40})?$" }
  }, ["address"]),
  output: object({
    chain: { type: "string", const: BASE },
    address: string(42, 42),
    blockNumber: integer(9007199254740991),
    blockTimestamp: integer(4102444800),
    accountType: choice("eoa", "eip7702_delegated", "contract"),
    codeSizeBytes: integer(1000000),
    nonce: integer(9007199254740991),
    ethBalanceWei: string(80),
    ethBalance: string(40),
    usdcBalanceMicro: string(32),
    usdcBalanceUsd: string(32),
    usdcBlacklisted: { type: "boolean" },
    spenderAllowanceMicro: string(80),
    requiredUsdcMicro: string(32),
    hasEnoughUsdc: { type: "boolean" },
    shortfallUsdcMicro: string(32),
    canPayX402Eip3009: { type: "boolean" },
    readyForX402: { type: "boolean" },
    canPayDirectGas: { type: "boolean" },
    reasons: array(string(120), 8),
    rpcSource: string(64)
  }),
  exampleInput,
  exampleOutput,
  exampleSha256: "ad848daa2e181ef79e82ae1f07dd6706aefa6ea0a12e537cbb04e2fd89cbfc48",
  run: checkWalletReadiness
};
