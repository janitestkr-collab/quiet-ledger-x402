import { record } from "../schema.ts";

// Hardcoded public Base mainnet RPC endpoints only — zero user-controlled URLs (SSRF 0%).
export const BASE_RPCS: readonly { label: string; url: string }[] = [
  { label: "mainnet.base.org", url: "https://mainnet.base.org" },
  { label: "base-rpc.publicnode.com", url: "https://base-rpc.publicnode.com" },
  { label: "1rpc.io/base", url: "https://1rpc.io/base" }
];

export interface RpcCall {
  id: number;
  method: string;
  params: unknown[];
}

export interface RpcBatchResult {
  rpcSource: string;
  results: Map<number, unknown>;
}

export async function baseRpcBatch(calls: RpcCall[], timeoutMs = 3500): Promise<RpcBatchResult> {
  const payload = JSON.stringify(calls.map(c => ({ jsonrpc: "2.0", id: c.id, method: c.method, params: c.params })));
  let lastError: unknown;
  for (const rpc of BASE_RPCS) {
    try {
      const response = await fetch(rpc.url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "content-type": "application/json", accept: "application/json" },
        body: payload
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`rpc_http_${response.status}`);
      }
      const parsed: unknown = await response.json();
      if (!Array.isArray(parsed) || parsed.length !== calls.length) {
        throw new Error("rpc_batch_mismatch");
      }
      const results = new Map<number, unknown>();
      for (const item of parsed) {
        if (!record(item) || typeof item.id !== "number" || item.error !== undefined) {
          throw new Error("rpc_item_error");
        }
        results.set(item.id, item.result);
      }
      if (results.size !== calls.length) throw new Error("rpc_missing_id");
      return { rpcSource: rpc.label, results };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("base_rpc_unavailable");
}

export function padAddress32(addr: string) {
  return addr.slice(2).toLowerCase().padStart(64, "0");
}

export function hexToBigInt(value: unknown, fallback?: bigint): bigint {
  if (typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value)) return BigInt(value);
  if (value === "0x" && fallback !== undefined) return fallback;
  throw new Error("invalid_hex_quantity");
}

export function hexToSafeInt(value: unknown): number {
  const n = hexToBigInt(value);
  if (n < 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("hex_int_out_of_range");
  return Number(n);
}

export function formatUnits(value: bigint, decimals: number): string {
  const factor = 10n ** BigInt(decimals);
  const whole = value / factor;
  const frac = (value % factor).toString().padStart(decimals, "0");
  return `${whole}.${frac}`;
}

export function parseDecimalToMicro(text: string): bigint {
  const [whole, frac = ""] = text.split(".");
  return BigInt(whole || "0") * 1_000_000n + BigInt(frac.padEnd(6, "0").slice(0, 6));
}
