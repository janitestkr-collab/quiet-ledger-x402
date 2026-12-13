export const addr = digit => "0x" + digit.repeat(40);
export const word = value => "0x" + BigInt(value).toString(16).padStart(64, "0");
export const token = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", owner = addr("b"), holder = addr("c");
export const implementation = addr("6"), admin = addr("7"), beacon = addr("8");
export const head = "0x44", blockHash = "0x" + "1".repeat(64);
export const selectors = {
  owner: "0x8da5cb5b", paused: "0x5c975abb", implementation: "0x5c60da1b",
  supply: "0x18160ddd", decimals: "0x313ce567", balance: "0x70a08231"
};

const slots = {
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc": "implementation",
  "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103": "admin",
  "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50": "beacon"
};

// Independent synthetic chain. Parameter-sensitive fixtures guard ABI layout and block consistency.
export function snapshotReply({ method, params, id }, options = {}) {
  const reply = result => ({ id, jsonrpc: "2.0", result });
  const fail = (message = "invalid call", code = -32602) => ({ id, jsonrpc: "2.0", error: { code, message } });
  const [target, second] = params;
  if (method === "eth_chainId") return reply(options.chain ?? "0x2105");
  if (method === "eth_getBlockByNumber" && ["latest", head].includes(target) && second === false) {
    const now = Math.floor(Date.now() / 1000);
    return reply({ number: head, hash: target !== "latest" && options.reorg ? word(2) : blockHash,
      timestamp: "0x" + (options.timestamp ?? now).toString(16) });
  }
  if (params.at(-1) !== head) return fail("unpinned read");
  if (method === "eth_getCode") {
    if (target === token) return reply(options.code ?? "0x60016000");
    if (target === implementation) return reply(options.logic ?? "0x610001");
    if (target === beacon) return reply("0x6080");
    return reply("0x6000");
  }
  if (method === "eth_getStorageAt" && target === token && Object.hasOwn(slots, second)) {
    const values = { implementation, admin, beacon: 0, ...options.slots };
    return reply(word(values[slots[second]]));
  }
  if (method !== "eth_call") return fail();
  const { data, to } = target;
  if (to === beacon && data === selectors.implementation) return reply(word(implementation));
  if (to !== token) return fail();
  if (options.reverts?.includes(data)) return fail("execution reverted", 3);
  if (options.missing?.includes(data)) return reply("0x");
  if (data === selectors.owner) return reply(word(options.owner ?? owner));
  if (data === selectors.paused) return reply(word(options.paused ?? 0));
  if (data === selectors.supply) return reply(word(options.supply ?? 1000000));
  if (data === selectors.decimals) return reply(word(options.decimals ?? 6));
  if (data === selectors.balance + word(holder).slice(2)) return reply(word(options.holding ?? 127899));
  return fail();
}

export const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const a = addr("1"), b = addr("2"), c = addr("3");
export const flowInput = { addresses: [a, b], blockCount: 10, expectedNetMicro: "8000000" };
export function log(from, to, amount, index, hash = 100) {
  return { address: usdc, topics: [transfer, word(from), word(to)], data: word(amount),
    blockNumber: "0x42", blockHash: word(66), transactionHash: word(hash),
    logIndex: "0x" + index.toString(16), removed: false };
}
export const sampleLogs = [log(c, a, 10000000, 0), log(a, b, 7000000, 1), log(b, c, 2000000, 2, 101)];

export function flowReply({ method, params, id }, options = {}) {
  const reply = result => ({ id, jsonrpc: "2.0", result });
  const [target, tag] = params;
  if (method === "eth_chainId") return reply(options.chain ?? "0x2105");
  if (method === "eth_getBlockByNumber" && tag === false) {
    const number = target === "finalized" ? head : target;
    const hash = options.reorg && target === head ? word(777) : word(number);
    const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000) - 600;
    return reply({ number, hash, timestamp: "0x" + timestamp.toString(16) });
  }
  if (method === "eth_getLogs" && target.address.toLowerCase() === usdc &&
      target.topics[0] === transfer && (target.topics[1] === null || target.topics[2] === null)) {
    const slot = target.topics[1] === null ? 2 : 1;
    const logs = (options.logs ?? sampleLogs).filter(entry =>
      BigInt(entry.blockNumber) >= BigInt(target.fromBlock) && BigInt(entry.blockNumber) <= BigInt(target.toBlock)
      && target.topics[slot].includes(entry.topics[slot]));
    return reply(options.mutateLogs ? options.mutateLogs(logs, slot) : logs);
  }
  if (method === "eth_call" && target.to.toLowerCase() === usdc &&
      target.data.startsWith(selectors.balance) && target.data.length === 74) {
    const who = "0x" + target.data.slice(-40);
    let balance = BigInt(options.initial ?? 100000000n);
    for (const entry of options.logs ?? sampleLogs) {
      if (BigInt(entry.blockNumber) > BigInt(tag)) continue;
      if (entry.topics[1] === word(who)) balance -= BigInt(entry.data);
      if (entry.topics[2] === word(who)) balance += BigInt(entry.data);
    }
    return reply(word(balance));
  }
  return { id, jsonrpc: "2.0", error: { code: -32602, message: "invalid call" } };
}
