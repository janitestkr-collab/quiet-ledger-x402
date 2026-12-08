import type { Endpoint } from "./index.ts";
import { BASE, USDC } from "../protocol.ts";
import { object, record } from "../schema.ts";
import { array, choice, integer, InvalidProductInput, string } from "./fields.ts";
import { baseRpcBatch, formatUnits, hexToBigInt, hexToSafeInt, padAddress32 } from "./base-rpc.ts";

const version = "ql-base-settlement-2026.12";
const USDC_LOWER = USDC.toLowerCase();
const TOPIC_TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const TOPIC_AUTH_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
// FiatTokenV2_2 authorizationState(address,bytes32) = 0xe94a0102
const SEL_AUTH_STATE = "0xe94a0102";

function topicToAddress(topic: unknown): string | null {
  if (typeof topic !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(topic)) return null;
  return "0x" + topic.slice(-40).toLowerCase();
}

export function validateTxSettlementInput(input: Record<string, unknown>) {
  const txHash = typeof input.txHash === "string" ? input.txHash : "";
  const authorizer = typeof input.authorizer === "string" ? input.authorizer : "";
  const nonce = typeof input.nonce === "string" ? input.nonce : "";
  if ((authorizer && !nonce) || (!authorizer && nonce)) {
    throw new InvalidProductInput("authorizer_and_nonce_must_be_paired");
  }
  if (!txHash && !(authorizer && nonce)) {
    throw new InvalidProductInput("require_txHash_or_authorizer_nonce");
  }
}

