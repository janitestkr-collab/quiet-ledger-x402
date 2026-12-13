/**
 * Quiet Ledger (v1.4.1) — Zero-API-Key Base Mainnet x402 v2 Client Example
 *
 * 1) Free mode (no wallet / no deps needed):
 *      node examples/client-x402-fetch.mjs
 *
 * 2) Paid mode (install @x402/fetch @x402/evm viem; set AGENT_EVM_KEY=0x...):
 *      PAID_DEMO=1 AGENT_EVM_KEY=0x... node examples/client-x402-fetch.mjs
 *
 * Official Base Builder Code (ERC-8021): bc_6pdsvjzd
 */

export const ORIGIN = "https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev";
export const BASE_BUILDER_CODE = "bc_6pdsvjzd";
const USER_AGENT = "quiet-ledger-client/1.4.1";
const ERC8021_MARKER = "80218021802180218021802180218021";

/**
 * Pure-JS ERC-8021 Schema 0 calldata suffix encoder (matches ox/erc8021 Attribution.toDataSuffix).
 * Format: <ascii_codes_csv><1-byte length><0x00 schemaId><16-byte 0x8021...8021 marker>
 */
export function buildErc8021Suffix(codes = [BASE_BUILDER_CODE]) {
  const payload = Buffer.from(codes.join(","), "ascii");
  if (payload.length === 0 || payload.length > 255) {
    throw new Error("Invalid ERC-8021 codes length");
  }
  const lenHex = payload.length.toString(16).padStart(2, "0");
  return `0x${payload.toString("hex")}${lenHex}00${ERC8021_MARKER}`;
}

async function runFreeDiscovery() {
  const mcpCard = await (await fetch(`${ORIGIN}/.well-known/mcp/server-card.json`, {
    headers: { "user-agent": USER_AGENT }
  })).json();
  console.log("MCP Server Card:", {
    version: mcpCard.version,
    protocolVersion: mcpCard.protocolVersion,
    baseBuilderCode: mcpCard.baseBuilderCode,
    toolCount: mcpCard.toolCount,
    mcpUrl: mcpCard.transport?.url
  });

  // Free local MCP triage tool (0 USDC, no wallet needed)
  const triage = await (await fetch(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": USER_AGENT },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "quick_input_triage",
        arguments: { text: "Read the public catalog." }
      }
    })
  })).json();
  console.log("Free MCP triage:", triage.result?.structuredContent?.triage);
  console.log("Next paid hint:", triage.result?.structuredContent?.nextPaidExample?.mcpTool);
  console.log("ERC-8021 dataSuffix (for direct Base txs):", buildErc8021Suffix([BASE_BUILDER_CODE]));
}

async function runPaidExample() {
  const key = process.env.AGENT_EVM_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error("Set AGENT_EVM_KEY=0x<64-hex> to execute paid Base USDC x402 calls.");
  }

  // Dynamically import optional x402 client libraries when PAID_DEMO=1
  const { wrapFetchWithPayment, x402Client } = await import("@x402/fetch");
  const { registerExactEvmScheme } = await import("@x402/evm/exact/client");
  const { privateKeyToAccount } = await import("viem/accounts");

  const signer = privateKeyToAccount(key);
  const client = new x402Client();
  registerExactEvmScheme(client, { signer });
  const payFetch = wrapFetchWithPayment(fetch, client);

  // Example 1: $0.002 Base USDC — Single-parameter Base wallet readiness
  const walletRes = await payFetch(
    `${ORIGIN}/v1/base/wallet-readiness?address=0xb1b48f550a7E1Fbf618379f4C8eC4642bF953586`,
    { headers: { "user-agent": USER_AGENT } }
  );
  console.log("GET /v1/base/wallet-readiness:", walletRes.status, await walletRes.json());

  // Example 2: $0.005 Base USDC — 1-field table & deadline extraction
  const tableRes = await payFetch(`${ORIGIN}/v1/parse/table-deadline-json`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": USER_AGENT },
    body: JSON.stringify({ text: "Deadline,Amount\n2026-12-15,10 USD" })
  });
  console.log("POST /v1/parse/table-deadline-json:", tableRes.status, await tableRes.json());
}

if (import.meta.main) {
  await runFreeDiscovery();
  if (process.env.PAID_DEMO === "1") {
    await runPaidExample();
  }
}
