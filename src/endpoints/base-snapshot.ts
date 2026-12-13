import { hash32 } from "../protocol.ts";
import { record, type Schema } from "../schema.ts";
import { BASE_RPCS, RPC_HEADERS } from "./base-rpc.ts";
import { InvalidProductInput } from "./fields.ts";

type Read = {
  method: "eth_call" | "eth_getStorageAt" | "eth_getCode" | "eth_getLogs" | "eth_getBlockByNumber" | "eth_chainId";
  params: unknown[];
  optional?: boolean;
};
export type ReadBatch = (calls: Read[]) => Promise<unknown[]>;
export type Block = { number: number; hash: string; timestamp: number };
export const nonzeroAddress: Schema = {
  type: "string", minLength: 42, maxLength: 42, pattern: "^0x(?!0{40}$)[a-fA-F0-9]{40}$"
};
export const blockTag = (n: number) => "0x" + n.toString(16);
export const blockRead = (tag: string): Read => ({ method: "eth_getBlockByNumber", params: [tag, false] });
export const call = (to: string, data: string, tag: string, optional = false): Read =>
  ({ method: "eth_call", params: [{ to, data }, tag], optional });

export function word(value: unknown) {
  if (typeof value !== "string" || !hash32.test(value)) throw Error("invalid_word");
  return value.toLowerCase();
}
export function quantity(value: unknown) {
  if (typeof value !== "string" || !/^0x(?:0|[1-9a-f][0-9a-f]{0,13})$/i.test(value) ||
      !Number.isSafeInteger(Number(value))) throw Error("invalid_quantity");
  return Number(value);
}
export function parseBlock(raw: unknown, expected?: number): Block {
  if (!record(raw)) throw Error("missing_block");
  const number = quantity(raw.number), timestamp = quantity(raw.timestamp), hash = word(raw.hash);
  if ((expected !== undefined && expected !== number) || BigInt(hash) === 0n || !timestamp) throw Error("wrong_block");
  return { number, hash, timestamp };
}

async function readBounded(res: Response) {
  const limit = 192 * 1024;
  if (!res.body || Number(res.headers.get("content-length")) > limit) {
    await res.body?.cancel();
    throw Error("rpc_size");
  }
  const reader = res.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let size = 0, raw = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw Error("rpc_size");
      raw += decoder.decode(value, { stream: true });
    }
    return JSON.parse(raw + decoder.decode()) as unknown;
  } finally {
    await reader.cancel();
  }
}

function decode(item: unknown, id: number, request: Read) {
  if (!record(item) || item.jsonrpc !== "2.0" || item.id !== id) throw Error("rpc_identity");
  if (Object.hasOwn(item, "error")) {
    // Unsupported ERC-20 extensions commonly revert. Infrastructure errors must still fail the snapshot.
    const err = item.error;
    if (request.optional && !Object.hasOwn(item, "result") && record(err) &&
        (err.code === 3 || err.code === -32000 || err.code === -32015) &&
        typeof err.message === "string" && /\bexecution reverted\b/i.test(err.message)) return undefined;
    throw Error("rpc_error");
  }
  if (!Object.hasOwn(item, "result") || item.result === null) throw Error("rpc_result");
  if (request.optional && item.result === "0x") return undefined;
  return item.result;
}

function reader(url: string, signal: AbortSignal, budget: { left: number }): ReadBatch {
  let singles = false;
  async function send(payload: unknown) {
    if (signal.aborted || budget.left-- <= 0) throw Error("rpc_budget");
    const res = await fetch(url, { method: "POST", redirect: "manual", signal, headers: RPC_HEADERS,
      body: JSON.stringify(payload) });
    if (!res.ok) {
      await res.body?.cancel();
      if (Array.isArray(payload) && res.status === 400) return undefined;
      throw Error("rpc_http");
    }
    return readBounded(res);
  }
  return async calls => {
    const values: unknown[] = [];
    for (let offset = 0; offset < calls.length; offset += 8) {
      const chunk = calls.slice(offset, offset + 8);
      const requests = chunk.map(({ method, params }, i) => ({ jsonrpc: "2.0", id: offset + i + 1, method, params }));
      if (!singles && chunk.length > 1) {
        const batch = await send(requests);
        if (Array.isArray(batch)) {
          if (batch.length !== chunk.length) throw Error("rpc_length");
          const indexed = new Map(batch.map(item => [record(item) ? item.id : null, item]));
          requests.forEach((req, i) => values.push(decode(indexed.get(req.id), req.id, chunk[i])));
          continue;
        }
        if (batch !== undefined && !(record(batch) && record(batch.error) && batch.error.code === -32600)) {
          throw Error("invalid_batch");
        }
        singles = true;
      }
      for (let i = 0; i < requests.length; i++) {
        const req = requests[i];
        values.push(decode(await send(req), req.id, chunk[i]));
      }
    }
    return values;
  };
}

// Restart the whole observation on failover. Never splice reads from two providers or two chain heads.
export async function withSnapshot<T extends Record<string, unknown>>(
  mode: "latest" | "finalized", endBlock: number | undefined,
  inspect: (read: ReadBatch, block: Block) => Promise<T>
) {
  const budget = { left: 36 }, deadline = Date.now() + 10_000;
  for (const rpc of BASE_RPCS) {
    const time = Math.min(2800, deadline - Date.now());
    if (time <= 0 || budget.left <= 0) break;
    const signal = AbortSignal.timeout(time);
    const read = reader(rpc.url, signal, budget);
    try {
      const [chain, raw] = await read([{ method: "eth_chainId", params: [] }, blockRead(mode)]);
      if (quantity(chain) !== 8453) throw Error("wrong_chain");
      const head = parseBlock(raw);
      const age = Math.floor(Date.now() / 1000) - head.timestamp;
      if (age < -30 || age > (mode === "latest" ? 120 : 3600)) throw Error("stale_head");
      if (endBlock !== undefined && endBlock > head.number) throw new InvalidProductInput("block_not_finalized");
      const block = endBlock !== undefined && endBlock !== head.number
        ? parseBlock((await read([blockRead(blockTag(endBlock))]))[0], endBlock) : head;
      const report = await inspect(read, block);
      const check = parseBlock((await read([blockRead(blockTag(block.number))]))[0], block.number);
      if (check.hash !== block.hash || signal.aborted) throw Error("block_changed");
      return { ...report, rpcSource: rpc.label };
    } catch (err) {
      if (err instanceof InvalidProductInput) throw err;
    }
  }
  throw Error("base_snapshot_unavailable");
}
