import type { Schema } from "../schema.ts";
import { agentInput } from "./agent-input.ts";
import { challengeAudit } from "./challenge-audit.ts";
import { tableDeadline } from "./table-deadline.ts";
import { walletReadiness } from "./wallet-readiness.ts";
import { txSettlement } from "./tx-settlement.ts";
import { domainAudit } from "./domain-audit.ts";
import { sellerDiligence } from "./seller-diligence.ts";
import { krNoticeIntel } from "./kr-notice-intel.ts";
import { tokenDiligence } from "./token-diligence.ts";
import { usdcFlow } from "./usdc-flow.ts";

export interface Endpoint {
  path: string;
  method: "POST" | "GET";
  name: string;
  description: string;
  priceMicro: string;
  input: Schema;
  output: Schema;
  exampleInput: Record<string, unknown>;
  exampleOutput: Record<string, unknown>;
  exampleSha256: string;
  source: string;
  version: string;
  tags?: string[];
  examples?: string[];
  inputSummary?: string;
  outputSummary?: string;
  validateInput?(input: Record<string, unknown>): void;
  // Resolve the complete product before settlement. Throw on upstream errors.
  run(input: Record<string, unknown>): Record<string, unknown> | Promise<Record<string, unknown>>;
}

export type Product = Endpoint & { toolName: string; openWorldHint: boolean; topics: RegExp };
function product(endpoint: Endpoint, toolName: string, openWorldHint: boolean, topics: RegExp): Product {
  return { ...endpoint, toolName, openWorldHint, topics };
}

export const freeNames = ["quick_input_triage", "quick_x402_quote_check"] as const;
export const endpoints: Product[] = [
  product(agentInput, "guard_agent_input", false, /\b(?:prompt|injection|unicode|bidi|guard|secret|exfil|homoglyph)\b/),
  product(challengeAudit, "audit_x402_challenge", false, /\b(?:402|x402|challenge|quote|permit2|payto)\b/),
  product(tableDeadline, "parse_table_deadline", false, /\b(?:table|csv|markdown|html|hwpx|deadline|krw|extract)\b/),
  product(walletReadiness, "check_base_wallet_readiness", true, /\b(?:wallet|balance|usdc|blacklist|eip-?7702|allowance|readiness)\b/),
  product(txSettlement, "verify_base_tx_settlement", true, /\b(?:tx|txhash|receipt|settlement|settle|nonce|eip-?3009|authorization)\b/),
  product(domainAudit, "audit_domain_dns", true, /\b(?:dns|spf|dmarc|dkim|mx|domain|email|mail|spoof)\b/),
  product(sellerDiligence, "diligence_x402_seller", true, /\b(?:diligence|seller|counterparty|trust|risk|vet|onboard|agent402)\b/),
  product(krNoticeIntel, "analyze_kr_notice_intel", false, /\b(?:notice|rfp|tender|grant|korean|korea|hwpx)\b|공고|입찰|지원사업|공모전|채용|자격요건|자부담|제출서류|독소/),
  product(tokenDiligence, "check_base_token_diligence", true, /\b(?:token|erc-?20|proxy|implementation|eip-?1967|beacon|upgrade|owner|paused?|holder|fingerprint)\b|토큰|프록시|관리자|보유량/),
  product(usdcFlow, "reconcile_base_usdc_flow", true, /\b(?:reconcil\w*|net[ -]?flow|inflows?|outflows?|treasury|transfers?|cashflow|multi-wallet)\b|순유입|순유출|입출금|대사|내부이체/)
];

// Inactive slots are pricing contracts for future plugins. Only registered handlers are offered.
export const plannedPrices: Record<string, string> = {
  "/v1/guard/prompt-injection": "5000", "/v1/verify/package-risk": "5000",
  "/v1/verify/x402-receipt": "5000", "/v1/extract/table-json": "10000", "/v1/hwpx/extract": "15000"
};

export function checkRegistry(products: Product[]) {
  const paths = new Set<string>();
  const tools = new Set<string>(freeNames);
  for (const e of products) {
    if (!/^\/v1\/[a-z0-9-/]+$/.test(e.path) || e.path === "/v1/sample" || paths.has(e.path) ||
        typeof e.toolName !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(e.toolName) || tools.has(e.toolName) ||
        !/^[1-9]\d{0,9}$/.test(e.priceMicro) || Number(e.priceMicro) < 1000 ||
        (plannedPrices[e.path] && plannedPrices[e.path] !== e.priceMicro)) throw new Error("invalid_product");
    paths.add(e.path);
    tools.add(e.toolName);
  }
}
checkRegistry(endpoints);