export async function verifyTxSettlement(input: Record<string, unknown>) {
  validateTxSettlementInput(input);
  const txHash = typeof input.txHash === "string" && input.txHash ? input.txHash.toLowerCase() : "";
  const authorizer = typeof input.authorizer === "string" && input.authorizer ? input.authorizer.toLowerCase() : "";
  const nonce = typeof input.nonce === "string" && input.nonce ? input.nonce.toLowerCase() : "";
  const expectedFrom = typeof input.expectedFrom === "string" && input.expectedFrom ? input.expectedFrom.toLowerCase() : "";
  const expectedTo = typeof input.expectedTo === "string" && input.expectedTo ? input.expectedTo.toLowerCase() : "";
  const expectedAmountMicro = typeof input.expectedAmountMicro === "string" ? input.expectedAmountMicro : "";

  const mode: "tx_receipt" | "eip3009_nonce" | "combined" =
    txHash && authorizer ? "combined" : txHash ? "tx_receipt" : "eip3009_nonce";

  const calls: { id: number; method: string; params: unknown[] }[] = [
    { id: 1, method: "eth_blockNumber", params: [] }
  ];
  if (txHash) {
    calls.push({ id: 2, method: "eth_getTransactionReceipt", params: [txHash] });
    calls.push({ id: 3, method: "eth_getTransactionByHash", params: [txHash] });
  }
  if (authorizer && nonce) {
    calls.push({
      id: 4,
      method: "eth_call",
      params: [{ to: USDC, data: SEL_AUTH_STATE + padAddress32(authorizer) + nonce.slice(2) }, "latest"]
    });
  }

  const { rpcSource, results } = await baseRpcBatch(calls);
  const headBlockNumber = hexToSafeInt(results.get(1));

  let txFound = false;
  let receiptStatus: "confirmed_success" | "reverted" | "pending" | "not_found" | "not_queried" = "not_queried";
  let txBlockNumber = 0;
  let confirmations = 0;
  const usdcTransfers: { from: string; to: string; amountMicro: string; amountUsd: string; logIndex: number }[] = [];
  const eip3009NoncesUsed: { authorizer: string; nonce: string }[] = [];

  if (txHash) {
    const receipt = results.get(2);
    const txObj = results.get(3);
    if (record(receipt)) {
      txFound = true;
      txBlockNumber = hexToSafeInt(receipt.blockNumber);
      confirmations = headBlockNumber >= txBlockNumber ? headBlockNumber - txBlockNumber + 1 : 0;
      const statusInt = hexToSafeInt(receipt.status);
      receiptStatus = statusInt === 1 ? "confirmed_success" : "reverted";
      const logs = Array.isArray(receipt.logs) ? receipt.logs : [];
      for (const rawLog of logs) {
        if (!record(rawLog) || typeof rawLog.address !== "string" || rawLog.address.toLowerCase() !== USDC_LOWER) continue;
        const topics = Array.isArray(rawLog.topics) ? rawLog.topics : [];
        const topic0 = typeof topics[0] === "string" ? topics[0].toLowerCase() : "";
        if (topic0 === TOPIC_TRANSFER && topics.length >= 3 && usdcTransfers.length < 16) {
          const from = topicToAddress(topics[1]);
          const to = topicToAddress(topics[2]);
          if (from && to) {
            const amt = hexToBigInt(rawLog.data, 0n);
            const logIndex = rawLog.logIndex !== undefined ? Math.min(100000, hexToSafeInt(rawLog.logIndex)) : usdcTransfers.length;
            usdcTransfers.push({
              from,
              to,
              amountMicro: amt.toString(),
              amountUsd: formatUnits(amt, 6),
              logIndex
            });
          }
        } else if (topic0 === TOPIC_AUTH_USED && topics.length >= 3 && eip3009NoncesUsed.length < 16) {
          const authAddr = topicToAddress(topics[1]);
          const usedNonce = typeof topics[2] === "string" && /^0x[0-9a-fA-F]{64}$/.test(topics[2]) ? topics[2].toLowerCase() : null;
          if (authAddr && usedNonce) {
            eip3009NoncesUsed.push({ authorizer: authAddr, nonce: usedNonce });
          }
        }
      }
    } else if (record(txObj)) {
      txFound = true;
      receiptStatus = "pending";
    } else {
      txFound = false;
      receiptStatus = "not_found";
    }
  }

  const authorizationChecked = Boolean(authorizer && nonce);
  const authorizationUsed = authorizationChecked ? hexToBigInt(results.get(4), 0n) !== 0n : false;

  const hasExpectation = Boolean(expectedFrom || expectedTo || expectedAmountMicro);
  let matchesExpected = false;
  if (txHash) {
    if (receiptStatus === "confirmed_success") {
      if (hasExpectation) {
        matchesExpected = usdcTransfers.some(t =>
          (!expectedFrom || t.from === expectedFrom) &&
          (!expectedTo || t.to === expectedTo) &&
          (!expectedAmountMicro || t.amountMicro === expectedAmountMicro)
        );
      } else {
        matchesExpected = usdcTransfers.length > 0;
      }
    }
  } else {
    matchesExpected = authorizationUsed;
  }

  let verdict: "SETTLED_MATCH" | "SETTLED_MISMATCH" | "NONCE_CONSUMED" | "NONCE_UNUSED" | "REVERTED" | "PENDING" | "NOT_FOUND";
  if (txHash) {
    if (receiptStatus === "confirmed_success") {
      verdict = matchesExpected ? "SETTLED_MATCH" : "SETTLED_MISMATCH";
    } else if (receiptStatus === "reverted") {
      verdict = "REVERTED";
    } else if (receiptStatus === "pending") {
      verdict = "PENDING";
    } else {
      verdict = "NOT_FOUND";
    }
  } else {
    verdict = authorizationUsed ? "NONCE_CONSUMED" : "NONCE_UNUSED";
  }

  return {
    chain: BASE,
    mode,
    headBlockNumber,
    txHash,
    txFound,
    receiptStatus,
    txBlockNumber,
    confirmations,
    authorizationChecked,
    authorizationUsed,
    usdcTransfers,
    eip3009NoncesUsed,
    matchesExpected,
    verdict,
    rpcSource
  };
}

const exampleInput = {
  authorizer: "0xb1b48f550a7E1Fbf618379f4C8eC4642bF953586",
  nonce: "0x0000000000000000000000000000000000000000000000000000000000000001"
};

const exampleOutput = {
  chain: BASE,
  mode: "eip3009_nonce",
  headBlockNumber: 39000000,
  txHash: "",
  txFound: false,
  receiptStatus: "not_queried",
  txBlockNumber: 0,
  confirmations: 0,
  authorizationChecked: true,
  authorizationUsed: false,
  usdcTransfers: [],
  eip3009NoncesUsed: [],
  matchesExpected: false,
  verdict: "NONCE_UNUSED",
  rpcSource: "mainnet.base.org"
};

