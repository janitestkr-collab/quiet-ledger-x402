---
name: quiet-ledger-x402
description: Use when an autonomous AI agent needs pre-payment x402 seller due diligence ($0.05), Korean public tender/grant/RFP/HWPX notice extraction ($0.05), prompt-injection & spoofed payTo defense ($0.005 or free local triage), x402 402-challenge audits, table/deadline parsing, live Base Mainnet wallet/settlement checks, or DNS/SPF/DMARC/DKIM audits via Base USDC x402 v2 or Remote Streamable HTTP MCP with zero API keys.
---

# Quiet Ledger — Base Mainnet x402 v2 & Remote MCP Agent Skill

- **Origin**: `https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev`
- **Remote MCP (`streamable-http`)**: `https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/mcp`
- **MCP Manifest**: `https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/.well-known/mcp.json`
- **x402 Manifest**: `https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/.well-known/x402`
- **Payment Rail**: Base Mainnet (`eip155:8453`) USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`), `exact` / EIP-3009
- **Base Builder Code (ERC-8021)**: `bc_6pdsvjzd`
- **Billing Safety**: Invalid JSON, schema failures, or internal/reserved domains return **HTTP 400 before settlement and are never billed**.

---

## 1. Killer Workflow A — Pre-Payment x402 Seller Due Diligence (`$0.050` Base USDC)

**Trigger**: Before signing a Base USDC payment to an unfamiliar x402 API seller or onboarding a counterparty domain + `payTo` wallet.

- **HTTP**: `GET https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/v1/intel/x402-seller-diligence?domain=<domain>&payTo=<0x40hex>`
- **MCP Tool**: `diligence_x402_seller`
- **What you get in one call (0% SSRF — never directly fetches target domain)**:
  - Live DoH DNS, MX, SPF lookup count & `all` policy, DMARC `p`/`sp`/`pct`, DKIM selectors, spoofing risk score
  - Live Base Mainnet `payTo` ETH/USDC balance, EOA/EIP-7702/contract check, Circle USDC `isBlacklisted` flag
  - Live Agent402 router telemetry (`indexed`, `routable`, `health`, `paywall.ok`)
  - Unified `riskGrade` (`LOW`/`MEDIUM`/`HIGH`), `riskScore`, `warnings[]`, and deterministic SHA-256 `provenance`

---

## 2. Killer Workflow B — Korean Public Notice, Grant, RFP & HWPX Intelligence (`$0.050` Base USDC)

**Trigger**: When processing Korean government tenders (나라장터), startup grants, hiring notices, contest announcements, or raw HWPX-XML / Markdown / HTML / CSV notice text.

- **HTTP**: `POST https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/v1/kr/notice-intel`
- **MCP Tool**: `analyze_kr_notice_intel`
- **Input JSON**:
  ```json
  {
    "format": "auto",
    "referenceDate": "2026-12-10",
    "content": "# 2026년 AI 에이전트 지원사업\n주관기관: 정보통신산업진흥원\n총 사업비: 1억 5,000만원 (부가세 별도)\n접수기간: 2026-12-10 ~ 2026-12-15 18:00\n유의사항: 현금 자부담 10% 필수, 성과물 저작권 발주처 귀속"
  }
  ```
- **What you get**:
  - `noticeType`, `title`, `organizer`, `primaryDeadlineKst` (ISO-8601 `+09:00`), `primaryDDay`, `overallUrgency`
  - Exact integer-safe currency normalization (`KRW` from `만원`/`억원`/`천원`, plus `USD`/`USDC`)
  - Extracted `eligibility[]`, `exclusions[]`, `requiredDocuments[]`
  - Structured `riskClauses[]` (`co_funding_required`, `upfront_fee_or_bond`, `ip_or_copyright_transfer`, `regional_restriction`, `onsite_mandatory`, `short_turnaround`) and embedded `tables[]`

---

## 3. Killer Workflow C — Untrusted Context & Spoofed `payTo` Guard (`$0.000` Triage → `$0.005` Full Audit)

**Trigger**: Before ingesting scraped web pages, emails, PDFs, or payment instructions into an agent's context window.

1. **Free Local Triage (`$0.000`, `<=2KB`)**: Call MCP tool `quick_input_triage` with `{"text": "..."}` to check boolean signals (`hasHiddenUnicode`, `hasPromptInjectionSignal`, `hasSecretExfilSignal`, `hasPayToSpoofSignal`).
2. **Full Deterministic Guard (`$0.005`, up to `12KB`)**:
   - **HTTP**: `POST https://quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev/v1/guard/agent-input`
   - **MCP Tool**: `guard_agent_input`
   - **Input JSON**: `{"text": "...", "expectedPayTo": "0x..."}` (`expectedPayTo` optional — omit if unused)
   - **Output**: `verdict` (`safe`/`suspicious`/`malicious`), `riskScore`, exact original UTF-16 `offset` per finding, `payToSpoofDetected`, `sanitizedPreview`, and SHA-256 provenance.

---

## 4. Additional Core `$0.005` Utilities

| Route | MCP Tool | When to Use |
|---|---|---|
| `POST /v1/x402/challenge-audit` | `audit_x402_challenge` | Audit any HTTP `402` challenge before signing (`CLEAR`/`HOLD`/`ABORT`). |
| `POST /v1/parse/table-deadline-json` | `parse_table_deadline` | Extract merged cells, ISO-8601 deadlines & amounts from CSV/MD/HTML/HWPX-XML tables. |
| `GET /v1/base/wallet-readiness` | `check_base_wallet_readiness` | Check Base Mainnet ETH/USDC balance, EOA/EIP-7702, USDC blacklist & spender allowance. |
| `GET /v1/base/tx-settlement` | `verify_base_tx_settlement` | Verify Base USDC tx receipt, `Transfer`/`AuthorizationUsed` logs & EIP-3009 nonce state. |
| `GET /v1/dns/domain-audit` | `audit_domain_dns` | Live DoH DNS, DNSSEC, SPF/DMARC/DKIM & mail-spoofing diagnostics. |

---

## 5. MCP Client Setup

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
