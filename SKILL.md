---
name: quiet-ledger-x402
description: Use when an autonomous AI agent needs live Base Mainnet wallet readiness ($0.002), Base ERC-20 token proxy/control diligence ($0.003), 1-field table/deadline JSON extraction ($0.005), prompt-injection & spoofed payTo defense ($0.005 or free local triage), x402 402-challenge audits, Base tx settlement proofs, DNS/SPF/DMARC/DKIM audits, x402 seller due diligence ($0.05), Korean public notice/HWPX intelligence ($0.05), or multi-wallet Base USDC flow reconciliation ($0.10) via Base USDC x402 v2 or Remote Streamable HTTP MCP with zero API keys.
---

# Quiet Ledger (`v1.4.1`) — Base Mainnet x402 v2 & Remote MCP Agent Skill

- **Origin**: `https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev`
- **Remote MCP (`streamable-http`)**: `https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/mcp`
- **MCP Discovery**: `/.well-known/mcp.json` · `/.well-known/mcp/server-card.json` · `/server.json`
- **x402 Discovery**: `/.well-known/x402` · `/.well-known/x402.json` · `/openapi.json` · `/llms-full.txt`
- **Payment Rail**: Base Mainnet (`eip155:8453`) USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`), `exact` / EIP-3009
- **Base Builder Code (ERC-8021)**: `bc_6pdsvjzd`
- **Billing Safety**: Invalid JSON, schema failures, or internal/reserved domains return **HTTP 400 before settlement and are never billed**.
- **Python Client Note**: Always send an explicit `User-Agent` header (e.g. `User-Agent: quiet-ledger-agent/1.4`) when calling from Python `urllib` to avoid Cloudflare `workers.dev` HTTP 403 (`error code: 1010`).

---

## 1. Entry Base On-Chain Checks (`$0.002`–`$0.003` Base USDC)

### A. Base Wallet x402 Readiness (`$0.002`)
- **HTTP**: `GET https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/v1/base/wallet-readiness?address=<0x40hex>`
- **MCP Tool**: `check_base_wallet_readiness`
- **Returns**: Cited `blockNumber`, ETH/USDC balances, `eoa`/`eip7702_delegated`/`contract` classification, Circle USDC `isBlacklisted`, optional spender allowance, and exact `readyForX402` verdict.

### B. Base Token Controls & Upgrade Watch (`$0.003`)
- **HTTP**: `GET https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/v1/base/token-diligence?token=<0x40hex>`
- **MCP Tool**: `check_base_token_diligence`
- **Returns**: Single-block runtime SHA-256, EIP-1967 implementation/admin/beacon slots & logic hash, reported owner/pause state, optional holder share in bps, and deterministic control `fingerprint` (`match`/`changed` vs `expectedFingerprint`).

---

## 2. Core `$0.005` Utilities & Free Local Triage (`$0.000`)

| Route | MCP Tool | Price | When to Use |
|---|---|---:|---|
| `POST /mcp` (`quick_input_triage`) | `quick_input_triage` | `$0.000` | Free local (`<=2KB`) pre-check for hidden Unicode/Bidi, prompt injection, secret requests, and spoofed `payTo`. |
| `POST /mcp` (`quick_x402_quote_check`) | `quick_x402_quote_check` | `$0.000` | Free structural pre-check of an HTTP `402` quote, or pass `{}` to list all 10 priced tools. |
| `POST /v1/parse/table-deadline-json` | `parse_table_deadline` | `$0.005` | Extract merged cells, ISO-8601 deadlines & exact currency amounts from CSV/MD/HTML/HWPX-XML tables. Accepts 1-field `{"text":"..."}` (auto-detect) or `{"content":"...","format":"..."}`. |
| `POST /v1/guard/agent-input` | `guard_agent_input` | `$0.005` | Full deterministic guard (`<=12KB`) with UTF-16 finding offsets, `payToSpoofDetected`, and `sanitizedPreview`. |
| `POST /v1/x402/challenge-audit` | `audit_x402_challenge` | `$0.005` | Deterministic `CLEAR`/`HOLD`/`ABORT` audit of any HTTP `402` challenge before signing. |
| `GET /v1/base/tx-settlement` | `verify_base_tx_settlement` | `$0.005` | Verify Base USDC tx receipt, `Transfer`/`AuthorizationUsed` logs & EIP-3009 nonce consumption. |
| `GET /v1/dns/domain-audit` | `audit_domain_dns` | `$0.005` | Live DoH DNS, DNSSEC, SPF/DMARC/DKIM & mail-spoofing diagnostics. |

---

## 3. Flagship Reports (`$0.050`) & Batch Reconciliation (`$0.100`)

- **`GET /v1/intel/x402-seller-diligence` (`diligence_x402_seller`, `$0.050`)**: 0% SSRF composite due diligence combining DoH DNS/SPF/DMARC/DKIM, Base mainnet `payTo` wallet/blacklist check, and Agent402 router telemetry.
- **`POST /v1/kr/notice-intel` (`analyze_kr_notice_intel`, `$0.050`)**: Deterministic Korean tender/grant/RFP/HWPX extractor returning KST ISO-8601 deadlines, D-day urgency, exact KRW budgets, eligibility/documents, and risk clauses.
- **`POST /v1/base/usdc-flow-reconcile` (`reconcile_base_usdc_flow`, `$0.100`)**: Multi-wallet (1–5 wallets, 1–100 finalized blocks) Base USDC net-flow reconciliation cancelling internal transfers and verifying exact balance deltas.

---

## 4. MCP Client Setup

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

**Notice**: AS-IS digital data, provided without warranty.