export const txSettlement: Endpoint = {
  path: "/v1/base/tx-settlement",
  method: "GET",
  name: "Base USDC & EIP-3009 settlement verifier",
  priceMicro: "5000",
  description: "Use when an agent needs independent on-chain proof on Base mainnet of whether a USDC payment settled or an EIP-3009 authorization nonce was already consumed—especially after a seller timeout, 5xx error, or disputed payment—returning receipt status, confirmations, decoded USDC Transfer and AuthorizationUsed logs, and optional expected payer/payee/amount match.",
  source: "rpc:base-mainnet/tx-settlement",
  version,
  tags: ["x402", "base-usdc", "settlement", "eip3009", "receipt"],
  examples: [
    "Verify on-chain whether a Base USDC transaction confirmed and transferred the exact expected micro-USDC amount to a payee.",
    "Check USDC authorizationState(authorizer, nonce) on Base to confirm if an EIP-3009 nonce was consumed after a seller timeout."
  ],
  inputSummary: "GET ?txHash=0x64hex and/or ?authorizer=0x40hex&nonce=0x64hex (optional: expectedFrom, expectedTo, expectedAmountMicro)",
  outputSummary: '{"data":{"chain":"eip155:8453","mode":"tx_receipt|eip3009_nonce|combined","headBlockNumber":"int","txFound":"bool","receiptStatus":"string","confirmations":"int","authorizationUsed":"bool","usdcTransfers":"array","eip3009NoncesUsed":"array","matchesExpected":"bool","verdict":"string","rpcSource":"string"},"provenance":{...}}',
  input: object({
    txHash: { type: "string", minLength: 0, maxLength: 66, pattern: "^(?:0x[0-9a-fA-F]{64})?$" },
    authorizer: { type: "string", minLength: 0, maxLength: 42, pattern: "^(?:0x[0-9a-fA-F]{40})?$" },
    nonce: { type: "string", minLength: 0, maxLength: 66, pattern: "^(?:0x[0-9a-fA-F]{64})?$" },
    expectedFrom: { type: "string", minLength: 0, maxLength: 42, pattern: "^(?:0x[0-9a-fA-F]{40})?$" },
    expectedTo: { type: "string", minLength: 0, maxLength: 42, pattern: "^(?:0x[0-9a-fA-F]{40})?$" },
    expectedAmountMicro: { type: "string", minLength: 0, maxLength: 18, pattern: "^[0-9]{0,18}$" }
  }, []),
  output: object({
    chain: { type: "string", const: BASE },
    mode: choice("tx_receipt", "eip3009_nonce", "combined"),
    headBlockNumber: integer(9007199254740991),
    txHash: string(66),
    txFound: { type: "boolean" },
    receiptStatus: choice("confirmed_success", "reverted", "pending", "not_found", "not_queried"),
    txBlockNumber: integer(9007199254740991),
    confirmations: integer(9007199254740991),
    authorizationChecked: { type: "boolean" },
    authorizationUsed: { type: "boolean" },
    usdcTransfers: array(object({
      from: string(42, 42),
      to: string(42, 42),
      amountMicro: string(80),
      amountUsd: string(80),
      logIndex: integer(100000)
    }), 16),
    eip3009NoncesUsed: array(object({
      authorizer: string(42, 42),
      nonce: string(66, 66)
    }), 16),
    matchesExpected: { type: "boolean" },
    verdict: choice("SETTLED_MATCH", "SETTLED_MISMATCH", "NONCE_CONSUMED", "NONCE_UNUSED", "REVERTED", "PENDING", "NOT_FOUND"),
    rpcSource: string(64)
  }),
  exampleInput,
  exampleOutput,
  exampleSha256: "0f2157c394626ad3a39e16d7c1a151f3c6f2f2999fd9cc075821562da70dd787",
  validateInput: validateTxSettlementInput,
  run: verifyTxSettlement
};
