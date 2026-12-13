# Quiet Ledger (`x402` v2 + Remote MCP + A2A on Base Mainnet)

[![Glama MCP Server](https://glama.ai/mcp/connectors/dev.workers.quiet-ledger-27a12e8884b5.quiet-ledger-x402/quiet-ledger/badges/score.svg)](https://glama.ai/mcp/connectors/dev.workers.quiet-ledger-27a12e8884b5.quiet-ledger-x402/quiet-ledger)
[![License: MIT](https://img.shields.io/badge/License-MIT-38d39f.svg)](./LICENSE)
[![Base Mainnet USDC](https://img.shields.io/badge/Base-eip155%3A8453%20USDC-0052ff.svg)](https://basescan.org/tx/0xb1f9257778bdd02ab437137e459eb07da4d2d5fc294efb4e54de8f19cf829233)
[![ERC-8021 Builder Code](https://img.shields.io/badge/ERC--8021-bc__6pdsvjzd-0052ff.svg)](https://docs.base.org/base-chain/builder-codes/builder-codes)

**Quiet Ledger** (`v1.4.1`) is a zero-dependency, non-custodial **Base Mainnet (`eip155:8453`) x402 v2** verification, Base token/wallet diligence, and structured document-intelligence API with built-in **Remote Streamable HTTP MCP** (`/mcp`) and **A2A JSON-RPC 2.0** (`/a2a`)—running on Cloudflare Workers with zero accounts and zero API keys required.

- **Live Base URL**: `https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev`
- **Product Walkthrough Demo (80s, Base Mainnet Proof)**: [`https://youtu.be/Dl-qSNHUV8o`](https://youtu.be/Dl-qSNHUV8o)
- **Remote MCP Endpoint (`streamable-http`)**: `https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/mcp` (`GET /.well-known/mcp.json`, `GET /.well-known/mcp/server-card.json`, `GET /server.json`)
- **Discovery Manifests**: [`/.well-known/x402`](https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/.well-known/x402) · [`/.well-known/x402.json`](https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/.well-known/x402.json) · [`/.well-known/mcp.json`](https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/.well-known/mcp.json) · [`/.well-known/mcp/server-card.json`](https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/.well-known/mcp/server-card.json) · [`/server.json`](https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/server.json) · [`/.well-known/agent.json`](https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/.well-known/agent.json) · [`/openapi.json`](https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/openapi.json) · [`/llms.txt`](https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/llms.txt) · [`/llms-full.txt`](https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/llms-full.txt)
- **Payment Rail**: HTTP x402 v2 · `exact` · EIP-3009 · Base Mainnet (`eip155:8453`) USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`)
- **PayTo Address**: `0xb1b48f550a7E1Fbf618379f4C8eC4642bF953586`
- **Base Builder Code (ERC-8021)**: `bc_6pdsvjzd`
- **Verified Base Mainnet Settlement Proof**: [Basescan Tx `0xb1f92577...9233`](https://basescan.org/tx/0xb1f9257778bdd02ab437137e459eb07da4d2d5fc294efb4e54de8f19cf829233) & [Basescan Tx `0x49c75f68...e50f`](https://basescan.org/tx/0x49c75f68449073b078b87de012388cc58dcbbff5d39293bb58ed10ca1d29e50f)
- **Ecosystem Directories**: [Glama (`TDQS A · 3.9/5.0`)](https://glama.ai/mcp/connectors/dev.workers.quiet-ledger-27a12e8884b5.quiet-ledger-x402/quiet-ledger) · [Official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=quiet-ledger) · [A2A Registry (`10/10`)](https://a2aregistry.org/api/agents/69daf64b-1e57-42df-b080-755d2319db38) · [x402scan (`10/10`)](https://www.x402scan.com/server/2df86f20-c96f-47d2-b40d-a3515bdd45fd) · [Agent402 (`10/10`)](https://agent402.tools/api/index?seller=quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev)

## Architecture

![Quiet Ledger x402 Architecture](docs/architecture.svg)

---

## Endpoints & MCP Tools (10 Paid x402 Routes + 2 Free MCP Triage Tools = 12 Tools)

Invalid JSON, schema-failing arguments, or reserved/internal domains return **HTTP `400` before settlement and are never billed**. Every `200` response carries deterministic SHA-256 provenance.

### Free Local MCP Triage Tools (`$0.000` — Zero Payment)

| MCP Tool | Transport | Price | Purpose |
|---|---|---:|---|
| `quick_input_triage` | `POST /mcp` | **$0.000** | Fast local (`<=2KB`) pre-check for hidden Unicode/Bidi, prompt-injection, secret exfiltration, and spoofed `payTo` signals (returns `nextPaidExample` hint for full audit). |
| `quick_x402_quote_check` | `POST /mcp` | **$0.000** | Structural pre-check of any HTTP `402` quote (`v2`, Base USDC, EIP-3009 vs Permit2, Bazaar), or pass `{}` to list all 10 priced tools with `nextPaidExample`. |

### Paid Base USDC x402 v2 Endpoints & MCP Tools

| HTTP Endpoint | MCP Tool | Price (Base USDC) | Capability |
|---|---|---:|---|
| `GET /v1/base/wallet-readiness` | `check_base_wallet_readiness` | **$0.002** | **Entry**: Live Base mainnet RPC check at a cited `blockNumber`: ETH/USDC balances, EOA/EIP-7702/contract detection, Circle USDC `isBlacklisted`, optional spender allowance, and exact x402 readiness. |
| `GET /v1/base/token-diligence` | `check_base_token_diligence` | **$0.003** | **Entry**: Single-block Base ERC-20 runtime SHA-256, EIP-1967 implementation/admin/beacon proxy resolution, owner/pause signals, holder share in bps, and deterministic control fingerprint comparison. |
| `POST /v1/guard/agent-input` | `guard_agent_input` | **$0.005** | Pre-execution security guard detecting prompt injection, hidden Unicode/Bidi characters, secret exfiltration, and homoglyph-spoofed `payTo` addresses with UTF-16 offsets and `sanitizedPreview`. |
| `POST /v1/x402/challenge-audit` | `audit_x402_challenge` | **$0.005** | Deterministic `CLEAR`/`HOLD`/`ABORT` audit of any seller's HTTP `402` challenge (Base USDC EIP-3009 vs Permit2, micro-USDC budget cap, `payTo`, header/body parity, Bazaar schema, expiry). |
| `POST /v1/parse/table-deadline-json` | `parse_table_deadline` | **$0.005** | Converts CSV, Markdown, HTML, or Korean HWPX-XML tables into typed JSON with merged-cell spans (`rs`/`cs`), normalized ISO-8601 deadlines, and exact currency amounts (`USD`/`USDC`/`ETH`/`KRW`). Accepts minimal 1-field `{"text":"..."}` (auto-detect) or `{"content":"...","format":"..."}`. |
| `GET /v1/base/tx-settlement` | `verify_base_tx_settlement` | **$0.005** | Independent Base mainnet proof of whether a USDC tx settled or an EIP-3009 nonce (`authorizationState`) was consumed, with decoded `Transfer` & `AuthorizationUsed` logs. |
| `GET /v1/dns/domain-audit` | `audit_domain_dns` | **$0.005** | Live DNS-over-HTTPS A/AAAA/MX/NS/CAA, DNSSEC, SPF lookup count & `all` policy, DMARC `p`/`sp`/`pct`, DKIM selector verification, and mail-spoofing score. |
| `GET /v1/intel/x402-seller-diligence` | `diligence_x402_seller` | **$0.050** | **Flagship**: One-stop x402 seller due diligence combining live DoH DNS/MX/SPF/DMARC/DKIM, Base mainnet `payTo` wallet/blacklist check, and Agent402 router telemetry (**0% SSRF** — zero direct fetch to target domain). |
| `POST /v1/kr/notice-intel` | `analyze_kr_notice_intel` | **$0.050** | **Flagship**: Deterministic Korean public tender, grant, RFP & HWPX-XML intelligence extractor returning KST ISO-8601 deadlines, D-day urgency, exact KRW/만원/억원/천원 budgets, risk clauses, and embedded tables. |
| `POST /v1/base/usdc-flow-reconcile` | `reconcile_base_usdc_flow` | **$0.100** | **Batch Reconciliation**: Reconciles Base USDC net flow across 1–5 wallets over 1–100 finalized blocks, cancelling internal transfers, checking per-wallet balance deltas, and ranking top external peers. |

---

## 1-Minute Quickstart

### 1. Free Discovery (`curl`, 0 USDC)

```bash
BASE="https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev"

curl -s "$BASE/.well-known/mcp/server-card.json"
curl -s "$BASE/.well-known/x402.json"
curl -s "$BASE/llms-full.txt"
curl -s -X POST "$BASE/v1/sample" -H "content-type: application/json" -d '{}'
```

> **Python `urllib` / stdlib HTTP Tip (Avoid Cloudflare Error `1010`)**: Default Python `urllib` User-Agent strings can be rejected by Cloudflare `workers.dev` Browser Integrity Check with `HTTP 403 (error code: 1010)` before reaching the Worker. Always pass an explicit header such as `headers={"User-Agent": "quiet-ledger-client/1.4"}`.

### 2. Connect via Remote MCP (`mcp.json`)

Add to Claude Code, Cursor, Windsurf, Smithery, or any Streamable HTTP MCP client:

```json
{
  "mcpServers": {
    "quiet-ledger": {
      "type": "streamable-http",
      "url": "https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/mcp"
    }
  }
}
```

### 3. Install Agent Skill (`SKILL.md`)

Drop [`SKILL.md`](./SKILL.md) into your Claude Code, Cursor, or OpenClaw skills directory so your autonomous agent automatically uses `wallet-readiness`, `token-diligence`, `table-deadline-json`, `x402-seller-diligence`, `kr/notice-intel`, and `guard/agent-input` with zero API keys.

### 4. Paid Calls with `@x402/fetch` + Optional ERC-8021 Builder Code (`bc_6pdsvjzd`)

See [`examples/client-x402-fetch.mjs`](./examples/client-x402-fetch.mjs) for a full runnable client including optional ERC-8021 `dataSuffix` generation (`bc_6pdsvjzd` + `0x8021...8021` marker):

```js
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const client = new x402Client();
registerExactEvmScheme(client, { signer: privateKeyToAccount(process.env.AGENT_EVM_KEY) });
const payFetch = wrapFetchWithPayment(fetch, client);

// $0.002 Base USDC entry check (single-parameter GET)
const res = await payFetch(
  "https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/v1/base/wallet-readiness?address=0xb1b48f550a7E1Fbf618379f4C8eC4642bF953586",
  { headers: { "user-agent": "quiet-ledger-client/1.4" } }
);
console.log(await res.json());
```

---

## Optional Dual-Facilitator Configuration (`FACILITATOR_MODE`)

By default, the Worker settles via PayAI (`FACILITATOR_MODE=payai`, zero API keys required). Operators can optionally enable **Coinbase CDP Facilitator** (`FACILITATOR_MODE=cdp` or `auto`) by binding `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET` (Ed25519 or ES256) as Wrangler secrets:

- When CDP secrets are unset, `FACILITATOR_MODE=cdp|auto` safely defaults to `payai`.
- A hard Durable Object SQLite monthly cap (`<= 950` CDP settlements per UTC month, `CDP_MONTHLY_FREE_CAP` max `950`) automatically falls back to `payai` once reached so free-tier overage is impossible.

---

## Local Development & Verification

Requires **Node.js `>=24.12`** (uses built-in `node:test`, `node:sqlite`, and TypeScript type stripping):

```bash
npm install
npm run typecheck
npm test
node scripts/smoke-live.mjs --local
```

The Worker runtime has **zero external npm dependencies** and uses only standard Cloudflare Workers + SQLite Durable Object APIs.

---

## Support & Disclaimer

- **Issues & Feedback**: [GitHub Issues](https://github.com/janitestkr-collab/quiet-ledger-x402/issues)
- **License**: [MIT](./LICENSE)
- **Disclaimer**: **AS-IS digital data, provided without warranty.** All responses are deterministic or live-observed technical signals and do not constitute financial, legal, or investment advice.
