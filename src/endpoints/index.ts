import type { Schema } from "../schema.ts";
import { agentInput } from "./agent-input.ts";
import { challengeAudit } from "./challenge-audit.ts";
import { tableDeadline } from "./table-deadline.ts";
import { walletReadiness } from "./wallet-readiness.ts";
import { txSettlement } from "./tx-settlement.ts";
import { domainAudit } from "./domain-audit.ts";
import { sellerDiligence } from "./seller-diligence.ts";
import { krNoticeIntel } from "./kr-notice-intel.ts";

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

export const endpoints: Endpoint[] = [
  agentInput,
  challengeAudit,
  tableDeadline,
  walletReadiness,
  txSettlement,
  domainAudit,
  sellerDiligence,
  krNoticeIntel
];

// Inactive slots are pricing contracts for future plugins. Only registered handlers are offered.
export const plannedPrices: Record<string, string> = {
  "/v1/guard/prompt-injection": "5000", "/v1/verify/package-risk": "5000",
  "/v1/verify/x402-receipt": "5000", "/v1/extract/table-json": "10000", "/v1/hwpx/extract": "15000"
};

export function checkRegistry(products: Endpoint[]) {
  const paths = new Set<string>();
  for (const e of products) {
    if (!/^\/v1\/[a-z0-9-/]+$/.test(e.path) || e.path === "/v1/sample" || paths.has(e.path) ||
        !/^[1-9]\d{0,9}$/.test(e.priceMicro) || Number(e.priceMicro) < 5000 ||
        (plannedPrices[e.path] && plannedPrices[e.path] !== e.priceMicro)) throw new Error("invalid_product");
    paths.add(e.path);
  }
}
checkRegistry(endpoints);
